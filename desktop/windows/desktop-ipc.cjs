const { isAppPage } = require('./desktop-config.cjs')
const { desktopAuth, LoginFailure } = require('./desktop-auth.cjs')
const { cancelOnPageExit } = require('./desktop-callback.cjs')
const { protectedStore } = require('./desktop-store.cjs')

function attachDesktop(window, config, directory, request, electron = require('electron')) {
  const { ipcMain, safeStorage, shell, BrowserWindow } = electron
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
        throw new Error('Windows operation did not complete')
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
  const print = require('./desktop-print.cjs').createPrinter(window, BrowserWindow)
  handle('windows:print-points', print)
  handle('windows:open-downloads', async (_, active) => {
    const path = new URL(contents.mainFrame.url).pathname
    if (!require('./protocol.cjs').isDownloadPage(path)) throw new Error('Not a download page')
    const url = 'https://wotbtools.com' + path
    const choice = await electron.dialog.showMessageBox(window, {
      message: url, buttons: ['取消', '在系统浏览器打开'], cancelId: 0, defaultId: 0,
    })
    if (choice.response === 1 && active() && new URL(contents.mainFrame.url).pathname === path) await shell.openExternal(url)
  })
  handle('windows:session', seconds => auth.session(seconds))
  window.on('focus', () => window.flashFrame(false))
  handle('windows:cancel', () => auth.cancel())
  handle('windows:login', async (provider, active) => {
    try {
      const session = await auth.login(provider)
      return session ? { session } : { cancelled: true }
    } catch (error) {
      return { error: error instanceof LoginFailure ? error.code : '' }
    } finally {
      if (active()) focus()
    }
  })
  handle('windows:logout', async () => {
    try {
      return Boolean(await auth.logout())
    } finally {
      focus()
    }
  })
  cancelOnPageExit(contents, auth.cancel)
  window.once('closed', () => {
    auth.cancel()
    for (const channel of channels) ipcMain.removeHandler(channel)
  })
}

module.exports = { attachDesktop }
