import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inlineHashes, stageSecurity, verifySecurity } from './build-security-manifest.mjs'
import policy from './bundle-policy.cjs'
import runtime from './runtime-policy.cjs'
import protocol from './protocol.cjs'
import transport from './desktop-transport.cjs'
import { verifyPreviewDist } from './verify-preview-dist.mjs'

const { config, digest, encode, loadBundle, manifestName } = policy
const source = 'a'.repeat(40)
const profile = 'windows-login'
const html = '<script>boot()</script><script>retry()</script>'

function fixture(t) {
  const app = mkdtempSync(join(tmpdir(), 'windows-security-'))
  t.after(() => rmSync(app, { recursive: true, force: true }))
  const ui = join(app, 'ui')
  mkdirSync(ui)
  const write = (file, value) => writeFileSync(join(app, file), value)
  write('package.json', encode({ windowsLogin: true, windowsRelease: { source } }))
  write('ui/version.json', encode({ buildCommit: source }))
  write('ui/index.html', html)
  write('ui/silent-check-sso.html', '<script>sso()</script>')
  const expected = stageSecurity(ui, app, profile, source)
  return { app, ui, write, expected }
}

test('production policy permits only canonical origins, native identity and the exact loopback callback', () => {
  const check = runtime.validateConfig
  assert.deepEqual(check({ ...config, siteOrigin: config.siteOrigin + '/' }), config)
  for (const key of Object.keys(config)) {
    for (const value of [undefined, null, 42, [config[key]]]) assert.throws(() => check({ ...config, [key]: value }))
  }
  for (const key of ['siteOrigin', 'authOrigin', 'assetOrigin']) {
    const origin = config[key]
    for (const value of [origin.replace('https:', 'http:'), origin.slice(6), origin.replace('//', '//user@'),
      ...['.invalid', ':444', '/path', '/..', '?', '#x', '\\', '\n'].map(s => origin + s)]) {
      assert.throws(() => check({ ...config, [key]: value }))
    }
  }
  for (const override of [{ realm: 'other' }, { windowsClientId: 'wotbtools-web' }, { callback: config.callback + '?' }]) {
    assert.throws(() => check({ ...config, ...override }))
  }
})

test('preview verifier rejects invalid effective configuration even with JS decoys', t => {
  const { app, ui, write } = fixture(t)
  mkdirSync(join(ui, '.vite'))
  mkdirSync(join(ui, 'assets'))
  write('ui/.vite/manifest.json', encode({ 'index.html': { file: 'assets/main.js' } }))
  const bait = [config.authOrigin, config.assetOrigin, 'wotbtools-web', 'wotbWindowsAuth'].join(' ')
  for (const key of ['authOrigin', 'assetOrigin']) {
    for (const [bad, main, unused] of [
      [config[key] + '.invalid', JSON.stringify(bait), ''],
      ['https://invalid.test/?next=' + config[key], JSON.stringify(bait), ''],
      ['https://invalid.test', '// ' + bait, ''],
      ['https://invalid.test', '', JSON.stringify(bait)],
    ]) {
      write('runtime-config.json', encode({ ...config, [key]: bad }))
      write('ui/assets/main.js', main)
      write('ui/assets/unused.js', unused)
      assert.throws(() => verifyPreviewDist(ui, source, '--windows-login', app), new RegExp(key))
    }
  }
})

test('HTML parser hashes browser text once and rejects unsupported script types', () => {
  const parse = text => inlineHashes(Buffer.from(text))
  assert.deepEqual(parse('<!--<script>comment</script>--><script type="application/json">{}</script>' +
    '<script src="a>b">ignored</script><script data-x=">" type=module> a\r\nb </SCRIPT ><script> a\nb </script>'),
  [digest(' a\nb ')])
  assert.throws(() => parse('<script type=importmap>{}</script>'), /Unsupported/)
})

test('bundle root matches protocol path resolution and rejects links outside the UI', async t => {
  const { app, ui, write } = fixture(t)
  const bundle = loadBundle(app, profile)
  assert.equal(bundle.root, await realpath(ui))
  const outside = join(app, 'outside')
  mkdirSync(outside)
  write('outside/asset.js', 'private')
  symlinkSync(outside, join(ui, 'linked'), 'junction')
  const response = await protocol.serveBundle(bundle, new Request('wotbtools://app/linked/asset.js'), assert.fail)
  assert.equal(response.status, 403)
})

