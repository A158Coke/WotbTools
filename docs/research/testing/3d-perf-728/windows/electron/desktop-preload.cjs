const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame && location.protocol === 'wotbtools:' && location.host === 'app') {
  contextBridge.exposeInMainWorld('wotbWindowsAuth', {
    login: () => ipcRenderer.invoke('windows:login'),
    logout: () => ipcRenderer.invoke('windows:logout'),
    session: seconds => ipcRenderer.invoke('windows:session', seconds),
  })
}
