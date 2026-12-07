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
  if (action === 'preview-status') {
    const result = await rpc({ op: 'status' })
    requireValue(result.result === 'ready', 'Receiver not ready')
    const trust = await (await remote(trustUrl)).json()
    await authorized({ ...result.state, url: env.DOWNLOAD_URL }, trust)
    console.log('Receiver ready at revision', result.state.publication.revision)
    return
  }
  if (action === 'preview-withdraw') return withdraw()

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
  if (action === 'preview-check') return
  if (action === 'preview-rollback') {
    const status = await rpc({ op: 'status' })
    requireValue(status.previous && status.previous.source === original.source &&
      status.previous.sha256 === original.sha256, 'Expected the previous active archive')
    await verifyPublic(status.previous)
    return publishPreview(status.previous, 'rollback', 'rollback', status)
  }
  requireValue(['preview-stage', 'preview-promote', 'preview-auto', 'preview-retry'].includes(action), 'Unknown preview operation')
  if (record.delivery === 'aliyun') {
    requireValue(action !== 'preview-stage', 'Preview staging now requires the approved share')
    const range = await fetch(record.url, { headers: { Range: 'bytes=0-31' }, redirect: 'error', signal: AbortSignal.timeout(30000) })
    requireValue(range.status === 206 && range.headers.get('content-range') === 'bytes 0-31/' + record.size &&
      (await range.arrayBuffer()).byteLength === 32, 'Range unavailable')
  }
  for (let attempt = 0; ; attempt++) {
    try { await verifyPublic(record); break } catch (error) {
      if (attempt >= 2) throw error
      await pause()
    }
  }
  if (action === 'preview-stage') return
  if (action === 'preview-promote') accepted(JSON.parse(env.ACCEPTANCE), record)
  else requireValue(env.SMOKE_SHA === record.sha256, 'Missing exact installer smoke result')
  await publishPreview(record, action === 'preview-auto' ? 'publish' : 'resume',
    action === 'preview-promote' ? 'manual' : 'smoke')
}
async function verifyPublic(record, share = shareResponse, verify = checkBytes) {
  {
    const response = record.delivery === 'share' ? await share(record) : await remote(record.url)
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
      await verify(temp, record, true)
    } finally { fs.rmSync(temp, { force: true }) }
  }
  console.log('Anonymous signature and both hashes verified', record.version, record.size, record.sha256)
}

const rpc = payload => send('preview', 'v2', '0.0.0', { protocol: 2, ...payload })
const expected = ({ publication: { revision, current } }) => ({ revision, current })
const pause = () => new Promise(resolve => setTimeout(resolve, 3000))
async function confirm(state, readback = confirmPointer, wait = pause) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try { await readback(state); return true } catch {
      if (attempt < 3) await wait()
    }
  }
  return false
}
async function change(before, request, call = rpc) {
  const payload = { ...request, expected: expected(before.state) }
  let result
  try { result = await call(payload) } catch {
    try { result = await call({ op: 'status' }) } catch {
      throw Error('Publication state unknown. Check receiver status and public pointer before retry.')
    }
    if (isDeepStrictEqual(result.state, before.state)) throw Error('No observed change. Inspect receiver and retry.')
    requireValue(result.state.publication.revision === payload.expected.revision + 1 &&
      result.state.publication.current && (request.op === 'withdraw'
        ? !result.state.enabled && result.state.publication.current === payload.expected.current
        : result.state.publication.run === request.evidence.run && result.state.publication.attempt === request.evidence.attempt),
    'Publication changed or unknown. Inspect status.')
  }
  requireValue(['ready', 'published', 'already-published'].includes(result.result),
    ['conflict', 'superseded'].includes(result.result) ? result.result : 'Receiver rejected request')
  const { publication, enabled, ...record } = result.state
  requireValue(Number.isSafeInteger(publication.revision) &&
    (result.result === 'already-published' || publication.revision === payload.expected.revision + 1),
  'Unexpected receiver revision')
  requireValue(request.op === 'withdraw' ? enabled === false : enabled === true &&
    isDeepStrictEqual(record, request.record), 'Unexpected publication receipt')
  console.log('Preview revision', payload.expected.revision, '->', publication.revision, result.result)
  return result
}
async function withdraw() {
  const before = await rpc({ op: 'status' })
  requireValue(before.state.version === process.env.VERSION && before.state.source === process.env.BUILD_COMMIT,
    'Withdrawal must identify the current source and version')
  const result = await change(before, { op: 'withdraw' })
  requireValue(await confirm(result.state), 'Withdrawal confirmation unknown. Check status.')
}
function evidence(record, kind) {
  return { run: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT,
    source: record.source, sha256: record.sha256, kind }
}
async function authorized(record, trust) {
  const { verifiedWindowsDownload } = await import('../../../frontend/src/platform/windowsDownload.ts')
  requireValue(trust.mode === 'preview-policy' &&
    verifiedWindowsDownload({ ...record, enabled: true }, trust)?.preview, 'Website has not authorized this preview')
}
async function publishPreview(record, op, kind, status) {
  const page = await remote('https://wotbtools.com/download/windows')
  requireValue(page.headers.get('content-type')?.includes('text/html') && (await page.text()).includes('id="app"'), 'Website unavailable')
  const trust = await (await remote(trustUrl)).json()
  await authorized(record, trust)
  const before = status || await rpc({ op: 'status' })
  if (op === 'publish' || (op === 'resume' && record.version !== before.state.publication.high)) requireValue(require('./gate.cjs').fresh(record.source, record.version), 'superseded')
  const result = await change(before, { op, record, evidence: evidence(record, kind) })
  if (await confirm(result.state)) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      'Confirmed ' + record.version + ' ' + record.source + ' ' + record.sha256 + ' (' + record.size +
      ' bytes, signature and public hashes verified), revision ' + before.state.publication.revision +
      ' → ' + result.state.publication.revision + '\n')
    return
  }
  requireValue(op !== 'rollback' && result.result !== 'already-published' && result.previous &&
    result.state.publication.revision === before.state.publication.revision + 1 &&
    result.state.publication.run === process.env.GITHUB_RUN_ID &&
    result.state.publication.attempt === process.env.GITHUB_RUN_ATTEMPT,
  'Public confirmation unknown. Inspect status before manual recovery.')
  const prior = result.previous
  await authorized(prior, trust)
  await verifyPublic(prior)
  const restored = await change(result, { op: 'rollback', record: prior, evidence: evidence(prior, 'rollback') })
  requireValue(await confirm(restored.state), 'Rollback confirmation unknown. Inspect status.')
  throw Error('Public confirmation failed. Previous version restored. Use preview-retry after investigation.')
}
if (require.main === module) main().catch(error => {
  // Network errors can contain transient service URLs. Never print nested exceptions.
  console.error(/https?:|[\r\n]/i.test(error.message)
    ? 'Preview verification or cloud transfer failed. Check credentials, exact path and archived bytes.' : error.message)
  process.exitCode = 1
})
module.exports = { link, accepted, authorized, change, confirm, verifyPublic }
