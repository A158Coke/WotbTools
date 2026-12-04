/**
 * Coalesces resize notifications into one effective apply per animation frame.
 *
 * Toolbar collapse/expand animates the stage height, so ResizeObserver fires on
 * every frame. The scene only needs the latest size; applying projection and
 * `renderer.setSize` for each notification is wasted work. Sizes are rounded and
 * deduped so an observer callback for an unchanged container is a no-op.
 */
export interface ResizeScheduler {
  schedule: () => void
  dispose: () => void
}

export interface ResizeSchedulerOptions {
  measure: () => { width: number; height: number }
  apply: (width: number, height: number) => void
  initial?: { width: number; height: number } | null
  raf?: (callback: FrameRequestCallback) => number
  cancel?: (handle: number) => void
}

function normalize(width: number, height: number) {
  return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) }
}

export interface TrailingRefresh {
  schedule: () => void
  cancel: () => void
}

export interface TrailingRefreshOptions {
  run: () => void
  delayMs?: number
  setTimer?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void
}

/**
 * Debounces work until the last call has been quiet for `delayMs`. A new
 * schedule replaces the pending one, so a resize animation refreshes once when
 * it settles instead of rebuilding the render target every frame.
 */
export function createTrailingRefresh({
  run,
  delayMs = 120,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}: TrailingRefreshOptions): TrailingRefresh {
  let timer: ReturnType<typeof setTimeout> | null = null

  function cancel() {
    if (timer !== null) clearTimer(timer)
    timer = null
  }

  function schedule() {
    cancel()
    timer = setTimer(() => {
      timer = null
      run()
    }, delayMs)
  }

  return { schedule, cancel }
}

export function createResizeScheduler({
  measure,
  apply,
  initial = null,
  raf = (callback) => requestAnimationFrame(callback),
  cancel = (handle) => cancelAnimationFrame(handle),
}: ResizeSchedulerOptions): ResizeScheduler {
  let frame = 0
  let disposed = false
  let last = initial ? normalize(initial.width, initial.height) : null

  function schedule() {
    if (disposed || frame) return
    frame = raf(() => {
      frame = 0
      if (disposed) return
      const measured = measure()
      const next = normalize(measured.width, measured.height)
      if (last && next.width === last.width && next.height === last.height) return
      last = next
      apply(next.width, next.height)
    })
  }

  function dispose() {
    if (disposed) return
    disposed = true
    if (frame) cancel(frame)
    frame = 0
  }

  return { schedule, dispose }
}
