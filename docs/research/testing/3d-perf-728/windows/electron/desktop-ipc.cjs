const { dialog, ipcMain, safeStorage, shell } = require('electron')
const { isAppPage } = require('./desktop-config.cjs')
const { desktopAuth, LoginFailure } = require('./desktop-auth.cjs')
const { cancelOnPageExit } = require('./desktop-callback.cjs')
const { protectedStore } = require('./desktop-store.cjs')

function attachDesktop(window, config, directory, request) {
  const contents = window.webContents
  const auth = desktopAuth({ ...config, request, store: protectedStore(directory, safeStorage),
    open: url => shell.openExternal(url) })
  const channels = []
  const owns = event => !contents.isDestroyed() && event.sender === contents &&
    event.senderFrame === contents.mainFrame && isAppPage(event.senderFrame.url)
  function handle(channel, action) {
    channels.push(channel)
    ipcMain.handle(channel, async (event, arg) => {
      if (!owns(event)) throw new Error('Unavailable')
      try {
        const result = await action(arg, () => owns(event))
        if (!owns(event)) throw new Error('Page changed')
        return result
      } catch {
        // Never serialize provider responses, URLs or internal errors over IPC.
        throw new Error('Windows authentication did not complete')
      }
    })
  }
  const focus = () => {
    if (window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    if (!window.isFocused()) window.flashFrame(true)
  }
  handle('windows:session', seconds => auth.session(seconds))
  window.on('focus', () => window.flashFrame(false))
  handle('windows:cancel', () => auth.cancel())
  handle('windows:login', async (provider, active) => {
    try {
      const session = await auth.login(provider)
      return session ? { session } : { cancelled: true }
    } catch (error) {
      return { error: error instanceof LoginFailure ? error.message : '' }
    } finally {
      if (active()) focus()
    }
  })
  handle('windows:logout', async () => {
    const complete = await auth.logout().catch(() => false)
    focus()
    if (!complete && !window.isDestroyed()) {
      await dialog.showMessageBox(window, { type: 'warning', message: '未能确认完整登出',
        detail: '请检查重启后的登录状态，并在系统浏览器中确认认证站点已退出。' })
    }
  })
  cancelOnPageExit(contents, auth.cancel)
  window.once('closed', () => {
    auth.cancel()
    for (const channel of channels) ipcMain.removeHandler(channel)
  })
}

module.exports = { attachDesktop }
