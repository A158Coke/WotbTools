const { test } = require('node:test')
const assert = require('node:assert/strict')
const { gzipSync, gunzipSync } = require('node:zlib')
const { serveOnline } = require('./desktop-transport.cjs')

const roots = { site: 'https://site.example', assets: 'https://assets.example' }
const requestHeaders = { 'Content-Encoding': 'gzip', 'Content-Type': 'application/json', Cookie: 'private', 'X-Other': 'private' }
const responseHeaders = { 'X-Tournament-Csv-Import': '1', 'X-Tournament-Default-Rules': '1',
  'Set-Cookie': 'private', 'X-Other': 'private', 'Content-Encoding': 'gzip' }

test('compressed API bytes and their encoding arrive together without unrelated request headers', async () => {
  const body = gzipSync('{"replay":true}')
  const request = new Request('wotbtools://app/api/review', { method: 'POST', headers: requestHeaders, body })
  let received
  await serveOnline('', request, null, roots, async (url, options) => {
    received = { url, headers: options.headers, body: Buffer.from(await new Response(options.body).arrayBuffer()) }
    return new Response()
  })
  assert.equal(received.url.origin, roots.site)
  assert.equal(received.headers.get('content-encoding'), 'gzip')
  assert.equal(received.headers.get('content-type'), 'application/json')
  assert.equal(received.headers.has('cookie'), false)
  assert.equal(received.headers.has('x-other'), false)
  assert.deepEqual(received.body, body)
  assert.equal(gunzipSync(received.body).toString(), '{"replay":true}')
})

test('only API responses expose the two tournament capabilities, preserving absence and values', async t => {
  const send = async () => new Response('{}', { headers: responseHeaders })
  const get = path => new Request('wotbtools://app' + path, { headers: requestHeaders })
  const api = await serveOnline('', get('/api/tournament'), null, roots, send)
  let assetHeaders
  t.mock.method(globalThis, 'fetch', async (_, options) => { assetHeaders = options.headers; return send() })
  const asset = await serveOnline('', get('/agent-assets/index.json'), null, roots, send)
  assert.equal(assetHeaders.has('content-encoding'), false)
  const absent = await serveOnline('', get('/api/tournament'), null, roots, async () => new Response())
  for (const name of ['X-Tournament-Csv-Import', 'X-Tournament-Default-Rules']) {
    assert.equal(api.headers.get(name), '1')
    assert.equal(asset.headers.has(name), false)
    assert.equal(absent.headers.has(name), false)
  }
  for (const name of ['set-cookie', 'x-other', 'content-encoding']) assert.equal(api.headers.has(name), false)
})

test('production asset requests stay on the CDN without credentials or redirects', async t => {
  let sent
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    sent = { url, options }
    return new Response()
  })
  const request = new Request('wotbtools://app/agent-assets/v/42/index.json?host=other', {
    headers: { Cookie: 'private', Authorization: 'private' },
  })
  await serveOnline(null, request, null, require('./desktop-config.cjs').production, assert.fail)
  assert.equal(sent.url.href, 'https://assets.wotbtools.com/v/42/index.json?host=other')
  assert.equal(sent.options.credentials, 'omit')
  assert.equal(sent.options.redirect, 'error')
  assert.equal(sent.options.headers.has('cookie'), false)
  assert.equal(sent.options.headers.has('authorization'), false)
})
