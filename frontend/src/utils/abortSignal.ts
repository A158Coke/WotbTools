export interface DisposableAbortSignal {
  readonly signal: AbortSignal
  readonly dispose: () => void
}

const NOOP = () => {}

/**
 * Combines multiple AbortSignals into a disposable handle, delegating to native
 * `AbortSignal.any` when available and falling back to an AbortController bridge
 * for iOS Safari < 17.4. Callers must invoke `dispose()` once the scoped work
 * finishes so long-lived parent signals do not retain fallback listeners.
 */
export function combineAbortSignals(signals: readonly AbortSignal[]): DisposableAbortSignal {
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any([...signals]), dispose: NOOP }
  }
  const controller = new AbortController()
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      return { signal: controller.signal, dispose: NOOP }
    }
  }
  if (signals.length === 0) return { signal: controller.signal, dispose: NOOP }

  const cleanups: Array<() => void> = []
  const dispose = () => {
    for (const remove of cleanups) remove()
    cleanups.length = 0
  }
  for (const signal of signals) {
    const onAbort = () => {
      dispose()
      controller.abort(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    cleanups.push(() => signal.removeEventListener('abort', onAbort))
  }
  return { signal: controller.signal, dispose }
}