test('both sessions use document-specific permissions for GET and HEAD and reject drift', async t => {
  const { app, write } = fixture(t)
  const bundle = loadBundle(app, profile)
  const request = (path, method) => new Request('wotbtools://app' + path, { method, headers: { accept: 'text/html' } })
  const get = (path, method) => protocol.serveBundle(bundle, request(path, method), assert.fail)
  const home = await get('/?view=replay')
  assert.equal(home.status, 200)
  const csp = home.headers.get('content-security-policy')
  assert.equal(await home.text(), html)
  for (const script of ['boot()', 'retry()']) assert.ok(csp.includes(digest(script)))
  assert.ok(!csp.includes(digest('sso()')))
  const sso = await get('/silent-check-sso.html')
  assert.equal(sso.status, 200)
  assert.ok(sso.headers.get('content-security-policy').includes(digest('sso()')))
  assert.ok(!sso.headers.get('content-security-policy').includes(digest('boot()')))
  const head = await transport.serveOnline(bundle, request('/download/windows/?x', 'HEAD'), assert.fail)
  assert.equal(head.status, 200)
  assert.deepEqual([...head.headers], [...home.headers])
  assert.equal(head.body, null)
  unlinkSync(join(bundle.root, 'silent-check-sso.html'))
  assert.equal((await get('/silent-check-sso.html')).status, 500)
  write('ui/extra.html', html)
  assert.equal((await get('/extra.html')).status, 403)
  for (const changed of [html + '<script>extra()</script>', html.replace('boot', 'extra')]) {
    write('ui/index.html', changed)
    for (const method of ['GET', 'HEAD']) {
      const denied = await get('/sponsor', method)
      assert.equal(denied.status, 500)
      assert.equal(denied.headers.get('content-security-policy'), "default-src 'none'")
      assert.equal(denied.headers.get('x-content-type-options'), 'nosniff')
      if (method === 'HEAD') assert.equal(denied.body, null)
    }
  }
})

test('package verification binds original bytes, inventory, release and profile', t => {
  const { app, write, expected } = fixture(t)
  const verify = () => verifySecurity(app, profile, source, expected)
  verify()
  assert.throws(() => loadBundle(app, 'hosted'))
  for (const [file, bad] of [['runtime-config.json', encode(config) + ' '], ['ui/index.html', html + ' '],
    ['ui/version.json', '{}'], ['package.json', '{}'], [manifestName, '{'], ['runtime-policy.cjs', '']]) {
    const path = join(app, file)
    const original = readFileSync(path)
    unlinkSync(path)
    assert.throws(verify)
    write(file, bad)
    assert.throws(verify)
    write(file, original)
  }
  for (const bad of [expected.replace('"schemaVersion": 1', '"schemaVersion": 2'),
    expected.replace(source, 'b'.repeat(40)), expected.replace(digest('boot()'), "' unsafe-inline"),
    expected.replace('"documents":', '"documents": {}, "documents":')]) {
    write(manifestName, bad)
    assert.throws(() => loadBundle(app, profile))
  }
  write(manifestName, expected)
  write('ui/new.html', html)
  assert.throws(verify, /inventory/)
})

test('research profiles require their own manifest and cannot load as release builds', t => {
  for (const mode of ['offline', 'hosted']) {
    const { app, ui, write } = fixture(t)
    write('package.json', encode({ windowsLogin: false }))
    unlinkSync(join(app, manifestName))
    stageSecurity(ui, app, mode, source)
    assert.throws(() => loadBundle(app, mode === 'offline' ? 'hosted' : 'offline'))
    write('package.json', encode({ windowsRelease: { source } }))
    assert.throws(() => loadBundle(app, mode))
  }
})

test('a self-consistent replacement UI and manifest still differ from the original build', t => {
  const { app, ui, write, expected } = fixture(t)
  write('ui/index.html', '<script>replacement()</script>')
  unlinkSync(join(app, manifestName))
  stageSecurity(ui, app, profile, source)
  assert.throws(() => verifySecurity(app, profile, source, expected), /differs/)
})
