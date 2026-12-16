import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createResizeScheduler, createTrailingRefresh } from './resizeScheduler.ts'

const here = dirname(fileURLToPath(import.meta.url))
const read = (file: string) => readFileSync(resolve(here, file), 'utf8')

function stubFrames() {
  const frames = new Map<number, FrameRequestCallback>()
  let next = 1
  return {
    raf: (callback: FrameRequestCallback) => {
      const id = next++
      frames.set(id, callback)
      return id
    },
    cancel: (id: number) => { frames.delete(id) },
    flush() {
      const pending = [...frames.values()]
      frames.clear()
      for (const callback of pending) callback(0)
    },
    pending: () => frames.size,
  }
}

describe('createResizeScheduler', () => {
  it('coalesces many notifications into one apply with the latest measured size', () => {
    const frames = stubFrames()
    const apply = vi.fn()
    let size = { width: 800, height: 600 }
    const scheduler = createResizeScheduler({
      measure: () => size,
      apply,
      initial: { width: 800, height: 600 },
      raf: frames.raf,
      cancel: frames.cancel,
    })

    scheduler.schedule()
    scheduler.schedule()
    size = { width: 800, height: 500 }
    scheduler.schedule()
    expect(frames.pending()).toBe(1)
    expect(apply).not.toHaveBeenCalled()

    frames.flush()
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledWith(800, 500)
  })

  it('skips unchanged rounded sizes and applies the next real change', () => {
    const frames = stubFrames()
    const apply = vi.fn()
    let size = { width: 800.4, height: 600.2 }
    const scheduler = createResizeScheduler({
      measure: () => size,
      apply,
      initial: { width: 800, height: 600 },
      raf: frames.raf,
      cancel: frames.cancel,
    })

    scheduler.schedule()
    frames.flush()
    expect(apply).not.toHaveBeenCalled()

    size = { width: 801, height: 600 }
    scheduler.schedule()
    frames.flush()
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledWith(801, 600)
  })

  it('renderer observers feed the scheduler and disposeCore cleans it', () => {
    const renderer = read('renderer.ts')
    expect(renderer).toContain('createResizeScheduler')
    expect(renderer).toMatch(/new ResizeObserver\(\(\) => scheduler\.schedule\(\)\)/)
    expect(renderer).toContain("addEventListener('resize', scheduler.schedule)")
    const runtime = read('sessionRuntime.ts')
    expect(runtime).toContain('S.resizeScheduler?.dispose()')
    expect(runtime).toContain("removeEventListener('resize', S.resizeScheduler.schedule)")
  })

  it('dispose cancels the pending frame and ignores later schedules', () => {
    const frames = stubFrames()
    const apply = vi.fn()
    const scheduler = createResizeScheduler({
      measure: () => ({ width: 900, height: 700 }),
      apply,
      initial: { width: 800, height: 600 },
      raf: frames.raf,
      cancel: frames.cancel,
    })

    scheduler.schedule()
    scheduler.dispose()
    expect(frames.pending()).toBe(0)
    scheduler.schedule()
    frames.flush()
    expect(apply).not.toHaveBeenCalled()
  })
})

describe('createTrailingRefresh', () => {
  it('refreshes once after the last resize settles', () => {
    vi.useFakeTimers()
    try {
      const run = vi.fn()
      const refresh = createTrailingRefresh({ run, delayMs: 120 })
      refresh.schedule()
      vi.advanceTimersByTime(80)
      refresh.schedule()
      vi.advanceTimersByTime(80)
      expect(run).not.toHaveBeenCalled()
      vi.advanceTimersByTime(40)
      expect(run).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancel drops the pending refresh', () => {
    vi.useFakeTimers()
    try {
      const run = vi.fn()
      const refresh = createTrailingRefresh({ run, delayMs: 120 })
      refresh.schedule()
      refresh.cancel()
      vi.advanceTimersByTime(500)
      expect(run).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
