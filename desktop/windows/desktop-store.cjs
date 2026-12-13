const fs = require('node:fs')
const { join } = require('node:path')

function protectedStore(directory, safeStorage) {
  const path = join(directory, 'windows-session.bin')
  const clear = () => fs.rmSync(path, { force: true })
  return {
    clear,
    requireAvailable() {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Protected storage unavailable')
    },
    read() {
      if (!fs.existsSync(path)) return null
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Protected storage unavailable')
      return JSON.parse(safeStorage.decryptString(fs.readFileSync(path)))
    },
    write(value) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Protected storage unavailable')
      const temp = path + '.tmp'
      try {
        fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600 })
        fs.renameSync(temp, path)
      } finally {
        fs.rmSync(temp, { force: true })
      }
    },
  }
}
module.exports = { protectedStore }
