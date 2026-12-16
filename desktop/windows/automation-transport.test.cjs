const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createTransport } = require('./testing/diagnostics/transport.cjs')
const { serveOnline } = require('./desktop-transport.cjs')
const { production } = require('./desktop-config.cjs')

function setup(kind) {
  const log = []
  const owner = { selectionId: 1, attempt: 1, sessionEpoch: 6 }
  const trace = createTransport(kind ? { kind, selectionId: 1, attempt: 1, assetPath: '/map/file.bin' } : undefined,
    (event, data, id) => log.push({ event, ...data, id }), epoch => epoch === 6 ? owner : null)
  const make = () => new Request('wotbtools://app/agent-assets/map/file.bin?secret=hidden', {
    headers: { 'x-replay-trace': '6-4', authorization: 'private' },
  })
  return { trace, log, make, owner }
}

test('单通道透传保留请求身份、真实字节和回退，内部标识不发送给上游', async t => {
  const { trace, log, make, owner } = setup()
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError() })
  const response = await serveOnline(null, make(), null, production, async (url, options) => {
    assert.equal(url.origin, production.assets)
    assert.equal(options.headers.has('x-replay-trace'), false)
    assert.equal(options.headers.has('authorization'), false)
    return new Response('1234')
  }, trace)
  assert.equal(trace.pending(), 1)
  assert.equal(await response.text(), '1234')
  assert.equal(trace.pending(), 0)
  assert.deepEqual(log.filter(r => r.event === 'request.end').map(r => [r.transport, r.outcome, r.loadedBytes]),
    [['native', 'failed', 0], ['system', 'completed', 4]])
  assert.ok(log.every(item => item.id === owner))
  assert.doesNotMatch(JSON.stringify(log), /hidden|private/)
})

test('切场只释放旧会话的故障，另一个真实请求继续读取', async t => {
  const { trace, make, log } = setup('headers-pending')
  const req = make()
  const url = new URL('https://example.test/map/file.bin')
  const blocked = trace.request(req, url, fetch).native(url, { signal: req.signal })
  t.mock.method(globalThis, 'fetch', async () => new Response('another'))
  const other = make()
  other.headers.set('x-replay-trace', '6-5')
  const live = await trace.request(other, url, fetch).native(url, { signal: other.signal })
  trace.abort('selection-released', 5)
  assert.equal(trace.pending(), 2)
  trace.abort('selection-released', 6)
  await assert.rejects(blocked)
  assert.equal(await live.text(), 'another')
  assert.equal(trace.pending(), 0)
  assert.equal(log.filter(r => r.event === 'fault.released').length, 1)
})

test('取消响应头故障不会再次挂起系统回退', async () => {
  const { trace, make, log } = setup('headers-pending')
  const request = serveOnline(null, make(), null, production, fetch, trace)
  trace.abort('selection-released', 6)
  assert.equal((await request).status, 502)
  assert.equal(trace.pending(), 0)
  assert.equal(log.filter(r => r.event === 'request.start').length, 1)
})

for (const kind of ['headers-pending', 'body-stalled']) {
  test(kind + ' 保留阶段，取消后只有一次终态', async () => {
    const { trace, log, make } = setup(kind)
    const req = make()
    const url = new URL('https://example.test/map/file.bin')
    const attempt = trace.request(req, url, fetch).native(url, { signal: req.signal })
    if (kind === 'headers-pending') {
      assert.equal(log.at(-1).headersAt, null)
      trace.abort('teardown')
      await assert.rejects(attempt)
    } else {
      const reader = (await attempt).body.getReader()
      assert.equal((await reader.read()).value.length, 4)
      assert.ok(log.at(-1).headersAt != null && log.at(-1).lastByteAt != null)
      assert.equal(log.at(-1).bodyCompleteAt, null)
      await reader.cancel()
    }
    assert.equal(trace.pending(), 0)
    assert.equal(log.filter(item => item.event === 'request.end' && item.outcome === 'cancelled').length, 1)
  })
}

