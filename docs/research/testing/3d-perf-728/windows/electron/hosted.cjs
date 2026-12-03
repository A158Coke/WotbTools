const { app, BrowserWindow, Menu, net, protocol, session, shell } = require('electron')
const { mkdirSync, realpathSync } = require('node:fs')
const { join } = require('node:path')
const { serveBundle } = require('./protocol.cjs')
const { site, offline, allowsNavigation, externalLink, protectSiteDocument } = require('./hosted-policy.cjs')

function start({ visible = true, dataPath = join(app.getPath('appData'), 'WoTBTools Windows Preview'), configureTestSession } = {}) {
  mkdirSync(dataPath, { recursive: true })
  app.setPath('userData', dataPath)
  app.setPath('sessionData', dataPath)
  app.setAppUserModelId('com.wotbtools.windows.preview')
  app.enableSandbox()
  protocol.registerSchemesAsPrivileged([{
    scheme: 'wotbtools',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
  }])
  app.on('window-all-closed', () => app.quit())

  return app.whenReady().then(async () => {
    const bundle = realpathSync(join(__dirname, 'ui'))
    const web = session.fromPartition('persist:website')
    const local = session.fromPartition('persist:offline-replay')
    for (const isolated of [web, local]) {
      isolated.setPermissionCheckHandler(() => false)
      isolated.setPermissionRequestHandler((_contents, _permission, decide) => decide(false))
    }
    web.webRequest.onHeadersReceived({ urls: [site + '/*'] }, (details, respond) => {
      respond({ responseHeaders: protectSiteDocument(details) })
    })
    local.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, respond) => {
      respond({ cancel: true })
    })
    local.protocol.handle('wotbtools', request => serveBundle(bundle, request, url => net.fetch(url)))
    if (configureTestSession) await configureTestSession(web)

    function openInBrowser(url) {
      void shell.openExternal(url).catch(() => console.error('Could not open the link in the default browser'))
    }

    function createWindow(hosted) {
      const window = new BrowserWindow({
        title: hosted ? 'WoTBTools Windows Preview' : 'WoTBTools 本地回放',
        icon: join(__dirname, 'icon.ico'),
        show: visible, focusable: visible, skipTaskbar: !visible,
        width: 1280, height: 720, useContentSize: true,
        webPreferences: {
          session: hosted ? web : local,
          nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
          webviewTag: false, devTools: false, offscreen: !visible,
        },
      })
      const contents = window.webContents
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      contents.on('will-attach-webview', event => event.preventDefault())
      for (const eventName of ['will-frame-navigate', 'will-redirect']) {
        contents.on(eventName, event => {
          if (!allowsNavigation(event.url, { hosted, mainFrame: event.isMainFrame })) event.preventDefault()
        })
      }
      // Native menu selection establishes user intent. Script-driven popups never launch another app.
      if (hosted && visible) {
        contents.on('context-menu', (_event, details) => {
          const url = externalLink(details.linkURL)
          if (url) Menu.buildFromTemplate([{
            label: '在默认浏览器打开链接', click: () => openInBrowser(url),
          }]).popup({ window })
        })
      }
      return window
    }

    const openOffline = () => {
      const window = createWindow(false)
      return window.loadURL(offline + '/?view=replay').then(() => window)
    }
    if (visible) {
      Menu.setApplicationMenu(Menu.buildFromTemplate([{
        label: 'WoTBTools',
        submenu: [
          { label: '打开本地回放（离线）', click: () => { void openOffline().catch(() => console.error('Offline replay could not open')) } },
          { label: '在默认浏览器打开官网', click: () => openInBrowser(site + '/') },
          { type: 'separator' },
          { role: 'reload' },
          { role: 'quit' },
        ],
      }]))
    }
    const siteWindow = createWindow(true)
    const onlineReady = siteWindow.loadURL(site + '/?view=replay').catch(async error => {
      if (!visible) throw error
      console.error('Website unavailable. Opening local replay.')
      await openOffline()
      if (!siteWindow.isDestroyed()) siteWindow.close()
    })
    return { siteWindow, onlineReady, openOffline }
  })
}

module.exports = { start }
