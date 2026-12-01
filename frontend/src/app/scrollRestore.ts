/** 一次可取消的恢复。目标可在懒加载、请求提交或布局完成后才出现。 */
export interface RestoreScrollDeps {
  requestFrame?: (callback: () => void) => number
  cancelFrame?: (handle: number) => void
  now?: () => number
  maxMs?: number
  maxFrames?: number
}

type Position = { top: number; left?: number }
export type RestoreTarget = Position & { root: HTMLElement; complete?: boolean }

export function restoreScroll(resolve: () => RestoreTarget | null, deps: RestoreScrollDeps = {}, finished?: (applied: boolean) => void) {
  const now = deps.now ?? (() => performance.now())
  const frame = deps.requestFrame ?? (cb => globalThis.requestAnimationFrame?.(cb))
  const clear = deps.cancelFrame ?? (id => globalThis.cancelAnimationFrame?.(id))
  const start = now()
  let lastTime = start, stagnantFrames = 0, handle = 0, stopped = false
  let lastRoot: HTMLElement | null = null
  let appliedTop = 0, appliedLeft = 0
  function onScroll(event: Event) {
    if (!lastRoot || (event.target !== lastRoot && !(event.target === document && lastRoot === document.scrollingElement))) return
    if (Math.abs(lastRoot.scrollTop - appliedTop) > 1 || Math.abs(lastRoot.scrollLeft - appliedLeft) > 1) stop()
  }
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown', 'click']
  const stop = (applied = false) => {
    if (stopped) return
    stopped = true
    if (handle) clear(handle)
    handle = 0
    document.removeEventListener('scroll', onScroll, true)
    for (const name of events) document.removeEventListener(name, onIntent, true)
    finished?.(applied)
  }
  function onIntent(event: Event) {
    if (event.type === 'keydown') {
      if (![' ', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes((event as KeyboardEvent).key)) return
      if ((event.target as Element)?.closest?.('input, textarea, select, [contenteditable=true]')) return
    }
    stop()
  }
  function step() {
    if (stopped) return
    handle = 0
    const time = now()
    if (time - start > (deps.maxMs ?? 5000)) return stop()
    stagnantFrames = lastTime === time ? stagnantFrames + 1 : 0
    lastTime = time
    const target = resolve()
    if (target) {
      const { root, complete, top, left = 0 } = target
      if (!root.isConnected) return stop()
      root.scrollTo(left || root.scrollLeft ? { top, left } : { top })
      lastRoot = root
      appliedTop = root.scrollTop
      appliedLeft = root.scrollLeft
      if (complete || (Math.abs(root.scrollTop - top) <= 1 && Math.abs(root.scrollLeft - left) <= 1)) return stop(true)
    }
    if (stagnantFrames >= (deps.maxFrames ?? 600)) return stop()
    handle = frame(step)
    if (!handle) stop()
  }
  document.addEventListener('scroll', onScroll, true)
  for (const name of events) document.addEventListener(name, onIntent, { capture: true, passive: true })
  step()
  return { cancel: stop, get pending() { return !stopped } }
}
