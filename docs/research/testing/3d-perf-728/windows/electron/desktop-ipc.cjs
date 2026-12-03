const { dialog, ipcMain, safeStorage, shell } = require('electron')
const { providers, isAppPage } = require('./desktop-config.cjs')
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
    window.focus()
  }
  handle('windows:session', seconds => auth.session(seconds))
  handle('windows:login', async (_, active) => {
    const { response } = await dialog.showMessageBox(window, {
      message: '选择登录方式', detail: '在系统浏览器中完成授权。可在 WoTBTools 菜单取消，3 分钟后自动超时。',
      buttons: [...providers.values(), '取消'], cancelId: providers.size, noLink: true,
    })
    if (!active() || response >= providers.size) return null
    const title = window.getTitle()
    window.setTitle('等待浏览器授权 · 可在 WoTBTools 菜单取消')
    try {
      return await auth.login([...providers.keys()][response])
    } catch (error) {
      if (active()) {
        focus()
        await dialog.showMessageBox(window, { type: 'warning', message: '未完成登录',
          detail: error instanceof LoginFailure ? error.message : '请关闭旧授权页，确认浏览器可用后重试。' })
      }
      return null
    } finally {
      if (!window.isDestroyed()) window.setTitle(title)
      focus()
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
  return auth.cancel
}

module.exports = { attachDesktop }
