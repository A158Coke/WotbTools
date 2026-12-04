import { appendFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { sampleRenderedStage, soakCanvasCheck, soakForegroundCheck } from './capture-policy.mjs'

// 滑块与采样点均以页面的单调时钟为准，CDP 响应到达 Node 的时间只描述观察器。
export function seekReplayTime(page, seconds) {
  return page.callWith(value => {
    const slider = document.querySelector('input.pb-range')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, value)
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    slider.dispatchEvent(new Event('change', { bubbles: true }))
    return { pageMs: performance.now(), timeOrigin: performance.timeOrigin, utc: new Date().toISOString(), replayTime: Number(slider.value) }
  }, seconds)
}

// 短评分已核对过当前回放、跟随车辆与资源。复用同一窗口、同一内存观察进程，
// 在固定的回放区间循环；每次观测立即写入磁盘，保留停止前的最后一个边界。
export function watchForeground() {
  const visible = () => document.visibilityState === 'visible' && document.hasFocus()
  let uninterrupted = visible()
  const interrupt = () => { uninterrupted = false }
  window.addEventListener('blur', interrupt)
  document.addEventListener('visibilitychange', interrupt)
  window.__soakForeground = {
    valid: () => uninterrupted && visible(),
    close() {
      window.removeEventListener('blur', interrupt)
      document.removeEventListener('visibilitychange', interrupt)
      delete window.__soakForeground
    },
  }
  return uninterrupted
}

function requireForeground(ok) {
  if (!ok) throw Object.assign(new Error('Soak foreground interrupted'), { stopReason: 'invalid-identity' })
}

export async function captureSoak(options) {
  const { page, file, result, presentation = 'foreground' } = options
  const foreground = presentation === 'foreground'
  if (foreground) result.foregroundCheck = { version: soakForegroundCheck, passed: false }
  try {
    let continuous = false
    try {
      if (foreground) requireForeground(await page.probe(watchForeground))
      await observeSoak(options)
    } finally {
      if (foreground) continuous = await page.probe(() => {
        const guard = window.__soakForeground
        try { return guard?.valid() === true } finally { guard?.close() }
      })
    }
    if (foreground) {
      requireForeground(continuous)
      result.foregroundCheck.passed = true
    }
    result.stopReason = 'completed'
  } catch (error) {
    result.stopReason = error.stopReason ?? 'instrumentation-failure'
    throw error
  } finally {
    appendFileSync(file, JSON.stringify({ type: 'end', ...result }) + '\n')
  }
}

