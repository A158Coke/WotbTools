import { shallowRef } from 'vue'

const failures = new Set(['storage', 'keysUnavailable', 'network', 'expired', 'rejected', 'identity', 'profileNetwork', 'profileMismatch', 'timeout'])

type Phase = 'choose' | 'waiting' | 'cancelled' | 'failed' | 'success' | 'signingOut' | 'logoutIncomplete'
type Result = { account: string } | { error: string } | { cancelled: true }
type Actions = { authorize: (provider: string) => Promise<Result>; cancel: () => Promise<void> }

export const windowsLogin = shallowRef<{ phase: Phase; detail?: string } | null>(null)
let pending: (Actions & { finish: (ok: boolean) => void }) | null = null
let logoutOwner: { cancel: () => Promise<void> } | null = null

export async function requestWindowsLogout(bridge: { logout: () => Promise<boolean>; cancel: () => Promise<void> }) {
  closeWindowsLogin(true)
  const owner = { cancel: () => bridge.cancel() }
  logoutOwner = owner
  windowsLogin.value = { phase: 'signingOut' }
  const complete = await bridge.logout().catch(() => false)
  if (logoutOwner !== owner) return
  logoutOwner = null
  windowsLogin.value = complete ? null : { phase: 'logoutIncomplete' }
}

export function requestWindowsLogin(actions: Actions): Promise<boolean> {
  if (pending || logoutOwner) return Promise.resolve(false)
  return new Promise(finish => {
    pending = { ...actions, finish }
    windowsLogin.value = { phase: 'choose' }
  })
}

export async function chooseWindowsProvider(provider: string) {
  const owner = pending
  if (!owner || windowsLogin.value?.phase !== 'choose') return
  windowsLogin.value = { phase: 'waiting' }
  try {
    const result = await owner.authorize(provider)
    if (pending !== owner) return
    if ('account' in result) windowsLogin.value = { phase: 'success', detail: result.account }
    else if ('error' in result) windowsLogin.value = { phase: 'failed', detail: failures.has(result.error) ? result.error : undefined }
    else windowsLogin.value = { phase: 'cancelled' }
  } catch {
    if (pending === owner) windowsLogin.value = { phase: 'failed' }
  }
}

export function retryWindowsLogin() {
  if (pending && ['failed', 'cancelled'].includes(windowsLogin.value?.phase ?? '')) {
    windowsLogin.value = { phase: 'choose' }
  }
}

export function closeWindowsLogin(dispose = false) {
  if (logoutOwner) {
    void logoutOwner.cancel().catch(() => {})
    if (!dispose) return
    logoutOwner = null
  }
  const owner = pending
  if (!owner) {
    windowsLogin.value = null
    return
  }
  if (windowsLogin.value?.phase === 'waiting') {
    // The host settles the original request, including a verified result racing cancellation.
    // If the cancel IPC fails, keep waiting for the original login or its timeout.
    void owner.cancel().catch(() => {})
    if (!dispose) return
  }
  pending = null
  const ok = !dispose && windowsLogin.value?.phase === 'success'
  windowsLogin.value = null
  owner.finish(ok)
}
