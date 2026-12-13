const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createHash, generateKeyPairSync } = require('node:crypto')
const { EventEmitter } = require('node:events')
const { cancelOnPageExit } = require('./desktop-callback.cjs')
const { desktopAuth } = require('./desktop-auth.cjs')
const { callback, clientId, isAppPage } = require('./desktop-config.cjs')
const { serveOnline } = require('./desktop-transport.cjs')

const issuer = 'https://id.example/realms/test'
const site = 'https://site.example'
const assets = 'https://assets.example'
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const key = { ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256' }

function fixture() {
  const f = { exchanges: 0, revoked: 0, saved: null }
  const store = { requireAvailable() {}, read: () => f.saved, clear: () => { f.saved = null }, write: value => { f.saved = value } }
  async function open(value) {
    const url = new URL(value)
    const logout = url.pathname.endsWith('/logout')
    const p = url.searchParams
    const target = new URL(p.get(logout ? 'post_logout_redirect_uri' : 'redirect_uri'))
    assert.equal(target.href, callback + (logout ? 'logout' : 'login'))
    target.search = new URLSearchParams({ state: p.get('state'), iss: issuer })
    if (!logout) {
      assert.equal(p.get('code_challenge_method'), 'S256')
      f.challenge = p.get('code_challenge')
      f.nonce = p.get('nonce')
      f.provider = p.get('kc_idp_hint')
      target.searchParams.set('code', 'one-use-code')
    }
    f.last = target.href
    if (f.returnVia) return f.returnVia(target)
    await fetch(target)
  }
  async function request(url, options) {
    if (f.offline) throw new Error('private transport details')
    if (String(url).endsWith('/certs')) return f.keysOffline ? new Response(null, { status: 503 }) : Response.json({ keys: [key] })
    assert.equal(options.redirect, 'error')
    if (String(url) === site + '/api/users/profile') {
      assert.equal(options.method, 'PUT')
      assert.match(options.headers.Authorization, /^Bearer /)
      if (f.profile) return f.profile()
      return Response.json({ keycloakUserId: 'player' })
    }
    const p = new URLSearchParams(options.body)
    assert.equal(p.get('client_id'), clientId)
    if (String(url).endsWith('/revoke')) { f.revoked++; return new Response() }
    assert.ok(String(url).endsWith('/token'))
    if (p.get('grant_type') === 'authorization_code') {
      assert.equal(p.get('code'), 'one-use-code')
      assert.equal(p.get('redirect_uri'), callback + 'login')
      assert.equal(createHash('sha256').update(p.get('code_verifier')).digest('base64url'), f.challenge)
    } else {
      assert.equal(p.get('refresh_token'), 'rotation-' + f.exchanges)
    }
    f.exchanges++
    if (f.invalid) return Response.json({ error: 'invalid_grant' }, { status: 400 })
    const { SignJWT } = await import('jose')
    const sign = claims => new SignJWT({ sub: 'player', sid: 'session', iss: issuer, azp: clientId, ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: key.kid }).setIssuedAt().setExpirationTime('5m').sign(privateKey)
    return Response.json({
      access_token: await sign({ typ: 'Bearer', aud: 'wotbtools-api', windows_provider: f.provider, ...f.access }),
      id_token: await sign({ aud: clientId, nonce: f.nonce, ...f.id }),
      refresh_token: 'rotation-' + f.exchanges,
    })
  }
  f.start = (timeout = 4000) => desktopAuth({ issuer, site, store: f.store ?? store, request, open, timeout })
  return f
}

for (const provider of ['idp-qq', 'wargaming-asia']) {
  test(provider + ' binds account, rotates once across concurrent calls, restores and logs out', async () => {
    const f = fixture()
    const first = await f.start().login(provider)
    assert.equal(first.claims.windows_provider, provider)
    assert.deepEqual(Object.keys(first).sort(), ['claims', 'token'])
    const app = f.start()
    const [a, b] = await Promise.all([app.session(), app.session()])
    assert.equal(a.claims.sub, 'player')
    assert.equal(a.token, b.token)
    assert.equal(f.saved.refresh, 'rotation-2')
    assert.equal(await app.logout(), true)
    assert.equal(f.revoked, 1)
    assert.equal(await f.start().session(), null)
  })
}

test('rejects wrong state, duplicate parameters, wrong issuer and stale callbacks without consuming the new login', async () => {
  const f = fixture()
  let old
  f.returnVia = async url => {
    if (old) assert.equal((await fetch(old)).status, 400)
    for (const bad of [url.href + '&code=twice', url.href.replace('state=', 'state=bad'), url.href.replace('iss=', 'iss=bad')]) {
      assert.equal((await fetch(bad)).status, 400)
    }
    old = url.href
    const response = await fetch(url)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /text\/html/)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const page = await response.text()
    assert.match(page, /WoTBTools/)
    assert.match(page, /任务栏/)
    assert.doesNotMatch(page, /one-use-code|登录成功|<script/i)
    assert.equal(page.includes(url.searchParams.get('state')), false)
  }
  await f.start().login('idp-qq')
  await f.start().login('wargaming-asia')
  assert.equal(f.exchanges, 2)
})

