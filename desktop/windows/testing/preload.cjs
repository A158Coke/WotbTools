const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame && location.protocol === 'wotbtools:' && location.host === 'app' && location.pathname === '/') {
  // Retain the Windows transport and unauthenticated session. There is no login IPC in this client.
  contextBridge.exposeInMainWorld('wotbWindowsAuth', {
    session: async () => null, login: async () => ({ cancelled: true }),
    cancel: async () => {}, logout: async () => false,
  })
  contextBridge.exposeInMainWorld('wotbReplayLab', {
    connect: () => ipcRenderer.invoke('replay-lab:connect'),
    read: inputId => ipcRenderer.invoke('replay-lab:read', inputId),
    record: observation => ipcRenderer.send('replay-lab:observation', observation),
    subscribe(callback) {
      const listener = (_, message) => callback(message)
      ipcRenderer.on('replay-lab:control', listener)
      return () => ipcRenderer.removeListener('replay-lab:control', listener)
    },
  })
}
