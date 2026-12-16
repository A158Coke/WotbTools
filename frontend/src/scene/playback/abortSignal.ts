import { replayLab, scenarioLab } from '../../testing/bridge.js'

export interface ManagedAbortSignal {
  signal: AbortSignal
  dispose: () => void
}

/**
 * Safari <= 17.3 compatible equivalent of AbortSignal.any() with explicit listener cleanup
 * so long-lived parent signals never accumulate abort listeners across replay switches.
 */
export function anyAbortSignal(signals: readonly (AbortSignal | null | undefined)[]): ManagedAbortSignal {
  const active = signals.filter((s): s is AbortSignal => Boolean(s))
  if (active.length === 0) {
    const controller = new AbortController()
    return { signal: controller.signal, dispose: () => {} }
  }
  if (active.length === 1) {
    return { signal: active[0], dispose: () => {} }
  }
  for (const s of active) {
    if (s.aborted) {
      const controller = new AbortController()
      controller.abort(s.reason)
      return { signal: controller.signal, dispose: () => {} }
    }
  }
  const controller = new AbortController()
  replayLab?.bindSignals(active, controller.signal)
  if (import.meta.env.MODE === 'windows-testing') scenarioLab?.bindSignals(active, controller.signal)
  const cleanups: Array<() => void> = []
  const dispose = (): void => {
    for (const off of cleanups) off()
    cleanups.length = 0
  }
  for (const s of active) {
    const onAbort = (): void => {
      dispose()
      if (!controller.signal.aborted) controller.abort(s.reason)
    }
    s.addEventListener('abort', onAbort, { once: true })
    cleanups.push(() => s.removeEventListener('abort', onAbort))
  }
  return { signal: controller.signal, dispose }
}

export function createTimeoutSignal(ms: number, reason?: unknown): ManagedAbortSignal {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    if (!controller.signal.aborted) {
      controller.abort(reason ?? new DOMException('LOAD_TIMEOUT', 'TimeoutError'))
    }
  }, ms)
  return {
    signal: controller.signal,
    dispose: () => clearTimeout(timer),
  }
}
