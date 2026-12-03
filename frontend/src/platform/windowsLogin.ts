import { shallowRef } from 'vue'

type Phase = 'choose' | 'waiting' | 'cancelled' | 'failed' | 'success'
type Result = { account: string } | { error: string } | { cancelled: true }
type Actions = { authorize: (provider: string) => Promise<Result>; cancel: () => Promise<void> }

export const windowsLogin = shallowRef<{ phase: Phase; detail?: string } | null>(null)
let pending: (Actions & { finish: (ok: boolean) => void }) | null = null

export function requestWindowsLogin(actions: Actions): Promise<boolean> {
  if (pending) return Promise.resolve(false)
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
    else if ('error' in result) windowsLogin.value = { phase: 'failed', detail: result.error }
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
  const owner = pending
  if (!owner) return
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
