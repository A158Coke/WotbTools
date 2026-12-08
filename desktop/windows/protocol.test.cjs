const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtemp, mkdir, writeFile, readFile, rm, realpath } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { serveBundle } = require('./protocol.cjs')

const { digest } = require('./bundle-policy.cjs')
const documents = {
  'index.html': { sha256: digest('<script>window.boot=true</script>'), inlineScriptHashes: [digest('window.boot=true')] },
}

test('应用协议返回可执行资源的正确类型，HTML 刷新不会吞掉缺失资源', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wotb-protocol-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'assets'))
  await writeFile(join(dir, 'index.html'), '<script>window.boot=true</script>')
  await writeFile(join(dir, 'assets', 'parser.wasm'), Uint8Array.of(0, 97, 115, 109))
  const get = (path, headers) => serveBundle({ root: dir, documents }, new Request('wotbtools://app' + path, { headers }), async url => new Response(await readFile(new URL(url))))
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
    assert.equal((await serveBundle({ root: dir, documents }, new Request(url), () => assert.fail('unexpected read'))).status, 403)
  }
})

test('比较 Worker、Pyodide 和引擎 ZIP 以包内资源从应用协议加载', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wotb-protocol-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'assets'))
  await mkdir(join(dir, 'compare-python'))
  await writeFile(join(dir, 'index.html'), '<script>window.boot=true</script>')
  const files = [
    ['assets/compare.worker-test.js', 'text/javascript', Buffer.from('export {}')],
    ['compare-python/pyodide-module.js', 'text/javascript', Buffer.from('export {}')],
    ['compare-python/pyodide.asm.wasm', 'application/wasm', Buffer.of(0, 97, 115, 109)],
    ['assets/sources-test.zip', null, Buffer.of(80, 75, 3, 4)],
  ]
  const get = path => serveBundle({ root: dir, documents }, new Request('wotbtools://app/' + path, {
    headers: { Accept: 'text/html' },
  }), async url => new Response(await readFile(new URL(url))))
  for (const [file, type, bytes] of files) {
    await writeFile(join(dir, file), bytes)
    const response = await get(file)
    assert.equal(response.status, 200)
    assert.ok(!response.headers.get('Content-Type')?.includes('text/html'))
    if (type) assert.equal(response.headers.get('Content-Type'), type)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
    await rm(join(dir, file))
    assert.equal((await get(file)).status, 404)
  }
})
