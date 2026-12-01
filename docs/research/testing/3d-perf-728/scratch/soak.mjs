import { appendFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { performance } from 'node:perf_hooks'
import { sampleRenderedStage } from './capture-policy.mjs'

// 短评分已核对过当前回放、跟随车辆与资源。复用同一窗口、同一内存观察进程，
// 在固定的回放区间循环；每次观测立即写入磁盘，保留停止前的最后一个边界。
export async function captureSoak({ page, seek, seconds, file, result, tolerance }) {
  const startReplay = 66
  const loopMs = 60_000
  const sampleMs = 5_000
  const snapshot = () => page.probe(() => {
    const slider = document.querySelector('input.pb-range')
    const canvas = document.querySelector('[data-testid=replay3d-stage] canvas')
    return { utc: new Date().toISOString(), replayTime: slider && Number(slider.value),
      foreground: document.visibilityState === 'visible' && document.hasFocus(), lost: !!window.__pbBenchmarkContextLost,
      buffer: canvas ? [canvas.width, canvas.height] : null, followed: document.querySelector('.pb-roster-3d .pb-roster-row.followed')?.dataset.accountId }
  })
  const record = (type, fields) => appendFileSync(file, JSON.stringify({ type, ...fields }) + '\n')
  await seek(startReplay)
  const first = await snapshot()
  if (!first.buffer || !first.followed || Math.abs(first.replayTime - startReplay) > tolerance) throw new Error('Invalid initial soak scene')
  const start = performance.now()
  let loopStart = start
  let nextSample = start + sampleMs
  Object.assign(result, { seconds, intervalSeconds: sampleMs / 1000, loopStartReplay: startReplay, loopSeconds: loopMs / 1000,
    soakStartedAt: first.utc, soakEndedAt: null, loopsCompleted: 0, elapsedMs: 0 })
  record('start', first)
  try {
    while (true) {
      const until = Math.min(start + seconds * 1000, loopStart + loopMs, nextSample)
      while (performance.now() < until) await wait(Math.max(1, Math.ceil(until - performance.now())))
      const state = await snapshot()
      const now = performance.now()
      const elapsed = now - loopStart
      // 按预定采样点决定边界；在最后一个边界记录真实的结束时间。
      const end = until === start + seconds * 1000
      const loopEnd = until === loopStart + loopMs
      result.elapsedMs = now - start
      result.soakEndedAt = state.utc
      record('sample', { ...state, elapsedMs: result.elapsedMs, loop: result.loopsCompleted + 1 })
      if (state.lost) throw Object.assign(new Error('WebGL context lost during soak'), { stopReason: 'context-lost' })
      if (!state.foreground || String(state.buffer) !== String(first.buffer) || state.followed !== first.followed) throw Object.assign(new Error('Soak scene or foreground changed'), { stopReason: 'invalid-identity' })
      if (!Number.isFinite(state.replayTime) || Math.abs(state.replayTime - startReplay - elapsed / 1000) > tolerance) throw Object.assign(new Error('Soak playback did not complete the registered interval'), { stopReason: 'renderer-frozen' })
      if (loopEnd || end) {
        const frame = await page.probe(sampleRenderedStage)
        record('canvas', { ...frame, utc: state.utc, replayTime: state.replayTime })
        if (loopEnd) result.loopsCompleted++
        if (end) break
        await seek(startReplay)
        loopStart = performance.now()
        record('seek', { utc: new Date().toISOString(), replayTime: startReplay })
      }
      nextSample = performance.now() + sampleMs
    }
    result.stopReason = 'completed'
  } catch (error) {
    result.stopReason = error.stopReason ?? 'instrumentation-failure'
    throw error
  } finally {
    record('end', result)
  }
}
