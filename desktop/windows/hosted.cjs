const { app, BrowserWindow, Menu, net, protocol, session, shell } = require('electron')
const { mkdirSync } = require('node:fs')
const { join } = require('node:path')
const { serveBundle } = require('./protocol.cjs')
const { site, offline, allowsNavigation, externalLink, protectSiteDocument, preferWindowsGpu } = require('./hosted-policy.cjs')

function start({ visible = true, desktop = null, dataPath, configureTestSession, instance } = {}) {
  preferWindowsGpu(process.platform, app.commandLine)
  const release = require('./package.json').windowsRelease
  const preview = release && release.track !== 'stable'
  const edition = release?.track === 'candidate' ? 'Candidate' : 'Preview'
  const origin = desktop ? offline : site
  const suffix = desktop ? ' Login ' + require('node:crypto').createHash('sha256')
    .update(JSON.stringify(desktop)).digest('hex').slice(0, 16) : ''
  dataPath ??= join(app.getPath('appData'), release ? release.data : 'WoTBTools Windows Preview' + suffix)
  mkdirSync(dataPath, { recursive: true })
  app.setPath('userData', dataPath)
  app.setPath('sessionData', dataPath)
  if (desktop && !app.requestSingleInstanceLock()) {
    app.quit()
    return Promise.resolve({ onlineReady: Promise.resolve() })
  }
  app.setAppUserModelId(instance?.appId ?? release?.appId ?? 'com.wotbtools.windows.preview')
  app.enableSandbox()
  protocol.registerSchemesAsPrivileged([{
    scheme: 'wotbtools',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
  }])
  app.on('window-all-closed', () => app.quit())

  return app.whenReady().then(async () => {
    const bundle = require('./bundle-policy.cjs').loadBundle(__dirname, desktop ? 'windows-login' : 'hosted')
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
      web.protocol.handle('wotbtools', request => serveOnline(bundle, request, url => net.fetch(url), desktop, send, instance?.transport))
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
        title: hosted ? (release ? 'WoTBTools' : 'WoTBTools Windows Preview') : 'WoTBTools 本地回放',
        icon: join(__dirname, 'icon.ico'),
        show: visible && !instance, focusable: visible, skipTaskbar: !visible,
        width: instance?.width ?? 1280, height: instance?.height ?? 720, useContentSize: true,
        webPreferences: {
          session: hosted ? web : local,
          ...(hosted && desktop ? {
            preload: instance?.preload ?? join(__dirname, 'desktop-preload.cjs'),
          } : {}),
          nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
          webviewTag: false, devTools: false, offscreen: instance?.offscreen ?? !visible,
          backgroundThrottling: instance?.backgroundThrottling ?? true,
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
      if (hosted && visible && !instance) {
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
    const updates = release?.trusted
      ? require('./release/updates.cjs').updateMenu(require('electron'), release.trusted, dataPath)
      : null
    if (visible && !instance) {
      Menu.setApplicationMenu(Menu.buildFromTemplate([{
        label: preview ? 'WoTBTools ' + edition + ' · 非正式版' : 'WoTBTools',
        submenu: [
          { label: '打开本地回放（离线）', click: () => { void openOffline().catch(() => console.error('Offline replay could not open')) } },
          { label: '在默认浏览器打开官网', click: () => openInBrowser(site + '/') },
          { type: 'separator' },
          ...(release?.track === 'preview'
            ? [require('./release/manual.cjs').manualMenu(require('electron'))]
            : updates?.items ?? []),
          { role: 'reload' },
          { role: 'quit' },
        ],
      }]))
    }
    const siteWindow = createWindow(true)
    if (instance) instance.attach(siteWindow)
    else if (desktop) require('./desktop-ipc.cjs').attachDesktop(siteWindow, desktop, dataPath, send)
    const initial = new URLSearchParams(instance?.route ?? { view: 'replay' })
    const onlineReady = siteWindow.loadURL(origin + '/?' + initial).catch(async error => {
      if (!visible || instance) throw error
      console.error('Website unavailable. Opening local replay.')
      await openOffline()
      if (!siteWindow.isDestroyed()) siteWindow.close()
    })
    if (release) void onlineReady.then(async () => {
      if (siteWindow.isDestroyed()) return
      // A loaded HTML shell alone does not prove the bundled Vue app and preload started.
      const ready = await siteWindow.webContents.executeJavaScript(`new Promise(resolve => {
        const deadline = Date.now() + 60000
        function check() {
          if (document.querySelector('#app[data-v-app]') && typeof window.wotbWindowsAuth?.login === 'function'
              && typeof window.wotbPrintPoints === 'function') return resolve(true)
          if (Date.now() >= deadline) return resolve(false)
          setTimeout(check, 250)
        }
        check()
      })`)
      if (!ready) throw new Error('Desktop startup incomplete')
      require('node:fs').writeFileSync(join(dataPath, 'started.json'), JSON.stringify({
        source: release.source, version: app.getVersion(), arch: process.arch, electron: process.versions.electron,
      }))
      await updates?.started()
    }).catch(() => {
      if (!siteWindow.isDestroyed()) require('electron').dialog.showErrorBox('WoTBTools', '启动检查未完成。请重试，或从官网下载并重新安装已验证的版本。')
    })
    return { siteWindow, onlineReady, openOffline }
  })
}

module.exports = { start }
