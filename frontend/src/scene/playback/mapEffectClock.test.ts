import { expect, it } from 'vitest'
import { createMapEffectClock, replayMapTime } from './mapEffectClock.js'

it('keeps scene time independent and withholds battle effects before a valid period 3', () => {
  const periods = [{ period: 2, clock: 3 }, { period: 3, clock: 30 }, { period: 4, clock: 90 }]
  expect(replayMapTime(46, periods)).toEqual({ sceneSeconds: 46, battleSeconds: 16 })
  expect(replayMapTime(29, periods).battleSeconds).toBe(-1)
  expect(replayMapTime(30, periods).battleSeconds).toBe(0)
  expect(replayMapTime(13, [{ period: 3, clock: 0 }]).battleSeconds).toBe(13)
  for (const missing of [undefined, null, [], [{ period: 3, clock: NaN }, { period: 4, clock: 90 }]]) {
    expect(replayMapTime(200, missing)).toEqual({ sceneSeconds: 200, battleSeconds: -1 })
  }
})

it('uses only the latest known timer while keeping the original action anchor on seek', () => {
  const periods = [
    { period: 3, clock: 60, remaining_s: 315 },
    { period: 3, clock: 30, remaining_s: 420 },
  ]
  expect(replayMapTime(60, periods)).toEqual({ sceneSeconds: 60, battleSeconds: 30, remainingSeconds: 315 })
  expect(replayMapTime(59, periods).remainingSeconds).toBe(391)
  expect(replayMapTime(63, periods).remainingSeconds).toBe(312)
  expect(replayMapTime(500, periods).remainingSeconds).toBe(0)
  expect(replayMapTime(0, periods).remainingSeconds).toBeUndefined()
})

it('isolates preview epochs, paused frames and replay time', () => {
  const a = createMapEffectClock()
  const b = createMapEffectClock()
  expect(a.preview(1, 0.1)).toEqual({ sceneSeconds: 0.1, battleSeconds: 0.1 })
  expect(a.preview(1, 0).sceneSeconds).toBe(0.1)
  expect(b.preview(1, 0.05).battleSeconds).toBe(0.05)
  expect(a.replay(12, []).battleSeconds).toBe(-1)
  expect(a.preview(2, 0.02).sceneSeconds).toBe(0.02)
  expect(b.preview(1, 0.05).sceneSeconds).toBe(0.1)
})

it('rebuilds a session schedule when timer evidence arrives late or the session changes', () => {
  const clock = createMapEffectClock()
  const rows = [{ period: 3, clock: 4, remaining_s: 90 }]
  expect(clock.replay(8, rows).remainingSeconds).toBe(86)
  rows.push({ period: 3, clock: 8, remaining_s: 60 }, { period: 3, clock: 8, remaining_s: 55 })
  expect(clock.replay(8, rows)).toEqual({ sceneSeconds: 8, battleSeconds: 4, remainingSeconds: 55 })
  expect(clock.replay(7, rows).remainingSeconds).toBe(87)
  expect(clock.replay(8, [])).toEqual({ sceneSeconds: 8, battleSeconds: -1 })
  expect(clock.replay(8, rows).remainingSeconds).toBe(55)
})