test('只能发送明确许可的公共读取，外来会话不能触发故障', async t => {
  const { trace, log, make } = setup('fail-once')
  t.mock.method(globalThis, 'fetch', async () => new Response('ok'))
  const request = make()
  request.headers.set('x-replay-trace', '7-4')
  assert.equal(await (await serveOnline(null, request, null, production, fetch, trace)).text(), 'ok')
  assert.equal(log.some(item => item.event === 'fault.hit'), false)
  assert.equal((await serveOnline(null, make(), null, production, fetch, trace)).status, 503)
  assert.equal((await serveOnline(null, make(), null, production, fetch, trace)).status, 200)
  const blocked = new Request('wotbtools://app/api/health', { method: 'POST' })
  assert.equal((await serveOnline(null, blocked, null, production, fetch, trace)).status, 403)
})

for (const source of ['selection-released', 'client-abort', 'shutdown', 'teardown']) {
  test('native 超时与 system 之间撤销只释放一次 ' + source, async () => {
    const { trace, log, make } = setup('headers-pending')
    const original = new AbortController()
    const req = new Request(make(), { signal: original.signal })
    const url = new URL('https://example.test/map/file.bin')
    const wrappers = trace.request(req, url, fetch)
    const timer = new AbortController()
    const pending = wrappers.native(url, { signal: timer.signal })
    timer.abort()
    await assert.rejects(pending)
    assert.equal(trace.pending(), 0)
    assert.equal(log.at(-1).reason, 'native-timeout')
    if (source === 'client-abort') original.abort()
    else trace.abort(source, source === 'selection-released' ? 6 : undefined)
    trace.abort('teardown')
    assert.deepEqual(log.filter(r => r.event === 'fault.released').map(r => r.source), [source])
    await assert.rejects(wrappers.system(url, { signal: req.signal }))
    assert.equal(log.filter(r => r.event === 'request.start').length, 1)
  })
}

test('已取消的源信号不能注册 attempt，正常超时仍能启动 system', async () => {
  for (const aborted of [true, false]) {
    const { trace, log, make } = setup('headers-pending')
    const original = new AbortController()
    const req = new Request(make(), { signal: original.signal })
    if (aborted) original.abort()
    const url = new URL('https://example.test/map/file.bin')
    const wrappers = trace.request(req, url, fetch)
    await assert.rejects(wrappers.native(url, { signal: AbortSignal.abort() }))
    if (!aborted) {
      const pending = wrappers.system(url, { signal: req.signal })
      assert.equal(trace.pending(), 1)
      original.abort()
      await assert.rejects(pending)
    }
    assert.equal(trace.pending(), 0)
    assert.equal(log.filter(r => r.event === 'request.start').length, aborted ? 0 : 2)
    assert.deepEqual(log.filter(r => r.event === 'fault.released').map(r => r.source), ['client-abort'])
  }
})

test('未注入的真实请求由原始 signal 取消，按场释放无权代替它', async t => {
  const { trace, make, log } = setup()
  const original = new AbortController()
  const req = new Request(make(), { signal: original.signal })
  t.mock.method(globalThis, 'fetch', async (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const pending = serveOnline(null, req, null, production, fetch, trace)
  trace.abort('selection-released', 6)
  assert.equal(trace.pending(), 1)
  original.abort()
  await pending
  assert.equal(trace.pending(), 0)
  assert.equal(log.at(-1).reason, 'client-abort')
})

test('真实代理在 native 超时后切场，system 不能重新挂起同一个故障', async t => {
  const { trace, log, make } = setup('headers-pending')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const response = serveOnline(null, make(), null, production, fetch, trace)
  t.mock.timers.tick(10000)
  assert.equal(trace.pending(), 0)
  assert.equal(log.at(-1).reason, 'native-timeout')
  trace.abort('selection-released', 6)
  assert.equal((await response).status, 502)
  assert.deepEqual(log.filter(r => r.event === 'request.start').map(r => r.transport), ['native'])
  assert.deepEqual(log.filter(r => r.event === 'fault.released').map(r => r.source), ['selection-released'])
})
