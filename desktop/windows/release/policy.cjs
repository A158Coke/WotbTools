const { createHash, X509Certificate, verify } = require('node:crypto')
const { createReadStream, statSync } = require('node:fs')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { join } = require('node:path')

const base = 'https://assets.wotbtools.com/windows/stable/x64/'
const appId = 'com.wotbtools.desktop'
const product = 'WoTBTools'
const installerIdentity = 'WoTBTools-stable-x64-Setup.exe'
function requireValue(ok, reason) {
  if (!ok) throw new Error(reason)
}
function versionParts(value) {
  requireValue(typeof value === 'string' && /^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(value), 'Invalid stable version')
  const parts = value.split('.').map(Number)
  requireValue(parts.every(n => n < 65536), 'Version out of range')
  return parts
}
function compare(a, b) {
  const other = versionParts(b)
  return versionParts(a).map((n, i) => n - other[i]).find(Boolean) || 0
}
function installation(track) {
  requireValue(['candidate', 'preview', 'stable'].includes(track), 'Unknown installation')
  return track === 'candidate'
    ? { appId: appId + '.candidate', name: 'wotbtools-desktop-candidate', product: 'WoTBTools Candidate', data: 'WoTBTools Desktop Candidate' }
    : { appId, name: 'wotbtools-desktop', product, data: product }
}
function filename(version) {
  versionParts(version)
  return 'WoTBTools-' + version + '-x64-Setup.exe'
}
const previewPublisher = 'CN=WotBTools, OU=WotBTools, O=WotBTools'
const previewBase = 'https://assets.wotbtools.com/windows/preview/x64/'
function channel(origin, pin, publisher, recordPin) {
  requireValue(origin === base, 'Unexpected Windows origin')
  requireValue(typeof pin === 'string' && /^[a-f0-9]{64}$/.test(pin), 'Missing independently configured certificate SHA-256')
  requireValue(typeof publisher === 'string' && publisher.trim() === publisher && publisher.length <= 512 &&
    /(^|, )CN=[^,]+/.test(publisher) && !/[\r\n]/.test(publisher), 'Missing approved publisher')
  requireValue(typeof recordPin === 'string' && /^[a-f0-9]{64}$/.test(recordPin), 'Missing release record key pin')
  return { base, publisher, pin, recordPin }
}

