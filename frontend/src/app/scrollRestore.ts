/**
 * 恢复滚动容器的位置。
 *
 * 桌面固定外壳下 `.app-main` 是唯一的滚动容器，但目标页面可能还在加载（例如 Profile
 * 先渲染加载态，数据到了才长高）。这时滚动区还不够高，scrollTo 会被浏览器夹到当前
 * 上限，内容长出来以后也不会自己回到记录的位置。这里在**毫秒预算**内重试，直到能到达
 * 目标位置；到达目标、用户自己滚动或发生新导航时立即停止。
 *
 * 预算按时间而不是帧数计：120 Hz 屏幕上 120 帧只有 1 秒，40 Hz 上却有 3 秒，
 * 同一段 1.2 秒的加载会因此时灵时不灵。帧数只作为兜底上限，避免 now() 不前进时死循环。
 */
const DEFAULT_MAX_MS = 5000
const DEFAULT_MAX_FRAMES = 600

export interface RestoreScrollDeps {
  requestFrame?: (callback: () => void) => number
  cancelFrame?: (handle: number) => void
  now?: () => number
  maxMs?: number
  maxFrames?: number
}

export interface RestoreScrollHandle {
  cancel: () => void
}

function defaultRequestFrame(callback: () => void): number {
  if (typeof requestAnimationFrame !== 'function') return 0
  return requestAnimationFrame(callback)
}

function defaultCancelFrame(handle: number): void {
  if (handle && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle)
}

export function restoreScroll(
  root: HTMLElement,
  top: number,
  deps: RestoreScrollDeps = {},
): RestoreScrollHandle {
  const requestFrame = deps.requestFrame ?? defaultRequestFrame
  const cancelFrame = deps.cancelFrame ?? defaultCancelFrame
  const maxFrames = deps.maxFrames ?? DEFAULT_MAX_FRAMES
  const maxMs = deps.maxMs ?? DEFAULT_MAX_MS
  const now = deps.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))
  const startedAt = now()
  const target = Number.isFinite(top) ? Math.max(0, top) : 0
  let frame = 0
  let stopped = false
  let remaining = maxFrames
  let lastMax = -1
  const stop = (): void => {
    if (stopped) return
    stopped = true
    if (frame) cancelFrame(frame)
    frame = 0
    root.removeEventListener('wheel', stop)
    root.removeEventListener('touchstart', stop)
    root.removeEventListener('keydown', stop)
  }
  const apply = (): void => { root.scrollTo({ top: target }) }
  apply()
  if (target <= 0 || maxFrames <= 0 || maxMs <= 0) return { cancel: stop }
  root.addEventListener('wheel', stop, { passive: true })
  root.addEventListener('touchstart', stop, { passive: true })
  root.addEventListener('keydown', stop)
  const step = (): void => {
    frame = 0
    if (stopped) return
    if (!root.isConnected || root.scrollTop >= target - 1) return stop()
    const max = root.scrollHeight - root.clientHeight
    if (max !== lastMax) {
      lastMax = max
      apply()
      if (root.scrollTop >= target - 1) return stop()
    }
    if (now() - startedAt >= maxMs) return stop()
    if (--remaining <= 0) return stop()
    frame = requestFrame(step)
    if (!frame) stop()
  }
  frame = requestFrame(step)
  if (!frame) stop()
  return { cancel: stop }
}
