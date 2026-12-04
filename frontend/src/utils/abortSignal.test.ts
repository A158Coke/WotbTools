import { afterEach, describe, expect, it, vi } from 'vitest'
import { anyAbortSignal } from './abortSignal.js'

describe('anyAbortSignal', () => {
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
    const combined = anyAbortSignal([a.signal, b.signal])
    expect(spy).toHaveBeenCalledTimes(1)
    expect(combined.aborted).toBe(false)
    b.abort('native-stop')
    expect(combined.aborted).toBe(true)
    expect(combined.reason).toBe('native-stop')
  })

  it('aborts with the triggering signal reason and removes remaining listeners when AbortSignal.any is missing', () => {
    disableNativeAny()
    const a = new AbortController()
    const b = new AbortController()
    const removeSpyA = vi.spyOn(a.signal, 'removeEventListener')
    const removeSpyB = vi.spyOn(b.signal, 'removeEventListener')

    const combined = anyAbortSignal([a.signal, b.signal])
    expect(combined.aborted).toBe(false)

    const reason = new DOMException('Timed out', 'TimeoutError')
    b.abort(reason)
    expect(combined.aborted).toBe(true)
    expect(combined.reason).toBe(reason)
    expect(removeSpyA).toHaveBeenCalledTimes(1)
    expect(removeSpyB).toHaveBeenCalledTimes(1)

    // Aborting the other source later must not override the first reason.
    a.abort('late-reason')
    expect(combined.reason).toBe(reason)
  })

  it('returns an already-aborted signal immediately without registering listeners in fallback mode', () => {
    disableNativeAny()
    const aborted = new AbortController()
    aborted.abort('already-cancelled')
    const active = new AbortController()
    const addSpy = vi.spyOn(active.signal, 'addEventListener')

    const combined = anyAbortSignal([aborted.signal, active.signal])
    expect(combined.aborted).toBe(true)
    expect(combined.reason).toBe('already-cancelled')
    expect(addSpy).not.toHaveBeenCalled()
  })

  it('handles an empty signal list in fallback mode', () => {
    disableNativeAny()
    const combined = anyAbortSignal([])
    expect(combined.aborted).toBe(false)
  })
})
