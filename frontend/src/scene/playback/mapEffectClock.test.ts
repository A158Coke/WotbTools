import { expect, it } from 'vitest'
import { ShaderMaterial } from 'three'
import {
  applyMapEffects, bindEffectCues, bindParticleWindow, createMapEffectClock, replayMapTime, validEffectCues, type EffectCues,
} from './mapEffectClock.js'

it('commits start, immediate stop and clearing restarts to every pass and its particle window on seek', () => {
  const layer = () => new ShaderMaterial({ uniforms: { uTime: { value: -1 } } })
  const a = layer(), b = layer()
  const effectCues: EffectCues = { schema: 1, keys: [[.1, true], [.5, false], [2, true], [8, true]] }
  const row = { offset: .4, effectCues }
  expect(validEffectCues(row)).toBe(true)
  bindEffectCues(a, row)
  let state = 0
  bindParticleWindow(a, time => { state = time })
  for (const [t, expected] of [[0, -1], [.1, .1], [.45, .45], [.5, -1], [1, -1], [2, .1], [2.35, .45],
    [7, 5.1], [8, .1], [8, .1], [20, 12.1], [.5, -1], [.1, .1]]) {
    applyMapEffects({ sceneSeconds: t, battleSeconds: -1 }, [a, b], undefined, null)
    expect(a.uniforms.uTime.value).toBeCloseTo(expected)
    expect(state).toBe(a.uniforms.uTime.value)
    expect(b.uniforms.uTime.value).toBe(t)
  }
  a.dispose()
  b.dispose()
})

it('requires ordered, bounded particle actions and one clock owner', () => {
  for (const keys of [[], [[0, true]], [[0, false], [1, true]], [[0, true], [0, false]],
    [[0, true], [2, false], [3, false]], [[0, true], [Infinity, true]], [[1, true], [2, true]],
    [[0, true], [2, 1]], Array.from({ length: 257 }, (_, i) => [i, true])]) {
    expect(validEffectCues({ effectCues: { schema: 1, keys } as EffectCues })).toBe(false)
  }
  const effectCues: EffectCues = { schema: 1, keys: [[0, true], [1, false]] }
  for (const conflict of [{ startEvent: 'battleStart' }, { stopAt: 1 }, { destructibleId: 0 }]) {
    expect(validEffectCues({ ...conflict, effectCues })).toBe(false)
  }
})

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
