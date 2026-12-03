import type { AuthClaims, AuthProvider } from '../types/auth.js'

type Session = { token: string; claims: AuthClaims } | null
interface WindowsAuth {
  login(): Promise<Session>
  logout(): Promise<void>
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
    async init() {
      const expected = ++epoch
      apply(await bridge.session(30), expected)
    },
    async login(destination) {
      const expected = ++epoch
      const result = await bridge.login()
      if (!result || !apply(result, expected)) return false
      if (destination && destination !== location.href && new URL(destination).origin === location.origin) {
        location.assign(destination)
      }
      return true
    },
    async logout() {
      apply(null, ++epoch)
      await bridge.logout()
    },
    async ensureToken(seconds = 30) {
      const expected = epoch
      try {
        return apply(await bridge.session(seconds), expected)
      } catch {
        return apply(null, expected)
      }
    },
    onAuthChanged(callback) {
      notify = callback
      return () => { epoch++; notify = () => {} }
    },
  }
}
