const { createHash } = require('node:crypto')
const { clientId, callback, providers } = require('./desktop-config.cjs')
const { browserReturn, random } = require('./desktop-callback.cjs')

class LoginFailure extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

async function step(code, action) {
  try { return await action() } catch { throw new LoginFailure(code) }
}

function desktopAuth({ site, issuer, store, open, timeout = 180000, request = fetch }) {
  const oidc = issuer + '/protocol/openid-connect/'
  let current = null
  let pending = null
  let refreshing = null
  let generation = 0
  let keys

  async function post(path, fields, signal) {
    return request(oidc + path, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, ...fields }).toString(),
    })
  }

  async function verify(tokens, expected) {
    const { createRemoteJWKSet, jwtVerify, customFetch } = await import('jose')
    keys ??= createRemoteJWKSet(new URL(oidc + 'certs'), {
      timeoutDuration: 8000,
      [customFetch]: (url, options) => step('keysUnavailable', async () => {
        const response = await request(url, options)
        if (!response.ok) throw new Error('Key service unavailable')
        return Response.json(await response.json())
      }),
    })
    const options = { algorithms: ['RS256'], issuer, requiredClaims: ['exp', 'iat', 'sub', 'sid'] }
    const { payload: claims } = await jwtVerify(tokens.access_token, keys, { ...options, audience: 'wotbtools-api' })
    if (claims.typ !== 'Bearer' || claims.azp !== clientId || !claims.sub || !claims.sid ||
        (claims.windows_provider ?? 'local') !== expected.provider || !providers.has(expected.provider) ||
        typeof tokens.refresh_token !== 'string' || !tokens.refresh_token) throw new Error('Invalid desktop grant')
    if (expected.nonce) {
      const { payload: id } = await jwtVerify(tokens.id_token, keys, { ...options, audience: clientId })
      if (id.nonce !== expected.nonce || id.sub !== claims.sub || id.sid !== claims.sid ||
          (id.azp && id.azp !== clientId)) throw new Error('Invalid identity')
    } else if (claims.sub !== expected.sub || claims.sid !== expected.sid) throw new Error('Session changed')
    return { claims, token: tokens.access_token }
  }

  async function exchange(fields, expected, epoch, signal) {
    const response = await step('network', () => post('token', fields, signal))
    const tokens = await response.json()
    const active = () => {
      signal.throwIfAborted()
      if (epoch !== generation) throw new Error('Superseded')
    }
    active()
    if (!response.ok) {
      if (tokens.error === 'invalid_grant') {
        current = null
        store.clear()
        if (expected.nonce) throw new LoginFailure('expired')
        return null
      }
      throw new LoginFailure('rejected')
    }
    let result
    try {
      result = await verify(tokens, expected)
    } catch (error) {
      active()
      if (error instanceof LoginFailure) throw error
      current = null
      store.clear()
      if (!expected.nonce) return null
      throw new LoginFailure('identity')
    }
    active()
    const { sub, sid } = result.claims
    const saved = { issuer, site, sub, sid, provider: expected.provider, refresh: tokens.refresh_token }
    // Preserve a verified rotation across a temporary profile outage. A fresh login
    // becomes durable only after the API has confirmed the same account.
    if (!expected.nonce) store.write(saved)
    const profile = await step('profileNetwork', () => request(site + '/api/users/profile', {
      method: 'PUT', redirect: 'error', headers: { Authorization: 'Bearer ' + result.token },
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    }))
    const account = profile.ok ? await profile.json() : null
    active()
    if (!profile.ok || account?.keycloakUserId !== sub) {
      current = null
      if (profile.ok || [401, 403].includes(profile.status)) {
        store.clear()
        if (!expected.nonce) return null
      }
      throw new LoginFailure('profileMismatch')
    }
    if (expected.nonce) {
      try { store.write(saved) } catch { throw new LoginFailure('storage') }
    }
    current = result
    return result
  }

  function cancel() {
    pending?.abort()
    pending = null
  }

  async function transaction(run) {
    if (pending) throw new Error('Browser already in use')
    const controller = new AbortController()
    pending = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)])
    try {
      return await run(signal)
    } catch (error) {
      if (controller.signal.aborted) return null
      if (signal.aborted) throw new LoginFailure('timeout')
      throw error
    } finally {
      if (pending === controller) pending = null
    }
  }

  function savedSession() {
    const saved = store.read()
    if (saved && (saved.issuer !== issuer || saved.site !== site || !providers.has(saved.provider))) {
      throw new Error('Different desktop environment')
    }
    return saved
  }

  return {
    cancel,
    login(provider) {
      if (!providers.has(provider)) throw new Error('Unknown provider')
      return transaction(async signal => {
        try { store.requireAvailable() } catch { throw new LoginFailure('storage') }
        const epoch = ++generation
        current = null
        refreshing = null
        store.clear()
        const verifier = random()
        const nonce = random()
        const code = await browserReturn({ issuer, open, signal, endpoint: oidc + 'auth', fields: {
          client_id: clientId, response_type: 'code', response_mode: 'query', scope: 'openid',
          prompt: 'login', ...(provider === 'local' ? {} : { kc_idp_hint: provider }), nonce, code_challenge_method: 'S256',
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        } })
        if (!code) return null
        return exchange({ grant_type: 'authorization_code', code, code_verifier: verifier,
          redirect_uri: callback + 'login' }, { provider, nonce }, epoch, signal)
      })
    },
    session(seconds = 30) {
      if (!Number.isFinite(seconds) || seconds < 0 || seconds > 3600) throw new Error('Invalid validity')
      if (refreshing) return refreshing
      if (current && current.claims.exp > Date.now() / 1000 + seconds) return current
      const saved = savedSession()
      if (!saved) return null
      current = null
      const epoch = generation
      refreshing = exchange({ grant_type: 'refresh_token', refresh_token: saved.refresh },
        saved, epoch, AbortSignal.timeout(25000)).finally(() => {
        if (epoch === generation) refreshing = null
      })
      return refreshing
    },
    async logout() {
      cancel()
      generation++
      current = null
      refreshing = null
      let saved
      try { saved = savedSession() } finally { store.clear() }
      if (!saved) return true
      return transaction(async signal => {
        const revoked = await post('revoke', { token: saved.refresh, token_type_hint: 'refresh_token' }, signal)
        if (!revoked.ok) throw new Error('Revocation not confirmed')
        return browserReturn({ issuer, open, signal, logout: true, endpoint: oidc + 'logout',
          fields: { client_id: clientId } })
      })
    },
  }
}

module.exports = { desktopAuth, LoginFailure }
