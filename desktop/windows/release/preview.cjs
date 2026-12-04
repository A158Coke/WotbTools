const fs = require('node:fs')
const { join } = require('node:path')
const { randomUUID } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const { pipeline } = require('node:stream/promises')
const { previewBase, requireValue, compare, hashes, verifyPreview } = require('./policy.cjs')
const { previewTarget, trustUrl } = require('./manual.cjs')

const { send, shareResponse } = require('./origin.cjs')
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
async function remote(url) {
  const response = await fetch(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(300000) })
  requireValue(response.status === 200, 'Public readback failed')
  return response
}
async function checkBytes(path, record, native = false) {
  const actual = await hashes(path)
  requireValue(actual.size === record.size && actual.sha256 === record.sha256 && actual.sha512 === record.sha512, 'Preview bytes differ')
  if (native) await verifyPreview(path, record.version, record.pin, true)
}
function link(record, delivery, location) {
  requireValue(['share', 'aliyun'].includes(delivery), 'Select preview hosting')
  if (delivery === 'share') requireValue(typeof location === 'string' && location.length > 0, 'Missing public share directory')
  return { ...record, delivery, url: delivery === 'share' ? location : previewBase + record.file }
}
function accepted(evidence, record) {
  requireValue(evidence.sha256 === record.sha256 && evidence.source === record.source &&
    evidence.url === record.url && evidence.version === record.version, 'Acceptance does not cover this link')
  for (const key of ['cleanInstall', 'firstLaunch', 'upgrade', 'dataRetention', 'uninstall', 'publicReadback']) {
    requireValue(typeof evidence[key] === 'string' && /^https:\/\/\S+$/.test(evidence[key]), 'Missing preview evidence: ' + key)
  }
}
async function confirmPointer(expected) {
  const response = await remote(previewBase + 'download.json')
  requireValue(response.headers.get('cache-control')?.includes('no-store') &&
    isDeepStrictEqual(await response.json(), expected), 'Preview pointer did not converge')
}
async function main() {
  const env = process.env
  const action = env.OPERATION
  if (action === 'preview-withdraw') {
    await send('preview', 'withdraw', '0.0.0')
    return confirmPointer({ enabled: false })
  }
  requireValue(/^[a-f0-9]{40}$/.test(env.BUILD_COMMIT), 'Missing exact source')
  const archive = join(env.ARCHIVE_ROOT, 'preview', env.BUILD_COMMIT)
  const original = read(join(archive, 'release.json'))
  requireValue(original.source === env.BUILD_COMMIT && original.version === env.VERSION &&
    original.channel === 'preview' && original.pin === env.WINDOWS_CERT_SHA256 &&
    original.file === 'WoTBTools-preview-' + original.version + '-x64-Setup.exe' &&
    compare(original.version, '1.0.0') < 0, 'Unexpected preview')
  const file = join(archive, original.file)
  await checkBytes(file, original, true)
  const record = previewTarget(link(original, env.DELIVERY, env.DOWNLOAD_URL))
  if (action === 'preview-link') {
    console.log('Validated proposed public URL for', record.file, record.sha256)
    return
  }
  requireValue(['preview-stage', 'preview-promote'].includes(action), 'Unknown preview operation')
  if (record.delivery === 'aliyun') {
    if (action === 'preview-stage') await send('preview', 'installer', record.version, file)
    const range = await fetch(record.url, { headers: { Range: 'bytes=0-31' }, redirect: 'error', signal: AbortSignal.timeout(30000) })
    requireValue(range.status === 206 && range.headers.get('content-range') === 'bytes 0-31/' + record.size &&
      (await range.arrayBuffer()).byteLength === 32, 'Range unavailable')
  }
  {
    const response = record.delivery === 'share' ? await shareResponse(record) : await remote(record.url)
    if (record.delivery === 'aliyun') requireValue(response.headers.get('cache-control')?.includes('immutable') &&
      response.headers.get('content-type')?.startsWith('application/octet-stream'), 'Wrong installer headers')
    const temp = join(require('node:os').tmpdir(), randomUUID() + '.exe')
    try {
      let size = 0
      await pipeline(response.body, async function* (chunks) {
        for await (const chunk of chunks) {
          size += chunk.length
          requireValue(size <= record.size, 'Oversized share download')
          yield chunk
        }
      }, fs.createWriteStream(temp, { flags: 'wx' }))
      await checkBytes(temp, record, true)
    } finally { fs.rmSync(temp, { force: true }) }
  }
  console.log('Public download verified', record.version, record.sha256)
  if (action === 'preview-stage') return
  requireValue(action === 'preview-promote', 'Unknown preview operation')
  accepted(JSON.parse(env.ACCEPTANCE), record)
  const page = await remote('https://wotbtools.com/download/windows')
  requireValue(page.headers.get('content-type')?.includes('text/html') && (await page.text()).includes('id="app"'), 'Website unavailable')
  const trust = await (await remote(trustUrl)).json()
  await publishPreview(record, trust)
}
async function publishPreview(record, trust, write = send, confirm = confirmPointer) {
  // Use the download page's exact decision before replacing the public pointer.
  const { verifiedWindowsDownload } = await import('../../../frontend/src/platform/windowsDownload.ts')
  const download = { ...record, enabled: true }
  requireValue(verifiedWindowsDownload(download, trust)?.preview === true, 'Website has not authorized this preview')
  await write('preview', 'download', record.version, download)
  try { await confirm(download) } catch (error) {
    await write('preview', 'withdraw', record.version)
    throw error
  }
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { link, accepted, publishPreview }
