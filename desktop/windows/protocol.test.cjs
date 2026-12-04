const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtemp, mkdir, writeFile, readFile, rm, realpath } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { serveBundle } = require('./protocol.cjs')

test('应用协议返回可执行资源的正确类型，HTML 刷新不会吞掉缺失资源', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wotb-protocol-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'assets'))
  await writeFile(join(dir, 'index.html'), '<script>window.boot=true</script>')
  await writeFile(join(dir, 'assets', 'parser.wasm'), Uint8Array.of(0, 97, 115, 109))
  const get = (path, headers) => serveBundle(dir, new Request('wotbtools://app' + path, { headers }), async url => new Response(await readFile(new URL(url))))
  const { isAppPage } = require('./desktop-config.cjs')
  for (const path of ['/download', '/download/android', '/download/windows']) {
    for (const suffix of ['', '/?lang=en']) {
      assert.ok(isAppPage('wotbtools://app' + path + suffix))
      const page = await get(path + suffix, { Accept: 'text/html' })
      assert.equal(page.status, 200)
      assert.match(await page.text(), /window.boot/)
    }
  }
  for (const path of ['/download/android/version.json', '/download/windows/other', '/download/unknown']) {
    assert.equal(isAppPage('wotbtools://app' + path), false)
    assert.equal((await get(path, { Accept: 'text/html' })).status, 404)
  }
  const document = await get('/sponsor', { Accept: 'text/html' })
  assert.equal(document.status, 200)
  assert.match(document.headers.get('Content-Security-Policy'), /'sha256-[^']+'/)
  assert.equal((await get('/missing.js', { Accept: 'text/html' })).status, 404)
  const wasm = await get('/assets/parser.wasm')
  assert.equal(wasm.headers.get('Content-Type'), 'application/wasm')
  assert.equal((await wasm.arrayBuffer()).byteLength, 4)
  for (const url of ['wotbtools://foreign/', 'wotbtools://app/%2e%2e%2foutside', 'wotbtools://app/C%3a/Windows']) {
    assert.equal((await serveBundle(dir, new Request(url), () => assert.fail('unexpected read'))).status, 403)
  }
})
