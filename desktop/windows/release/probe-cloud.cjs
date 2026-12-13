// One-time, explicitly requested check. No production pointer or signing credentials.
const fs = require('node:fs')
const { randomUUID } = require('node:crypto')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { upload } = require('./cloud.cjs')
const { shareResponse } = require('./origin.cjs')
async function probe() {
  if (process.argv[2] !== '--write-probe') throw Error()
  const url = process.env.DOWNLOAD_URL
  if (!require('../../../frontend/public/windows-trust.json').directories.includes(url)) throw Error()
  const file = 'preview-check-' + randomUUID() + '.txt'
  const bytes = Buffer.from(randomUUID())
  const path = join(tmpdir(), file)
  fs.writeFileSync(path, bytes, { flag: 'wx' })
  console.log('Remove only this probe after checking ownership:', file)
  try {
    const record = { url, file, size: bytes.length }
    const result = await upload(record, path, process.env)
    if (result === 'existing') throw Error()
    const response = await shareResponse(record)
    let data = Buffer.alloc(0)
    for await (const chunk of response.body) {
      if (data.length + chunk.length > bytes.length) throw Error()
      data = Buffer.concat([data, chunk])
    }
    if (!bytes.equals(data)) throw Error()
    console.log('Authenticated upload and anonymous exact readback succeeded')
  } finally { fs.unlinkSync(path) }
}
probe().catch(() => { console.error('Probe failed. Check scope, API mapping and public share.'); process.exitCode = 1 })
