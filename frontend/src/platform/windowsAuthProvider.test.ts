// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { createWindowsAuthProvider } from './windowsAuthProvider.js'
import { chooseWindowsProvider, closeWindowsLogin, retryWindowsLogin, windowsLogin } from './windowsLogin.js'

const session = { token: 'short', claims: { sub: 'player', displayName: 'Example' } }

function setup() {
  const bridge = {
    session: vi.fn(async (): Promise<typeof session | null> => session),
    login: vi.fn(async (): Promise<{ session: typeof session } | { cancelled: true } | { error: string }> => ({ session })),
    cancel: vi.fn(async () => {}),
    logout: vi.fn(async (): Promise<boolean> => true),
  }
  const provider = createWindowsAuthProvider(bridge)
  const changed = vi.fn()
  const release = provider.onAuthChanged(changed)
  return { bridge, provider, changed, release }
}

describe('Windows AuthProvider', () => {
  it('projects a verified login once and clears it when the host invalidates the session', async () => {
    const { bridge, provider, changed } = setup()
    bridge.session.mockResolvedValueOnce(null)
    await provider.init()
    expect(provider.authenticated).toBe(false)
    const login = provider.login()
    expect(windowsLogin.value?.phase).toBe('choose')
    await chooseWindowsProvider('idp-qq')
    expect(windowsLogin.value).toEqual({ phase: 'success', detail: 'Example' })
    closeWindowsLogin()
    expect(await login).toBe(true)
    expect(provider.tokenParsed?.sub).toBe('player')
    expect(await provider.ensureToken()).toBe(true)
    expect(changed).toHaveBeenCalledTimes(1)
    bridge.session.mockResolvedValueOnce(null)
    expect(await provider.ensureToken()).toBe(false)
    expect(provider.token()).toBe('')
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('withholds the token during an outage and retries through the authenticated guard', async () => {
    const { bridge, provider } = setup()
    await provider.init()
    const ensure = () => provider.authenticated && provider.ensureToken()
    bridge.session.mockRejectedValueOnce(new Error('offline'))
    expect(await ensure()).toBe(false)
    expect(provider.token()).toBe('')
    expect(provider.tokenParsed?.sub).toBe('player')
    bridge.session.mockResolvedValueOnce({ ...session, token: 'renewed' })
    expect(await ensure()).toBe(true)
    expect(provider.token()).toBe('renewed')
    bridge.session.mockResolvedValueOnce(null)
    expect(await ensure()).toBe(false)
    expect(provider.authenticated).toBe(false)
    expect(provider.tokenParsed).toBeNull()
  })

  it('restores via the host, clears before remote logout and ignores a late refresh', async () => {
    const { provider } = setup()
    await provider.init()
    expect(provider.token()).toBe('short')
    const refreshing = provider.ensureToken()
    const logout = provider.logout()
    expect(provider.authenticated).toBe(false)
    expect(await refreshing).toBe(false)
    await logout
    expect(provider.tokenParsed).toBeNull()
  })

  it('stops browser logout, stays signed out and can start another login immediately', async () => {
    const { bridge, provider } = setup()
    await provider.init()
    bridge.logout.mockImplementationOnce(() => new Promise(resolve => {
      bridge.cancel.mockImplementationOnce(async () => resolve(false))
    }))
    const logout = provider.logout()
    expect(windowsLogin.value?.phase).toBe('signingOut')
    expect(provider.token()).toBe('')
    closeWindowsLogin()
    await logout
    expect(windowsLogin.value?.phase).toBe('logoutIncomplete')
    expect(provider.authenticated).toBe(false)
    closeWindowsLogin()
    const login = provider.login()
    await chooseWindowsProvider('wargaming-asia')
    closeWindowsLogin()
    expect(await login).toBe(true)
  })

  it('does not publish cancelled or abandoned sign-ins', async () => {
    const { bridge, provider, changed, release } = setup()
    bridge.login.mockResolvedValueOnce({ cancelled: true })
    const pending = provider.login()
    const first = chooseWindowsProvider('idp-qq')
    closeWindowsLogin()
    expect(bridge.cancel).toHaveBeenCalledOnce()
    await first
    expect(windowsLogin.value?.phase).toBe('cancelled')
    retryWindowsLogin()
    bridge.login.mockResolvedValueOnce({ error: 'timeout' })
    await chooseWindowsProvider('wargaming-asia')
    expect(windowsLogin.value).toEqual({ phase: 'failed', detail: 'timeout' })
    retryWindowsLogin()
    const late = chooseWindowsProvider('idp-qq')
    release()
    await late
    expect(await pending).toBe(false)
    expect(changed).not.toHaveBeenCalled()
  })
})

it('can start a new login after unreadable storage without retrying the broken restore', async () => {
  const { provider, bridge } = setup()
  bridge.session.mockRejectedValueOnce(new Error('unreadable'))
  await expect(provider.init()).rejects.toThrow('unreadable')
  await provider.init({ mode: 'login-recovery' })
  expect(bridge.session).toHaveBeenCalledOnce()
  expect(bridge.login).not.toHaveBeenCalled()
  const login = provider.login()
  expect(windowsLogin.value?.phase).toBe('choose')
  await chooseWindowsProvider('idp-qq')
  closeWindowsLogin()
  expect(await login).toBe(true)
  expect(provider.token()).toBe(session.token)
})
