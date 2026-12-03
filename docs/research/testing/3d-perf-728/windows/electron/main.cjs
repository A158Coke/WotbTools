const { app, BrowserWindow, net, protocol, session } = require('electron')
const { mkdirSync, mkdtempSync, realpathSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { serveBundle } = require('./protocol.cjs')

const loopback = 'http://127.0.0.1:5190'
const local = 'wotbtools://app'
const benchmark = process.argv.includes('--bench-cdp')
const pilot = process.argv.includes('--bench-loopback')
const offscreen = process.argv.includes('--bench-offscreen')
if (pilot && !benchmark) throw new Error('--bench-loopback requires --bench-cdp')
if (offscreen && !benchmark) throw new Error('--bench-offscreen requires --bench-cdp')

// 每轮使用独立目录，调用方可在退出后归档采样并清理整个 profile。
const profileRoot = process.env.WOTB_BENCH_PROFILES
if (!profileRoot) throw new Error('Set WOTB_BENCH_PROFILES to the evidence directory for this experiment')
mkdirSync(profileRoot, { recursive: true })
const profile = mkdtempSync(join(resolve(profileRoot), 'electron-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setPath('crashDumps', join(profile, 'crashes'))
app.setAppUserModelId('com.wotbtools.research.electron')
app.enableSandbox()
// Bound unused young-generation capacity in the renderer and its Workers.
// Preserve explicitly supplied V8 options, including profiling configurations.
if (!app.commandLine.hasSwitch('js-flags')) {
  app.commandLine.appendSwitch('js-flags', '--max-semi-space-size=8')
}
if (benchmark) {
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1')
  app.commandLine.appendSwitch('remote-debugging-port', '0')
}
protocol.registerSchemesAsPrivileged([{
  scheme: 'wotbtools',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
}])

app.whenReady().then(async () => {
  const root = realpathSync(join(__dirname, 'ui'))
  protocol.handle('wotbtools', request => serveBundle(root, request, url => net.fetch(url)))
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  const window = new BrowserWindow({
    icon: join(__dirname, 'icon.ico'),
    show: !offscreen, focusable: !offscreen, skipTaskbar: offscreen,
    width: 1280, height: 720, useContentSize: true, autoHideMenuBar: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false, offscreen },
  })
  if (offscreen) window.webContents.setFrameRate(15)
  const start = pilot ? loopback : local
  const trusted = new URL(start)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  for (const event of ['will-frame-navigate', 'will-redirect']) {
    window.webContents.on(event, navigation => {
      const url = URL.parse(navigation.url)
      if (!url || url.protocol !== trusted.protocol || url.host !== trusted.host || url.username || url.password) navigation.preventDefault()
    })
  }
  // CDP 可能在首屏加载完成前导航至同源回放，此时 Electron 取消前一次 loadURL。
  await window.loadURL(start + '/').catch(error => {
    if (!benchmark || error.code !== 'ERR_ABORTED') throw error
  })
  console.log(JSON.stringify({ runtime: 'electron', shellVersion: process.versions.electron, chromium: process.versions.chrome,
    pid: process.pid, profile, origin: start, visible: window.isVisible(), offscreen,
    ...(offscreen && { frameRate: window.webContents.getFrameRate() }),
    portFile: benchmark ? join(profile, 'DevToolsActivePort') : null }))
}).catch(error => {
  console.error(error.message)
  app.exit(1)
})
app.on('window-all-closed', () => app.quit())
