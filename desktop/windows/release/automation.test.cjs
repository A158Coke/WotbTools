const test = require('node:test')
const assert = require('node:assert/strict')
const { bump, versionAt, push } = require('./gate.cjs')
const { upload } = require('./cloud.cjs')
const { authorized, change, confirm } = require('./preview.cjs')
const { shareResponse } = require('./origin.cjs')
const trust = require('../../../frontend/public/windows-trust.json')
const source = 'a'.repeat(40)
const record = {
  schemaVersion: 1, appId: 'com.wotbtools.desktop', version: '0.9.2', releaseId: 'preview-x64-0.9.2',
  channel: 'preview', arch: 'x64', os: 'win32', minimumOs: 'Windows 10', source, frontendSource: source,
  publisher: trust.publisher, pin: trust.pin, sha256: 'b'.repeat(64), sha512: Buffer.alloc(64).toString('base64'),
  size: 1, delivery: 'share', url: trust.directories[0], file: 'WoTBTools-preview-0.9.2-x64-Setup.exe',
}
test('only numeric main Preview increases qualify, including multi-commit pushes', () => {
  assert.equal(bump('0.9.9', '0.9.10'), 'candidate')
  assert.equal(bump('0.9.9', '0.9.9'), 'unchanged')
  assert.match(bump('0.9.9', '1.0.0'), /manual/)
  for (const v of ['0.8.9', '0.09.9', '0.65536.0']) assert.throws(() => bump('0.9.9', v))
  assert.throws(() => versionAt(source, () => ({ version: '0.9.1', packages: { '': { version: '0.9.2' } } })))
  const env = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', GITHUB_REF_PROTECTED: 'true',
    GITHUB_REPOSITORY: 'A158Coke/WotbTools', GITHUB_SHA: source }
  const event = { ref: env.GITHUB_REF, before: 'b'.repeat(40), after: source, forced: false }
  const versions = ref => ({ [event.before]: '0.9.9', [source]: '0.9.10' })[ref]
  const run = (...args) => {
    if (args[0] === 'rev-parse') return source
    assert.deepEqual(args, ['merge-base', '--is-ancestor', event.before, source])
  }
  assert.equal(push(env, event, run, versions), 'candidate')
  for (const change of [{ before: '0'.repeat(40) }, { before: undefined }, { forced: true }, { after: event.before }]) {
    assert.throws(() => push(env, { ...event, ...change }, run, versions))
  }
  assert.throws(() => push({ ...env, GITHUB_EVENT_NAME: 'pull_request' }, event, run, versions))
})
test('explicit policy checks independent signer, source, digest and directory', async () => {
  await authorized(record, trust)
  for (const change of [{ source: 'c'.repeat(40) }, { pin: 'c'.repeat(64) }, { sha512: 'bad' },
    { url: record.url.replace('/d/', '/d/x') }, { channel: 'stable' }, { releaseId: 'bad' }]) {
    await assert.rejects(authorized({ ...record, ...change }, trust))
  }
  for (const change of [{ mode: undefined }, { mode: 'other' }, { schemaVersion: 3 }, { enabled: false },
    { directories: [] }, { version: record.version }]) await assert.rejects(authorized(record, { ...trust, ...change }))
})
const config = { CLOUD_REPO: 'a757b2fa-9bc9-42f9-bc90-d6a2c0a94ed0', CLOUD_DIR: '/test', CLOUD_TOKEN: 'fixture' }
const file = { name: record.file, size: record.size, type: 'file', id: 'fixture' }
const link = 'https://cloud.tsinghua.edu.cn/seafhttp/upload-api/example'
function sequence(...responses) {
  return async (_, options) => {
    assert.equal(options.redirect, 'error')
    if (options.body) assert.equal(options.body.get('replace'), '0')
    const next = responses.shift()
    if (next instanceof Error) throw next
    return next instanceof Response ? next : Response.json(next)
  }
}
test('no overwrite or blind POST retry, including lost upload receipt', async () => {
  const run = (...args) => upload(record, __filename, config, sequence(...args))
  assert.equal(await run([file]), 'existing')
  assert.equal(await run([], link, [file]), 'uploaded')
  assert.equal(await run([], link, Error('timeout'), [file]), 'recovered')
  await assert.rejects(run([], link, Error('timeout'), []))
  await assert.rejects(run([{ ...file, size: 2 }]))
  await assert.rejects(run([], link, [{ ...file, name: 'renamed' }]))
  await assert.rejects(run([], 'https://example.org/upload'))
  for (const status of [200, 403, 429, 503]) await assert.rejects(run(new Response('<html>', { status })))
  await assert.rejects(shareResponse(record, async () => Response.redirect('https://example.org')))
  await assert.rejects(shareResponse(record, async () => new Response('<html>', { headers: { 'content-type': 'text/html' } })))
})
test('lost commit receipt reconciles by status only, never writes withdrawal', async () => {
  const before = { state: { publication: { revision: 4, current: 'old' } } }
  const evidence = { run: '123', attempt: '1' }
  const state = { ...record, enabled: true, publication: { revision: 5, current: 'new', ...evidence } }
  const operations = []
  const request = { op: 'publish', record, evidence }
  const result = await change(before, request, async payload => {
    operations.push(payload.op)
    if (payload.op !== 'status') throw Error('timeout')
    return { result: 'ready', state }
  })
  assert.equal(result.state, state)
  assert.deepEqual(operations, ['publish', 'status'])
  await assert.rejects(change(before, request, async () => { throw Error() }), /unknown/)
  await assert.rejects(change(before, request, async () => ({ result: 'conflict' })), /conflict/)
  let calls = 0
  assert.equal(await confirm(state, async () => { calls++; throw Error() }, async () => {}), false)
  assert.equal(calls, 4)
})

test('bad public bytes or failed native signature stop before publication', async () => {
  const { verifyPublic } = require('./preview.cjs')
  await assert.rejects(verifyPublic(record, async () => new Response('x')), /bytes differ/)
  await assert.rejects(verifyPublic(record, async () => new Response('xx')), /Oversized/)
  await assert.rejects(verifyPublic(record, async () => new Response('x'), async (_, __, native) => {
    assert.equal(native, true)
    throw Error('bad signature')
  }), /bad signature/)
})
