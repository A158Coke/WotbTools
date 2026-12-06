import { afterEach, describe, expect, it, vi } from 'vitest'
import { combineAbortSignals } from './abortSignal.js'

describe('combineAbortSignals', () => {
  const originalAny = AbortSignal.any

  afterEach(() => {
    Object.defineProperty(AbortSignal, 'any', {
      value: originalAny,
      configurable: true,
      writable: true,
    })
    vi.restoreAllMocks()
  })

  function disableNativeAny() {
    Object.defineProperty(AbortSignal, 'any', {
      value: undefined,
      configurable: true,
      writable: true,
    })
  }

  it('delegates to native AbortSignal.any when supported', () => {
    const spy = vi.spyOn(AbortSignal, 'any')
    const a = new AbortController()
    const b = new AbortController()
    const combined = combineAbortSignals([a.signal, b.signal])
    expect(spy).toHaveBeenCalledTimes(1)
    expect(combined.signal.aborted).toBe(false)
    b.abort('native-stop')
    expect(combined.signal.aborted).toBe(true)
    expect(combined.signal.reason).toBe('native-stop')
    expect(() => combined.dispose()).not.toThrow()
  })

  it('removes listeners from all parent signals when disposed after normal completion without abort', () => {
    disableNativeAny()
    const parentA = new AbortController()
    const parentB = new AbortController()
    const removeSpyA = vi.spyOn(parentA.signal, 'removeEventListener')
    const removeSpyB = vi.spyOn(parentB.signal, 'removeEventListener')

    const combined = combineAbortSignals([parentA.signal, parentB.signal])
    expect(combined.signal.aborted).toBe(false)

    // Simulate operation finishing normally while neither parent signal aborted.
    combined.dispose()
    expect(removeSpyA).toHaveBeenCalledTimes(1)
    expect(removeSpyB).toHaveBeenCalledTimes(1)
    // Repeated dispose must be idempotent.
    combined.dispose()
    expect(removeSpyA).toHaveBeenCalledTimes(1)
    expect(removeSpyB).toHaveBeenCalledTimes(1)

    // Later parent aborts must not retain or trigger the disposed bridge.
    parentA.abort('later-a')
    parentB.abort('later-b')
    expect(combined.signal.aborted).toBe(false)
  })

  it('aborts with the triggering signal reason and removes remaining listeners when AbortSignal.any is missing', () => {
    disableNativeAny()
    const a = new AbortController()
    const b = new AbortController()
    const removeSpyA = vi.spyOn(a.signal, 'removeEventListener')
    const removeSpyB = vi.spyOn(b.signal, 'removeEventListener')

    const combined = combineAbortSignals([a.signal, b.signal])
    expect(combined.signal.aborted).toBe(false)

    const reason = new DOMException('Timed out', 'TimeoutError')
    b.abort(reason)
    expect(combined.signal.aborted).toBe(true)
    expect(combined.signal.reason).toBe(reason)
    expect(removeSpyA).toHaveBeenCalledTimes(1)
    expect(removeSpyB).toHaveBeenCalledTimes(1)

    // Aborting the other source later must not override the first reason.
    a.abort('late-reason')
    expect(combined.signal.reason).toBe(reason)
    // Disposing after abort is a safe no-op.
    combined.dispose()
    expect(removeSpyA).toHaveBeenCalledTimes(1)
  })

  it('returns an already-aborted signal immediately without registering listeners in fallback mode', () => {
    disableNativeAny()
    const aborted = new AbortController()
    aborted.abort('already-cancelled')
    const active = new AbortController()
    const addSpy = vi.spyOn(active.signal, 'addEventListener')

    const combined = combineAbortSignals([aborted.signal, active.signal])
    expect(combined.signal.aborted).toBe(true)
    expect(combined.signal.reason).toBe('already-cancelled')
    expect(addSpy).not.toHaveBeenCalled()
    combined.dispose()
  })

  it('handles an empty signal list in fallback mode', () => {
    disableNativeAny()
    const combined = combineAbortSignals([])
    expect(combined.signal.aborted).toBe(false)
    combined.dispose()
  })
})
