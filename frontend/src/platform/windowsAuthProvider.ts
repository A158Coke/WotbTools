import { requestWindowsLogin, requestWindowsLogout, closeWindowsLogin } from './windowsLogin.js'
import type { AuthClaims, AuthProvider } from '../types/auth.js'

type Session = { token: string; claims: AuthClaims } | null
interface WindowsAuth {
  login(provider: string): Promise<{ session: NonNullable<Session> } | { cancelled: true } | { error: string }>
  cancel(): Promise<void>
  logout(): Promise<boolean>
  session(minValidity: number): Promise<Session>
}

declare global {
  interface Window { readonly wotbWindowsAuth?: WindowsAuth }
}

export function createWindowsAuthProvider(bridge: WindowsAuth): AuthProvider {
  let current: Session = null
  let epoch = 0
  let notify = () => {}

  function apply(next: Session, expected: number) {
    if (expected !== epoch) return false
    const changed = current?.token !== next?.token
    current = next
    if (changed) notify()
    return !!current
  }

  return {
    name: 'windows',
    get authenticated() { return !!current },
    get tokenParsed() { return current?.claims ?? null },
    token: () => current?.token ?? '',
    async init(options) {
      const expected = ++epoch
      // Explicit recovery must reach the chooser even if the saved session cannot be read.
      // Only the host clears storage when a new login actually starts.
      if (options?.mode === 'login-recovery') {
        apply(null, expected)
        return
      }
      apply(await bridge.session(30), expected)
    },
    async login(destination) {
      const expected = ++epoch
      const ok = await requestWindowsLogin({
        cancel: () => bridge.cancel(),
        async authorize(provider) {
          const reply = await bridge.login(provider)
          if (!('session' in reply)) return reply
          if (!apply(reply.session, expected)) return { cancelled: true }
          const claims = reply.session.claims
          return { account: claims.displayName || claims.preferred_username || '' }
        },
      })
      if (!ok || expected !== epoch || !current) return false
      if (destination && destination !== location.href && new URL(destination).origin === location.origin) {
        location.assign(destination)
      }
      return true
    },
    async logout() {
      apply(null, ++epoch)
      await requestWindowsLogout(bridge)
    },
    async ensureToken(seconds = 30) {
      const expected = epoch
      try {
        return apply(await bridge.session(seconds), expected)
      } catch {
        // A rejected refresh can be retried. Only a terminal null ends the identity.
        if (expected === epoch && current) current = { claims: current.claims, token: '' }
        return false
      }
    },
    onAuthChanged(callback) {
      notify = callback
      return () => { epoch++; closeWindowsLogin(true); notify = () => {} }
    },
  }
}
