const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { attachDesktop } = require('./desktop-ipc.cjs')

test('only the owned app main frame can print or authenticate and host failures stay bounded', async () => {
  const handlers = new Map()
  const mainFrame = { url: 'wotbtools://app/' }
  const sender = Object.assign(new EventEmitter(), { mainFrame, isDestroyed: () => false })
  const window = Object.assign(new EventEmitter(), { webContents: sender, isDestroyed: () => true })
  attachDesktop(window, { issuer: 'https://id.example', site: 'https://site.example' }, '.', undefined, {
    ipcMain: { handle: (key, fn) => handlers.set(key, fn), removeHandler: key => handlers.delete(key) },
    safeStorage: { isEncryptionAvailable: () => false },
  })
  for (const action of handlers.values()) {
    await assert.rejects(action({ sender: {}, senderFrame: mainFrame }), /Unavailable/)
    await assert.rejects(action({ sender, senderFrame: { url: mainFrame.url } }), /Unavailable/)
  }
  const login = handlers.get('windows:login')
  const event = { sender, senderFrame: mainFrame }
  assert.deepEqual(await login(event, 'idp-qq'), { error: 'storage' })
  assert.deepEqual(await login(event, 'unknown'), { error: '' })
  window.emit('closed')
  assert.equal(handlers.size, 0)
})
