/**
 * Combines multiple AbortSignals into one, delegating to native `AbortSignal.any`
 * when available and falling back to an AbortController bridge for iOS Safari < 17.4.
 */
export function anyAbortSignal(signals: readonly AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([...signals])
  }
  const controller = new AbortController()
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      return controller.signal
    }
  }
  if (signals.length === 0) return controller.signal

  const cleanups: Array<() => void> = []
  const cleanup = () => {
    for (const remove of cleanups) remove()
    cleanups.length = 0
  }
  for (const signal of signals) {
    const onAbort = () => {
      cleanup()
      controller.abort(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    cleanups.push(() => signal.removeEventListener('abort', onAbort))
  }
  return controller.signal
}
