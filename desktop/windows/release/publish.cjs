// Protected runner only. The mounted directory maps to a separate Aliyun static origin.
const fs = require('node:fs')
const { join, isAbsolute } = require('node:path')
const { randomUUID } = require('node:crypto')
const { pipeline } = require('node:stream/promises')
const { isDeepStrictEqual } = require('node:util')
const { base, channel, requireValue, verifyRecord, verifyInstaller, feed, compare, filename } = require('./policy.cjs')

const json = value => JSON.stringify(value, null, 2) + '\n'
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
function replace(root, name, value) {
  const temp = join(root, '.' + randomUUID())
  fs.writeFileSync(temp, json(value), { flag: 'wx' })
  fs.renameSync(temp, join(root, name))
}
function withdraw(root) {
  replace(root, 'download.json', { enabled: false })
  replace(root, 'latest.yml', { withdrawn: true })
}
function accept(evidence, record) {
  requireValue(evidence.sha256 === record.sha256 && evidence.source === record.source &&
    evidence.version === record.version && typeof evidence.previous === 'string' &&
    compare(record.version, evidence.previous) > 0, 'Wrong acceptance target')
  for (const key of ['cleanInstall', 'firstLaunch', 'upgrade', 'interruptedDownload', 'damaged', 'wrongSigner',
    'downgrade', 'interruptedInstallRecovery', 'dataRetention', 'previewMigration', 'uninstall', 'originCapacity', 'publicReadback']) {
    requireValue(typeof evidence[key] === 'string' && /^https:\/\/\S+$/.test(evidence[key]), 'Missing acceptance evidence: ' + key)
  }
}
async function remote(url, range) {
  const response = await fetch(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(300000),
    headers: range ? { Range: 'bytes=0-31' } : {} })
  requireValue(response.status === (range ? 206 : 200), 'Readback failed: ' + url)
  return response
}
async function match(url, expected) {
  const response = await remote(url)
  const cache = response.headers.get('cache-control') || ''
  requireValue(url.endsWith('/release.json') ? cache.includes('immutable') : cache.includes('no-store'), 'Wrong metadata cache policy')
  requireValue(isDeepStrictEqual(await response.json(), expected), 'Stale metadata: ' + url)
}
async function verifyPublic(record, trusted) {
  await match(trusted.base + record.version + '/release.json', record)
  const partial = await remote(record.url, true)
  requireValue(partial.headers.get('content-range') === 'bytes 0-31/' + record.size &&
    (await partial.arrayBuffer()).byteLength === 32, 'Range not supported')
  const response = await remote(record.url)
  requireValue(response.headers.get('cache-control')?.includes('immutable'), 'Installer cache policy missing')
  requireValue(Number(response.headers.get('content-length')) === record.size &&
    /^application\/(octet-stream|x-msdownload|vnd.microsoft.portable-executable)(;|$)/i.test(response.headers.get('content-type') || ''),
    'Unexpected installer headers')
  const file = join(require('node:os').tmpdir(), randomUUID() + '.exe')
  try {
    await pipeline(response.body, fs.createWriteStream(file, { flags: 'wx' }))
    await verifyInstaller(file, record, trusted)
  } finally { fs.rmSync(file, { force: true }) }
}
async function main() {
  const [action, version, evidenceFile] = process.argv.slice(2)
  const root = process.env.WINDOWS_ORIGIN_ROOT
  requireValue(root && isAbsolute(root) && /[\\/]stable[\\/]x64[\\/]?$/i.test(root) && fs.statSync(root).isDirectory(), 'Missing dedicated origin mount')
  const trusted = channel(base, process.env.WINDOWS_CERT_SHA256, process.env.WINDOWS_PUBLISHER, process.env.WINDOWS_RECORD_CERT_SHA256)
  const website = 'https://wotbtools.com/download/windows'
  if (action === 'withdraw') {
    withdraw(root)
    await match(trusted.base + 'latest.yml', { withdrawn: true })
    return match(trusted.base + 'download.json', { enabled: false })
  }
  filename(version)
  const dir = join(root, version)
  if (action === 'stage') {
    const source = process.env.WINDOWS_SIGNED_ARTIFACTS
    const record = verifyRecord(read(join(source, 'release.json')), trusted)
    requireValue(record.source === process.env.BUILD_COMMIT && record.version === version, 'Unexpected signed build')
    await verifyInstaller(join(source, record.file), record, trusted)
    if (!fs.existsSync(dir)) {
      const temp = fs.mkdtempSync(join(root, '.stage-'))
      fs.copyFileSync(join(source, 'release.json'), join(temp, 'release.json'), fs.constants.COPYFILE_EXCL)
      const target = join(root, record.file)
      if (!fs.existsSync(target)) {
        const staged = join(root, '.' + randomUUID() + '.exe')
        fs.copyFileSync(join(source, record.file), staged, fs.constants.COPYFILE_EXCL)
        await verifyInstaller(staged, record, trusted)
        fs.renameSync(staged, target)
      }
      await verifyInstaller(target, record, trusted)
      fs.renameSync(temp, dir)
    }
    requireValue(isDeepStrictEqual(read(join(dir, 'release.json')), record), 'Immutable version already occupied')
  }
  const record = verifyRecord(read(join(dir, 'release.json')), trusted)
  requireValue(record.version === version && record.source === process.env.BUILD_COMMIT, 'Wrong staged release')
  await verifyPublic(record, trusted)
  if (action === 'stage') return
  requireValue(action === 'promote', 'Unknown operation')
  accept(read(evidenceFile), record)
  const cert = new (require('node:crypto').X509Certificate)(Buffer.from(record.certificate, 'base64'))
  const spki = cert.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const trust = await (await remote('https://wotbtools.com/windows-trust.json')).json()
  requireValue(trust.enabled === true && trust.channel === 'stable' && trust.pin === trusted.pin && trust.publisher === trusted.publisher && trust.spki === spki, 'Website trust configuration differs')
  const high = join(root, '.highest.json')
  if (fs.existsSync(high)) requireValue(compare(version, read(high).version) >= 0, 'Cannot downgrade stable')
  const download = { ...record, enabled: true }
  replace(root, '.highest.json', { version })
  try {
    replace(root, 'latest.yml', feed(record))
    await match(trusted.base + 'latest.yml', feed(record))
    replace(root, 'download.json', download)
    await match(trusted.base + 'download.json', download)
    const page = await remote(website)
    requireValue(page.headers.get('content-type')?.includes('text/html') && (await page.text()).includes('id="app"'), 'Website unavailable')
  } catch (error) {
    withdraw(root)
    throw error
  }
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { accept, withdraw }