test('browser denial, native cancellation and timeout leave no durable login', async () => {
  const f = fixture()
  const app = f.start()
  f.returnVia = url => { url.searchParams.delete('code'); url.searchParams.set('error', 'access_denied'); return fetch(url) }
  assert.equal(await app.login('idp-qq'), null)
  f.returnVia = () => app.cancel()
  assert.equal(await app.login('idp-qq'), null)
  f.returnVia = () => {}
  await assert.rejects(f.start(60).login('idp-qq'), { code: 'timeout' })
  assert.equal(f.saved, null)
  assert.equal(f.exchanges, 0)
})

test('mismatched issuer, audience, client, broker, nonce, subject, session and API account fail closed', async () => {
  for (const bad of [{ access: { iss: site } }, { access: { aud: 'other' } }, { access: { azp: 'other' } },
    { access: { windows_provider: 'wargaming-asia' } }, { id: { nonce: 'wrong' } },
    { id: { sub: 'other' } }, { id: { sid: 'other' } }, { profile: () => Response.json({ keycloakUserId: 'other' }) }]) {
    const f = Object.assign(fixture(), bad)
    await assert.rejects(f.start().login('idp-qq'))
    assert.equal(f.saved, null)
  }
})

test('expired authorization is a retryable failure, not a user cancellation', async () => {
  const f = fixture()
  f.invalid = true
  await assert.rejects(f.start().login('idp-qq'), /expired/)
  assert.equal(f.saved, null)
})

test('offline profile retains a verified rotation, invalid grant removes it', async () => {
  const f = fixture()
  await f.start().login('wargaming-asia')
  f.profile = () => { throw new Error('offline') }
  await assert.rejects(f.start().session())
  assert.equal(f.saved.refresh, 'rotation-2')
  f.invalid = true
  assert.equal(await f.start().session(), null)
  assert.equal(f.saved, null)
})

test('temporary profile failure rejects, but a rejected identity returns terminal null', async () => {
  const f = fixture()
  const app = f.start()
  await app.login('wargaming-asia')
  f.profile = () => new Response(null, { status: 503 })
  await assert.rejects(app.session(3600))
  f.profile = undefined
  assert.equal((await app.session()).claims.sub, 'player')
  f.profile = () => new Response(null, { status: 401 })
  assert.equal(await app.session(3600), null)
  assert.equal(f.saved, null)
})

test('unavailable keys retain the retry path, but a changed subject ends the session', async () => {
  const f = fixture()
  await f.start().login('wargaming-asia')
  const restored = f.start()
  f.keysOffline = true
  await assert.rejects(restored.session(), /keysUnavailable/)
  assert.ok(f.saved)
  // The production realm does not force rotation. Retry with the last verified credential.
  f.exchanges = 1
  f.keysOffline = false
  assert.equal((await restored.session()).claims.sub, 'player')
  f.access = { sub: 'different' }
  assert.equal(await restored.session(3600), null)
  assert.equal(f.saved, null)
})

test('Electron main-document reload cancels the browser transaction, while subframes and SPA navigation do not', async () => {
  const f = fixture()
  const app = f.start()
  const contents = new EventEmitter()
  cancelOnPageExit(contents, app.cancel)
  const navigate = (isMainFrame, isSameDocument) =>
    contents.emit('did-start-navigation', { isMainFrame, isSameDocument }, 'wotbtools://app/')
  f.returnVia = url => { navigate(false, false); navigate(true, true); return fetch(url) }
  assert.ok(await app.login('idp-qq'))
  f.returnVia = () => navigate(true, false)
  assert.equal(await app.login('idp-qq'), null)
  assert.equal(f.saved, null)
  f.returnVia = () => contents.emit('render-process-gone')
  assert.equal(await app.login('wargaming-asia'), null)
  assert.equal(f.exchanges, 1)
})

