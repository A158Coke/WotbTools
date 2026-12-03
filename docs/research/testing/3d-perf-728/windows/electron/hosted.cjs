const { app, BrowserWindow, Menu, net, protocol, session, shell } = require('electron')
const { mkdirSync, realpathSync } = require('node:fs')
const { join } = require('node:path')
const { serveBundle } = require('./protocol.cjs')
const { site, offline, allowsNavigation, externalLink, protectSiteDocument } = require('./hosted-policy.cjs')

function start({ visible = true, desktop = null, dataPath, configureTestSession } = {}) {
  const origin = desktop ? offline : site
  const suffix = desktop ? ' Login ' + require('node:crypto').createHash('sha256')
    .update(JSON.stringify(desktop)).digest('hex').slice(0, 16) : ''
  dataPath ??= join(app.getPath('appData'), 'WoTBTools Windows Preview' + suffix)
  let cancel = () => {}
  mkdirSync(dataPath, { recursive: true })
  app.setPath('userData', dataPath)
  app.setPath('sessionData', dataPath)
  if (desktop && !app.requestSingleInstanceLock()) {
    app.quit()
    return Promise.resolve({ onlineReady: Promise.resolve() })
  }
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
    // Chromium follows Windows proxy settings. Keep the transport separate from both renderers.
    const transport = desktop && session.fromPartition('windows-transport', { cache: false })
    const send = (url, options) => transport.fetch(String(url), { ...options, credentials: 'omit', redirect: 'error' })
    if (desktop) {
      const { serveOnline } = require('./desktop-transport.cjs')
      web.protocol.handle('wotbtools', request => serveOnline(bundle, request, url => net.fetch(url), desktop, send))
      web.webRequest.onBeforeRequest((details, respond) => {
        const url = URL.parse(details.url)
        const data = url?.protocol === 'wotbtools:' && /^\/(api|agent-assets)\//.test(url.pathname)
        const remote = ['http:', 'https:', 'ws:', 'wss:'].includes(url?.protocol)
        respond({ cancel: remote || (data && !['xhr', 'image', 'media', 'other'].includes(details.resourceType)) })
      })
    } else {
      web.webRequest.onHeadersReceived({ urls: [site + '/*'] }, (details, respond) => {
        respond({ responseHeaders: protectSiteDocument(details) })
      })
    }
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
          ...(hosted && desktop ? {
            preload: join(__dirname, 'desktop-preload.cjs'),
          } : {}),
          nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
          webviewTag: false, devTools: false, offscreen: !visible,
        },
      })
      const contents = window.webContents
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      contents.on('will-attach-webview', event => event.preventDefault())
      for (const eventName of ['will-frame-navigate', 'will-redirect']) {
        contents.on(eventName, event => {
          const allowed = hosted && desktop ? require('./desktop-config.cjs').isAppPage(event.url)
            : allowsNavigation(event.url, { hosted, mainFrame: event.isMainFrame })
          if (!allowed) event.preventDefault()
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
          ...(desktop ? [{ label: '取消浏览器授权', click: () => cancel() }] : []),
          { label: '打开本地回放（离线）', click: () => { void openOffline().catch(() => console.error('Offline replay could not open')) } },
          { label: '在默认浏览器打开官网', click: () => openInBrowser(site + '/') },
          { type: 'separator' },
          { role: 'reload' },
          { role: 'quit' },
        ],
      }]))
    }
    const siteWindow = createWindow(true)
    if (desktop) cancel = require('./desktop-ipc.cjs').attachDesktop(siteWindow, desktop, dataPath, send)
    const onlineReady = siteWindow.loadURL(origin + '/?view=replay').catch(async error => {
      if (!visible) throw error
      console.error('Website unavailable. Opening local replay.')
      await openOffline()
      if (!siteWindow.isDestroyed()) siteWindow.close()
    })
    return { siteWindow, onlineReady, openOffline }
  })
}

module.exports = { start }