// All signed fields are scalars. Keep the signature independent of JSON/YAML key order.
function signedBytes(record) {
  const fields = Object.keys(record).filter(k => k !== 'signature').sort().map(k => {
    requireValue(['string', 'number', 'boolean'].includes(typeof record[k]), 'Invalid signed field')
    return [k, record[k]]
  })
  return Buffer.from(JSON.stringify(fields))
}
function verifyRecord(record, trusted) {
  checkRecord(record, trusted)
  return verifyEnvelope(record, trusted.recordPin)
}
function verifyEnvelope(record, recordPin) {
  requireValue(typeof record.certificate === 'string' && record.certificate.length < 16384 &&
    typeof record.signature === 'string' && record.signature.length < 2048, 'Missing release signature')
  const cert = new X509Certificate(Buffer.from(record.certificate, 'base64'))
  requireValue(createHash('sha256').update(cert.raw).digest('hex') === recordPin &&
    cert.publicKey.asymmetricKeyType === 'rsa' && cert.publicKey.asymmetricKeyDetails.modulusLength >= 2048 &&
    verify('sha256', signedBytes(record), cert.publicKey, Buffer.from(record.signature, 'base64')), 'Invalid release signature')
  return record
}
function checkConfig(config, trusted) {
  channel(trusted.base, trusted.pin, trusted.publisher, trusted.recordPin)
  const names = [].concat(config.publisherName || [])
  requireValue(config.provider === 'generic' && config.url === trusted.base && !config.channel &&
    names.length === 1 && names[0] === trusted.publisher, 'Untrusted packaged update configuration')
}
function installerUrl(version) {
  return base + filename(version)
}
function checkRecord(record, trusted) {
  channel(trusted.base, trusted.pin, trusted.publisher, trusted.recordPin)
  requireValue(compare(record.version, '1.0.0') >= 0, 'Stable versions start at 1.0.0')
  const name = filename(record.version)
  requireValue(record.schemaVersion === 1 && record.appId === appId && record.channel === 'stable' &&
    record.os === 'win32' && record.arch === 'x64' && record.publisher === trusted.publisher && record.pin === trusted.pin &&
    record.releaseId === 'windows-x64-' + record.version && record.file === name &&
    record.url === installerUrl(record.version) &&
    Number.isSafeInteger(record.size) && record.size > 0 && record.size <= 1073741824 &&
    /^[a-f0-9]{64}$/.test(record.sha256) && /^[A-Za-z0-9+/]{86}==$/.test(record.sha512) &&
    /^[a-f0-9]{40}$/.test(record.source) && record.frontendSource === record.source, 'Invalid Windows release')
  return record
}
function feed(record) {
  requireValue(record.channel === 'stable' && record.appId === appId, 'Only stable releases have an update feed')
  const { version, sha512, size } = record
  const path = record.file
  return { version, path, sha512, files: [{ url: path, sha512, size }], releaseDate: record.createdAt, windows: record }
}
function checkUpdate(info, current, trusted) {
  const record = verifyRecord(info.windows, trusted)
  const expected = feed(record)
  const file = info.files?.[0]
  requireValue(compare(record.version, current) > 0 && info.version === record.version &&
    !info.packages && info.files.length === 1 && file.url === expected.path && file.size === record.size &&
    file.sha512 === record.sha512 && info.path === expected.path && info.sha512 === record.sha512, 'Invalid update target')
  return record
}
async function hashes(file) {
  const sha256 = createHash('sha256'), sha512 = createHash('sha512')
  for await (const chunk of createReadStream(file)) { sha256.update(chunk); sha512.update(chunk) }
  return { sha256: sha256.digest('hex'), sha512: sha512.digest('base64'), size: statSync(file).size }
}
async function inspect(file) {
  const shell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script = [
    "$ErrorActionPreference='Stop'",
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
    '$s=Get-AuthenticodeSignature -LiteralPath $env:WOTB_FILE',
    '$cert=[Security.Cryptography.X509Certificates.X509Certificate]::CreateFromSignedFile($env:WOTB_FILE)',
    '$pin=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($cert.GetRawCertData())).Replace("-","").ToLowerInvariant()',
    '$v=[Diagnostics.FileVersionInfo]::GetVersionInfo($env:WOTB_FILE)',
    '@{selfIssued=($cert.Subject -eq $cert.Issuer);pin=$pin;valid=($s.Status -eq "Valid" -and $s.SignatureType -eq "Authenticode");timestamp=($null -ne $s.TimeStamperCertificate);publisher=$cert.Subject;product=$v.ProductName;version=$v.ProductVersion;original=$v.OriginalFilename} | ConvertTo-Json -Compress',
  ].join('\n')
  const { stdout } = await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, timeout: 30000, env: { ...process.env, WOTB_FILE: file } })
  return JSON.parse(stdout)
}
async function verifyBinary(file, version, trusted, installer, read = inspect) {
  channel(trusted.base, trusted.pin, trusted.publisher, trusted.recordPin)
  const s = await read(file)
  requireValue(s.valid === true && s.selfIssued === false && s.timestamp === true && s.pin === trusted.pin &&
    s.publisher === trusted.publisher && s.product === product &&
    (s.version === version || (!installer && s.version === version + '.0')) &&
    (!installer || s.original === installerIdentity), 'Untrusted stable Windows binary')
}

// Preview trust is private to this verifier. Stable always requires native Windows trust.
async function inspectPreview(file) {
  const info = await inspect(file)
  const env = process.env
  const args = ['verify', '-CAfile', env.WINDOWS_PREVIEW_LEAF, '-TSA-CAfile', env.WINDOWS_TIMESTAMP_ROOTS,
    '-require-leaf-hash', 'sha256:' + info.pin, '-in', file]
  const { stdout } = await promisify(execFile)(env.WINDOWS_PREVIEW_VERIFIER, args, { windowsHide: true, timeout: 60000 })
  return { ...info, valid: true, timestamp: stdout.includes('Timestamp Server Signature verification: ok') }
}
async function verifyPreview(file, version, pin, installer, read = inspectPreview) {
  const s = await read(file)
  requireValue(/^[a-f0-9]{64}$/.test(pin) && s.valid === true && s.selfIssued === true && s.timestamp === true &&
    s.pin === pin && s.publisher === previewPublisher && s.product === product &&
    (s.version === version || (!installer && s.version === version + '.0')) &&
    (!installer || s.original === 'WoTBTools-preview-x64-Setup.exe'), 'Wrong preview identity')
}

async function verifyInstaller(file, record, trusted, read = inspect) {
  verifyRecord(record, trusted)
  const actual = await hashes(file)
  requireValue(['size', 'sha256', 'sha512'].every(k => actual[k] === record[k]), 'Damaged installer')
  await verifyBinary(file, record.version, trusted, true, read)
}
module.exports = { installation, installerUrl, previewPublisher, previewBase, verifyEnvelope, verifyPreview, base, signedBytes, verifyRecord, appId, product, installerIdentity, requireValue, compare, filename, channel, checkConfig,
  checkRecord, feed, checkUpdate, hashes, verifyBinary, verifyInstaller }
