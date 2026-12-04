const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { join } = require('node:path')
const { execFileSync } = require('node:child_process')
const { generateKeyPairSync, sign, createHash } = require('node:crypto')
const policy = require('./policy.cjs')
const { configure } = require('./updates.cjs')
const { accept } = require('./publish.cjs')

// Disposable test identity, never installed in a certificate store.
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const openssl = process.platform === 'win32'
  ? join(execFileSync('where.exe', ['git.exe'], { encoding: 'utf8' }).split(/\r?\n/)[0], '../../usr/bin/openssl.exe')
  : 'openssl'
function testCertificate() {
  const dir = fs.mkdtempSync(join(require('node:os').tmpdir(), 'wotb-test-cert-'))
  const key = join(dir, 'fixture.pem')
  try {
    fs.writeFileSync(key, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
    const args = ['req', '-x509', '-new', '-key', key, '-days', '1',
      '-subj', '/O=WotBTools/OU=WotBTools/CN=WotBTools', '-outform', 'DER']
    return execFileSync(openssl, args)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}
const cert = testCertificate()
const trusted = policy.channel(policy.base, 'c'.repeat(64), 'CN=Test Trusted Publisher', createHash('sha256').update(cert).digest('hex'))
const config = { provider: 'generic', url: policy.base, publisherName: [trusted.publisher] }
const version = '1.1.0'
const file = policy.filename(version)
const identity = { valid: true, selfIssued: false, timestamp: true, pin: trusted.pin, publisher: trusted.publisher,
  product: policy.product, version, original: policy.installerIdentity }
async function fixture(t) {
  const dir = fs.mkdtempSync(join(require('node:os').tmpdir(), 'windows-release-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, file)
  fs.writeFileSync(path, 'test bytes')
  const record = { schemaVersion: 1, appId: policy.appId, releaseId: 'windows-x64-' + version, version,
    channel: 'stable', os: 'win32', arch: 'x64', minimumOs: 'Windows 10', source: 'a'.repeat(40), frontendSource: 'a'.repeat(40),
    publisher: trusted.publisher, pin: trusted.pin, certificate: cert.toString('base64'),
    url: policy.installerUrl(version), file, ...await policy.hashes(path) }
  record.signature = sign('sha256', policy.signedBytes(record), privateKey).toString('base64')
  return { dir, path, record }
}

test('requires pinned packaged configuration and explicit full updates', async () => {
  policy.checkConfig(config, trusted)
  for (const change of [{ publisherName: null }, { publisherName: ['other'] }, { url: 'https://example.com/' }, { channel: 'beta' }]) {
    assert.throws(() => policy.checkConfig({ ...config, ...change }, trusted))
  }
  assert.throws(() => policy.channel(policy.base, ''))
  const updater = {}
  configure(updater, trusted, () => null)
  for (const key of ['autoDownload', 'autoInstallOnAppQuit', 'allowPrerelease', 'allowDowngrade']) assert.equal(updater[key], false)
  assert.equal(updater.disableWebInstaller && updater.disableDifferentialDownload, true)
  assert.ok(await updater.verifyUpdateCodeSignature([], 'missing'))
})

test('binds the native feed to a signed stable record and rejects replay, downgrade and substitution', async t => {
  const { record } = await fixture(t)
  assert.equal(record.url, policy.base + file)
  const feed = policy.feed(record)
  assert.equal(policy.checkUpdate(feed, '1.0.0', trusted), record)
  for (const current of [version, '1.2.0']) assert.throws(() => policy.checkUpdate(feed, current, trusted))
  for (const change of [{ version: '2.0.0-beta' }, { packages: {} }, { files: [] }, { path: 'other.exe' }]) {
    assert.throws(() => policy.checkUpdate({ ...feed, ...change }, '1.0.0', trusted))
  }
  for (const change of [{ arch: 'arm64' }, { channel: 'candidate' }, { sha256: '0'.repeat(64) },
    { signature: '' }, { publisher: 'other' }, { certificate: 'invalid' }]) {
    assert.throws(() => policy.verifyRecord({ ...record, ...change }, trusted))
  }
  assert.throws(() => policy.verifyRecord(record, { ...trusted, pin: 'b'.repeat(64) }))
})

test('fresh and cached bytes require the exact signer, product, timestamp and content', async t => {
  const { path, record } = await fixture(t)
  const verify = read => policy.verifyInstaller(path, record, trusted, read)
  await verify(async () => identity)
  for (const change of [{ valid: false }, { selfIssued: true }, { selfIssued: undefined }, { timestamp: false }, { publisher: 'CN=Other' }, { pin: '' },
    { version: '0.9.0' }, { original: 'uninstaller.exe' }, { product: 'Other' }]) {
    await assert.rejects(verify(async () => ({ ...identity, ...change })))
  }
  await assert.rejects(verify(async () => { throw new Error('verifier timeout') }))
  fs.writeFileSync(path, 'Test bytes')
  await assert.rejects(verify(async () => identity), /Damaged/)
})

test('promotion requires evidence for the exact signed bytes', async t => {
  const { record } = await fixture(t)
  assert.throws(() => accept({}, record))
  assert.throws(() => accept({ ...record, previous: '0.9.0' }, record), /evidence/)

})

test('the website verifies the actual signed release independently of Aliyun', async t => {
  const { record } = await fixture(t)
  const { verifiedWindowsDownload } = await import('../../../frontend/src/platform/windowsDownload.ts')
  const key = new (require('node:crypto').X509Certificate)(cert).publicKey
  const trust = { enabled: true, channel: 'stable', publisher: trusted.publisher, pin: trusted.pin, spki: key.export({ type: 'spki', format: 'der' }).toString('base64') }
  const value = { ...record, enabled: true }
  assert.equal((await verifiedWindowsDownload(value, trust)).url, value.url)
  assert.equal(await verifiedWindowsDownload(value, { enabled: false }), null)
  assert.equal(await verifiedWindowsDownload({ ...value, sha256: 'b'.repeat(64) }, trust), null)
})

test('preview signing is isolated even on a runner that trusts the test certificate', async t => {
  const { record } = await fixture(t)
  const preview = { ...identity, selfIssued: true, publisher: policy.previewPublisher,
    product: policy.product, original: 'WoTBTools-preview-x64-Setup.exe' }
  await policy.verifyPreview('fixture', version, trusted.pin, true, async () => preview)
  await assert.rejects(policy.verifyBinary('fixture', version, trusted, true, async () => preview))
  await assert.rejects(policy.verifyPreview('fixture', version, trusted.pin, true, async () => identity))
  const previewRecord = { ...record, channel: 'preview', appId: policy.appId }
  assert.throws(() => policy.verifyRecord(previewRecord, trusted))
  assert.throws(() => policy.feed(previewRecord))
  assert.throws(() => policy.channel(policy.base, trusted.pin, '', trusted.recordPin))
  assert.throws(() => policy.verifyRecord(record, { ...trusted, recordPin: '0'.repeat(64) }))
})

test('full update keeps the previous verified installer and only hands off after confirmation and recheck', async t => {
  const { dir, path, record } = await fixture(t)
  const current = '1.0.0'
  const old = { ...record, version: current, releaseId: 'windows-x64-' + current,
    file: policy.filename(current), url: policy.installerUrl(current) }
  old.signature = sign('sha256', policy.signedBytes(old), privateKey).toString('base64')
  fs.writeFileSync(join(dir, 'app-update.yml'), JSON.stringify(config))
  const previous = join(dir, 'Recovery', old.file)
  const pending = join(dir, 'Recovery', 'pending.json')
  let scenario, installs = 0, downloads = 0
  const originalFetch = global.fetch
  t.after(() => { global.fetch = originalFetch })
  global.fetch = async url => {
    if (url === trusted.base + current + '/release.json') return Response.json(old)
    if (url === old.url) return new Response(scenario === 'truncated' ? 'test' : 'test bytes')
    assert.equal(url, trusted.base + 'latest.yml')
    return Response.json(scenario === 'withdrawn' ? { withdrawn: true } : policy.feed(record))
  }
  class Updater extends require('node:events').EventEmitter {
    netSession = { webRequest: { onBeforeRequest() {} } }
    async checkForUpdates() { return { isUpdateAvailable: true, updateInfo: policy.feed(record) } }
    async downloadUpdate() {
      downloads++
      if (scenario === 'interrupted') throw new Error('network unavailable')
      return [path] // Cached path, no signature hook.
    }
    quitAndInstall() { installs++ }
  }
  const dialog = { async showMessageBox({ buttons }) {
    if (!buttons) return {}
    if (buttons[1] === '下载') return { response: scenario === 'decline' ? 0 : 1 }
    if (scenario === 'changed') fs.writeFileSync(path, 'Test bytes')
    return { response: scenario === 'later' ? 0 : 1 }
  } }
  const dependencies = { resources: dir, updater: { NsisUpdater: Updater, CancellationToken: class {} },
    inspect: async file => ({ ...identity, version: file.startsWith(previous) ? current : version }) }
  const menu = v => require('./updates.cjs').updateMenu({ app: { getVersion: () => v }, dialog }, trusted, dir, dependencies)
  const check = menu(current).items[0].click
  for (scenario of ['decline', 'truncated', 'interrupted', 'later', 'withdrawn', 'changed']) {
    await check()
    assert.equal(installs, 0, scenario)
    assert.equal(fs.existsSync(pending), false)
    if (['decline', 'truncated'].includes(scenario)) assert.equal(downloads, 0)
  }
  assert.equal(fs.readFileSync(previous, 'utf8'), 'test bytes')
  assert.equal(fs.existsSync(previous + '.part.exe'), false)
  fs.writeFileSync(path, 'test bytes')
  scenario = 'confirmed'
  await check()
  assert.equal(installs, 1)
  await menu(current).started()
  assert.equal(fs.existsSync(pending), true)
  await menu(version).started()
  assert.equal(fs.existsSync(pending), false)
})

test('preview and stable share the installation identity, CI remains separate', () => {
  assert.deepEqual(policy.installation('preview'), policy.installation('stable'))
  assert.notEqual(policy.installation('candidate').appId, policy.appId)
  assert.notEqual(policy.installation('candidate').data, policy.installation('stable').data)
})

test('manual notices support a signed share or Aliyun link and the later stable handoff', async t => {
  const { record } = await fixture(t)
  const { link, accepted } = require('./preview.cjs')
  const { announcement, previewTarget, manualMenu } = require('./manual.cjs')
  const { verifiedWindowsDownload } = await import('../../../frontend/src/platform/windowsDownload.ts')
  const spki = new (require('node:crypto').X509Certificate)(cert).publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const trust = { enabled: true, channel: 'preview', pin: trusted.pin, publisher: policy.previewPublisher, spki }
  const original = { ...record, version: '0.9.0', channel: 'preview', publisher: trust.publisher,
    file: 'WoTBTools-preview-0.9.0-x64-Setup.exe', releaseId: 'preview-x64-0.9.0' }
  assert.throws(() => link(original, 'share', ''))
  const key = trusted.recordPin
  for (const url of ['https://share.example/public/file', '']) {
    const pointer = link(original, url ? 'share' : 'aliyun', url || 'https://ignored.example/')
    pointer.signature = sign('sha256', policy.signedBytes(pointer), privateKey).toString('base64')
    const value = { ...pointer, enabled: true }
    const get = async path => path.endsWith('windows-trust.json') ? trust : value
    assert.equal(previewTarget(pointer, key).sha256, record.sha256)
    assert.equal((await verifiedWindowsDownload(value, trust)).url, url || policy.previewBase + original.file)
    assert.equal(await verifiedWindowsDownload({ ...value, url: 'https://other.example/' }, trust), null)
    assert.throws(() => previewTarget({ ...pointer, url: 'file:///bad' }, key))
    assert.throws(() => accepted({ ...pointer, url: 'https://other.example/' }, pointer))
    assert.deepEqual(await announcement('0.8.0', key, get), { stable: false, version: '0.9.0' })
    assert.equal(await announcement('0.9.0', key, get), null)
    assert.throws(() => policy.checkUpdate({ windows: pointer }, '0.8.0', trusted))
  }
  const stable = { ...trust, channel: 'stable', publisher: record.publisher }
  const get = async path => path.endsWith('windows-trust.json') ? stable : { ...record, enabled: true }
  assert.deepEqual(await announcement('0.9.0', key, get), { stable: true, version })
  const opened = []
  const originalFetch = global.fetch
  t.after(() => { global.fetch = originalFetch })
  global.fetch = async path => Response.json(await get(path))
  const item = manualMenu({ app: { getVersion: () => '0.9.0' }, dialog: { showMessageBox: async () => ({ response: 1 }) },
    shell: { openExternal: url => opened.push(url) } }, key)
  await item.click()
  assert.deepEqual(opened, ['https://wotbtools.com/download/windows'])
})

test('share readback follows only the public mirror and rejects HTML, missing files and foreign redirects', async () => {
  const { shareResponse } = require('./origin.cjs')
  const record = { url: 'https://cloud.tsinghua.edu.cn/d/example/', file: 'preview.exe' }
  const urls = []
  const response = await shareResponse(record, async url => {
    urls.push(url.href)
    return urls.length === 1 ? Response.redirect('https://cloud.tsinghua.edu.cn/files/preview.exe') : new Response('bytes')
  })
  assert.equal(await response.text(), 'bytes')
  assert.equal(urls[0], record.url + 'files/?p=/preview.exe&dl=1')
  for (const bad of [new Response('', { status: 404 }), new Response('', { headers: { 'Content-Type': 'text/html' } }),
    Response.redirect('https://other.example/file')]) {
    await assert.rejects(shareResponse(record, async () => bad))
  }
})
