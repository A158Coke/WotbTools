const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame && location.protocol === 'wotbtools:' && location.host === 'app') {
  contextBridge.exposeInMainWorld('wotbWindowsAuth', {
    login: provider => ipcRenderer.invoke('windows:login', provider),
    cancel: () => ipcRenderer.invoke('windows:cancel'),
    logout: () => ipcRenderer.invoke('windows:logout'),
    session: seconds => ipcRenderer.invoke('windows:session', seconds),
  })
}