async function observeSoak({ page, seek, seconds, file, result, tolerance, presentation = 'foreground' }) {
  if (!['foreground', 'offscreen'].includes(presentation)) throw new Error('Unknown soak presentation')
  const startReplay = 66
  const loopMs = 60_000
  const sampleMs = 5_000
  const snapshot = due => page.callWith(async deadline => {
    while (performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, Math.max(1, Math.ceil(deadline - performance.now()))))
    const slider = document.querySelector('input.pb-range')
    const canvas = document.querySelector('[data-testid=replay3d-stage] canvas')
    return { pageMs: performance.now(), timeOrigin: performance.timeOrigin, utc: new Date().toISOString(), replayTime: slider && Number(slider.value),
      foreground: document.visibilityState === 'visible' && document.hasFocus(), uninterrupted: window.__soakForeground?.valid(), lost: !!window.__pbBenchmarkContextLost,
      buffer: canvas ? [canvas.width, canvas.height] : null, followed: document.querySelector('.pb-roster-3d .pb-roster-row.followed')?.dataset.accountId }
  }, due)
  const record = (type, fields) => appendFileSync(file, JSON.stringify({ type, ...fields }) + '\n')
  const firstSeek = await seek(startReplay)
  const first = await snapshot(0)
  if (presentation === 'foreground') requireForeground(first.foreground && first.uninterrupted)
  let anchor = firstSeek ?? first
  if (!first.buffer || !first.followed || !Number.isFinite(first.pageMs) || !Number.isFinite(first.timeOrigin) ||
      !Number.isFinite(anchor.pageMs) || !Number.isFinite(anchor.replayTime) ||
      anchor.timeOrigin !== first.timeOrigin || Math.abs(anchor.replayTime - startReplay) > tolerance) throw new Error('Invalid initial soak scene')
  const start = performance.now()
  const endAt = first.pageMs + seconds * 1000
  let last = first
  Object.assign(result, { seconds, presentation, intervalSeconds: sampleMs / 1000, loopStartReplay: startReplay, loopSeconds: loopMs / 1000,
    soakStartedAt: first.utc, soakEndedAt: null, loopsCompleted: 0, elapsedMs: 0 })
  record('start', first)
  const canvasAt = async state => {
    const frame = await page.probe(sampleRenderedStage)
    record('canvas', { ...frame, loop: result.loopsCompleted + 1, utc: state.utc, statePageMs: state.pageMs, replayTime: state.replayTime })
    if (!/^[a-f0-9]{64}$/.test(frame.hash ?? '') || !Number.isFinite(frame.pageMs) ||
        frame.width !== first.buffer[0] || frame.height !== first.buffer[1]) throw new Error('Invalid soak canvas sample')
    if (frame.pageMs < state.pageMs || frame.pageMs - state.pageMs > tolerance * 1000) {
      throw Object.assign(new Error('Late soak canvas sample'), { stopReason: 'deadline' })
    }
    return frame
  }
  let previousFrame = await canvasAt(first)
  let lastChangeMs = previousFrame.pageMs
  let loopChanged = false
  while (true) {
    const loopEndAt = anchor.pageMs + loopMs
    const until = Math.min(endAt, loopEndAt, last.pageMs + sampleMs)
    const state = await snapshot(until)
    if (state.timeOrigin !== first.timeOrigin || !Number.isFinite(state.pageMs) || state.pageMs < last.pageMs) {
      throw Object.assign(new Error('Soak page clock changed'), { stopReason: 'invalid-identity' })
    }
    const elapsed = state.pageMs - anchor.pageMs
    const end = state.pageMs >= endAt
    const loopEnd = state.pageMs >= loopEndAt
    result.elapsedMs = state.pageMs - first.pageMs
    result.soakEndedAt = state.utc
    record('sample', { ...state, elapsedMs: result.elapsedMs, observerElapsedMs: performance.now() - start, loop: result.loopsCompleted + 1 })
    if (state.lost) throw Object.assign(new Error('WebGL context lost during soak'), { stopReason: 'context-lost' })
    if ((presentation === 'foreground' && (!state.foreground || !state.uninterrupted)) || String(state.buffer) !== String(first.buffer) || state.followed !== first.followed) throw Object.assign(new Error('Soak scene or foreground changed'), { stopReason: 'invalid-identity' })
    if (!Number.isFinite(state.replayTime) || Math.abs(state.replayTime - anchor.replayTime - elapsed / 1000) > tolerance) throw Object.assign(new Error('Soak playback did not complete the registered interval'), { stopReason: 'renderer-frozen' })
    const frame = await canvasAt(state)
    const gap = frame.pageMs - previousFrame.pageMs
    if (gap < 0 || gap > sampleMs + tolerance * 1000) throw Object.assign(new Error('Missing soak canvas coverage'), { stopReason: 'deadline' })
    if (frame.hash !== previousFrame.hash) {
      loopChanged = true
      lastChangeMs = frame.pageMs
    }
    // A short final fragment after the last seek may contain only one displayed frame.
    const requireChange = loopEnd || (end && (result.loopsCompleted === 0 || elapsed >= sampleMs))
    if (frame.pageMs - lastChangeMs > 2 * sampleMs + tolerance * 1000 || (requireChange && !loopChanged)) {
      throw Object.assign(new Error('Replay canvas stopped changing during soak'), { stopReason: 'renderer-frozen' })
    }
    previousFrame = frame
    last = state
    if (loopEnd || end) {
      if (state.pageMs - Math.min(endAt, loopEndAt) > tolerance * 1000) {
        throw Object.assign(new Error('Could not observe the registered soak loop boundary in time'), { stopReason: 'deadline' })
      }
      if (loopEnd) result.loopsCompleted++
      if (end) break
      anchor = await seek(startReplay) ?? await snapshot(0)
      if (anchor.timeOrigin !== first.timeOrigin || !Number.isFinite(anchor.pageMs) || !Number.isFinite(anchor.replayTime) ||
          Math.abs(anchor.replayTime - startReplay) > tolerance) throw Object.assign(new Error('Soak seek identity changed'), { stopReason: 'invalid-identity' })
      record('seek', anchor)
      previousFrame = await canvasAt(anchor)
      lastChangeMs = previousFrame.pageMs
      loopChanged = false
      last = anchor
    }
  }
  result.canvasCheck = soakCanvasCheck
}
