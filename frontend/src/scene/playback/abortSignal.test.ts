import { afterEach, describe, expect, it, vi } from 'vitest'
import { anyAbortSignal, createTimeoutSignal } from './abortSignal.js'

describe('playback abortSignal compatibility helper', () => {
  const originalAny = AbortSignal.any

  afterEach(() => {
    Object.defineProperty(AbortSignal, 'any', {
      value: originalAny,
      configurable: true,
      writable: true,
    })
    vi.useRealTimers()
  })

  function disableNativeAny() {
    Object.defineProperty(AbortSignal, 'any', {
      value: undefined,
      configurable: true,
      writable: true,
    })
  }

  it('aborts with the triggering signal reason and cleans up remaining listeners without AbortSignal.any', () => {
    disableNativeAny()
    const a = new AbortController()
    const b = new AbortController()
    const removeSpyA = vi.spyOn(a.signal, 'removeEventListener')
    const removeSpyB = vi.spyOn(b.signal, 'removeEventListener')

    const combined = anyAbortSignal([a.signal, b.signal])
    expect(combined.signal.aborted).toBe(false)

    const reason = new DOMException('Timed out', 'TimeoutError')
    b.abort(reason)
    expect(combined.signal.aborted).toBe(true)
    expect(combined.signal.reason).toBe(reason)
    expect(removeSpyA).toHaveBeenCalledTimes(1)
    expect(removeSpyB).toHaveBeenCalledTimes(1)

    a.abort('late-reason')
    expect(combined.signal.reason).toBe(reason)
    combined.dispose()
    expect(removeSpyA).toHaveBeenCalledTimes(1)
  })

  it('removes all parent listeners when disposed after normal completion without any parent aborting', () => {
    disableNativeAny()
    const a = new AbortController()
    const b = new AbortController()
    const addSpyA = vi.spyOn(a.signal, 'addEventListener')
    const addSpyB = vi.spyOn(b.signal, 'addEventListener')
    const removeSpyA = vi.spyOn(a.signal, 'removeEventListener')
    const removeSpyB = vi.spyOn(b.signal, 'removeEventListener')

    const combined = anyAbortSignal([a.signal, b.signal])
    expect(addSpyA).toHaveBeenCalledTimes(1)
    expect(addSpyB).toHaveBeenCalledTimes(1)

    combined.dispose()
    expect(removeSpyA).toHaveBeenCalledTimes(1)
    expect(removeSpyB).toHaveBeenCalledTimes(1)
    expect(combined.signal.aborted).toBe(false)

    // Subsequent parent aborts must not affect the already-disposed signal.
    a.abort('later')
    b.abort('later-too')
    expect(combined.signal.aborted).toBe(false)
    combined.dispose()
    expect(removeSpyA).toHaveBeenCalledTimes(1)
    expect(removeSpyB).toHaveBeenCalledTimes(1)
  })

  it('handles empty, single, nullish, and already-aborted inputs without registering listeners', () => {
    disableNativeAny()
    const empty = anyAbortSignal([null, undefined])
    expect(empty.signal.aborted).toBe(false)
    empty.dispose()

    const single = new AbortController()
    const singleAdd = vi.spyOn(single.signal, 'addEventListener')
    const passThrough = anyAbortSignal([null, single.signal, undefined])
    expect(passThrough.signal).toBe(single.signal)
    expect(singleAdd).not.toHaveBeenCalled()
    passThrough.dispose()

    const aborted = new AbortController()
    aborted.abort('already-cancelled')
    const active = new AbortController()
    const activeAdd = vi.spyOn(active.signal, 'addEventListener')
    const immediate = anyAbortSignal([aborted.signal, active.signal])
    expect(immediate.signal.aborted).toBe(true)
    expect(immediate.signal.reason).toBe('already-cancelled')
    expect(activeAdd).not.toHaveBeenCalled()
    immediate.dispose()
  })

  it('creates a disposable timeout signal', () => {
    vi.useFakeTimers()
    const cancelled = createTimeoutSignal(500, 'too-slow')
    cancelled.dispose()
    vi.advanceTimersByTime(1000)
    expect(cancelled.signal.aborted).toBe(false)

    const fired = createTimeoutSignal(250, 'deadline')
    vi.advanceTimersByTime(250)
    expect(fired.signal.aborted).toBe(true)
    expect(fired.signal.reason).toBe('deadline')
  })
})