test('abandoning browser logout keeps storage empty and releases the callback for the next login', async () => {
  const f = fixture()
  const app = f.start()
  await app.login('wargaming-asia')
  f.returnVia = () => app.cancel()
  assert.equal(await app.logout(), null)
  assert.equal(f.revoked, 1)
  assert.equal(f.saved, null)
  assert.equal(await app.session(), null)
  assert.equal(await f.start().session(), null)
  f.returnVia = undefined
  assert.ok(await app.login('wargaming-asia'))
})

test('logout during a profile request prevents late login restoration', async () => {
  const f = fixture()
  const app = f.start()
  f.profile = async () => { await app.logout(); return Response.json({ keycloakUserId: 'player' }) }
  assert.equal(await app.login('idp-qq'), null)
  assert.equal(await app.session(), null)
})

test('only packaged documents can use the bridge and only the API receives authorization', async t => {
  assert.ok(isAppPage('wotbtools://app/?view=profile'))
  for (const url of [site, 'wotbtools://other/', 'wotbtools://app/api/users/profile', 'wotbtools://app/agent-assets/x']) {
    assert.equal(isAppPage(url), false)
  }
  const calls = []
  const send = async (url, options) => { calls.push([url.origin, options.headers.get('authorization'), options.redirect]); return Response.json({}) }
  const direct = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname === '/fallback') throw new Error('offline')
    return send(url, options)
  })
  const run = (path, method = 'GET') => serveOnline('', new Request('wotbtools://app' + path,
    { method, headers: { authorization: 'Bearer fixture' } }), null, { site, assets }, send)
  await run('/api/users/profile')
  await run('/agent-assets//other.example/index.json')
  assert.equal((await run('/agent-assets/index.json', 'POST')).status, 405)
  await run('/agent-assets/fallback')
  assert.equal(direct.mock.callCount(), 2)
  assert.deepEqual(calls, [[site, 'Bearer fixture', 'error'], [assets, null, 'error'], [assets, null, 'error']])
})

test('explicit login replaces unreadable storage and permits restart recovery', async t => {
  const fs = require('node:fs')
  const { join } = require('node:path')
  const { protectedStore } = require('./desktop-store.cjs')
  const dir = fs.mkdtempSync(join(require('node:os').tmpdir(), 'desktop-store-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const bad of ['invalid JSON', 'cannot decrypt']) {
    const f = fixture()
    f.store = protectedStore(dir, {
      isEncryptionAvailable: () => true,
      encryptString: text => Buffer.from(text),
      decryptString(bytes) {
        if (bytes.toString() === 'cannot decrypt') throw new Error('unreadable')
        return bytes.toString()
      },
    })
    const path = join(dir, 'windows-session.bin')
    fs.writeFileSync(path, bad)
    const host = f.start()
    await assert.rejects(async () => host.session(30))
    assert.equal(fs.readFileSync(path, 'utf8'), bad)
    assert.ok(await host.login('idp-qq'))
    assert.ok(await f.start().session(30))
  }
})

test('temporarily unavailable protected storage keeps the saved session and allows retry', async t => {
  const fs = require('node:fs')
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'desktop-retry-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let available = true
  const f = fixture()
  f.store = require('./desktop-store.cjs').protectedStore(dir, {
    isEncryptionAvailable: () => available,
    encryptString: text => Buffer.from(text),
    decryptString: bytes => bytes.toString(),
  })
  await f.start().login('idp-qq')
  available = false
  const host = f.start()
  assert.throws(() => host.session(30), /unavailable/)
  await assert.rejects(host.login('idp-qq'), { code: 'storage' })
  available = true
  assert.ok(await host.session(30))
})

test('network failure exposes only the controlled login code', async () => {
  const f = fixture()
  f.offline = true
  await assert.rejects(f.start().login('idp-qq'), { code: 'network', message: 'network' })
  assert.equal(f.saved, null)
})

test('production login opens the Windows authorization URL and cancels locally', async () => {
  let opened
  const auth = desktopAuth({
    ...require('./desktop-config.cjs').production,
    store: { requireAvailable() {}, clear() {}, read: () => null },
    request: assert.fail,
    open: async value => { opened = new URL(value); auth.cancel() },
  })
  assert.equal(await auth.login('idp-qq'), null)
  assert.equal(opened.origin, 'https://auth.wotbtools.com')
  assert.equal(opened.pathname, '/realms/wotbtools/protocol/openid-connect/auth')
  assert.equal(opened.searchParams.get('client_id'), 'wotbtools-windows')
  assert.equal(opened.searchParams.get('redirect_uri'), 'http://127.0.0.1:49173/windows/login')
})
