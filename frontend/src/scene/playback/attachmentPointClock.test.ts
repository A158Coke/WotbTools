import { InstancedBufferGeometry, ShaderMaterial, type Vector2 } from 'three'
import { expect, it, onTestFinished } from 'vitest'
import type { AmbientParticles } from './ambientParticles.js'
import { bindPointClock, pointSlots } from './attachmentPointClock.js'
import { applyMapEffects } from './mapEffectClock.js'

function neighbor(time: number, direction: 1 | -1) {
  const raw = new Float64Array([time])
  const bits = new BigUint64Array(raw.buffer)
  bits[0] += BigInt(direction)
  return raw[0]
}

function fixture(changes: Partial<AmbientParticles> = {}) {
  const row = { count: 70, life: 2, lifeVariation: 0, duration: 4, offset: 0, prewarm: 1, ...changes } as AmbientParticles
  const capacity = pointSlots(row)
  const geometry = new InstancedBufferGeometry()
  const material = new ShaderMaterial({ uniforms: { uTime: { value: 0 } } })
  onTestFinished(() => { material.dispose(); geometry.dispose() })
  geometry.instanceCount = capacity
  let fills = 0
  const seeds = new Int32Array(capacity)
  bindPointClock(row, geometry, material, (first, step = 1) => {
    fills++
    for (let i = 0; i < geometry.instanceCount; i++) seeds[i] = first + step * i
  })
  const clock: Vector2 = material.uniforms.uPointClock.value
  const steps = geometry.getAttribute('aPointStep')
  const read = () => ({
    time: clock.toArray(), count: geometry.instanceCount, fills,
    steps: Array.from({ length: geometry.instanceCount }, (_, i) => [
      steps.getX(i), steps.getY(i), steps.getZ(i), steps.getW(i), seeds[i],
    ]),
  })
  const sample = (t: number) => {
    applyMapEffects({ sceneSeconds: t, battleSeconds: -1 }, [material], undefined, null)
    return read()
  }
  return { sample, read, capacity, row }
}

it('places simultaneous births in newest-first order on both grids without double-counting initial age', () => {
  const { read, sample } = fixture()
  const warm = read()
  expect(warm.time).toEqual([0, 0])
  expect(warm.count).toBe(70)
  expect(warm.steps.slice(-2)).toEqual([[Math.fround(1 / 60), 29, 0, 1, 1], [0, 29, 0, 0, 0]])
  expect(warm.steps[0]).toEqual([Math.fround(2 / 90), 0, 0, 69, 69])
  expect(sample(neighbor(.1, -1)).count).toBe(75)
  const live = sample(.1)
  expect(live.time).toEqual([6, 0])
  expect(live.steps.slice(0, 2)).toEqual([[Math.fround(1 / 120), 0, 6, 76, 76], [0, 0, 6, 75, 75]])
  expect(live.steps.slice(-70)).toEqual(warm.steps)
  expect(sample(.1)).toEqual(live)
  const repeat = sample(neighbor(.1, 1))
  expect(repeat.time[1]).toBeGreaterThan(0)
  expect(repeat.fills).toBe(live.fills)
  expect(sample(0).steps).toEqual(warm.steps)
})

// Independent fixed-step accumulator. A prewarmed birth is stamped at
// the end of its 30 Hz step; live updates stamp the next 60 Hz step.
function simulate(p: AmbientParticles) {
  const warm = (p.prewarm ?? 0) * 30
  let balance = 0, ordinal = 0
  const rows: number[][] = []
  function emit(tick: number, hz: number) {
    balance += p.count
    const batch = Math.floor(balance / hz)
    balance %= hz
    for (let i = 0; i < batch; i++, ordinal++) {
      rows.unshift([Math.fround(i / (hz * batch)), hz === 30 ? warm - tick : 0, hz === 60 ? tick : 0, ordinal, ordinal])
    }
  }
  for (let i = 1; i <= warm; i++) emit(i, 30)
  expect(balance).toBe(0)
  const frames = []
  for (let tick = 0; tick <= p.duration * 60 - warm * 2; tick++) {
    if (tick) emit(tick, 60)
    frames.push(rows.filter(([, pre, born]) => (tick + 2 * pre - born) / 60 < p.life + p.lifeVariation))
  }
  return frames
}

it('covers the whole mixed-grid lifetime window with bounded capacity and stable birth ordinals', () => {
  for (const count of [1, 9, 29, 30, 31, 59, 60, 61, 70, 119, 120]) {
    for (const [prewarm, life] of [[0, .1], [1, neighbor(.1, 1)], [2, .875], [3, 3]]) {
      const { sample, capacity, row } = fixture({ count, prewarm, duration: 5, life })
      const frames = simulate(row)
      expect(capacity).toBe(Math.max(...frames.map(rows => rows.length)))
      expect(capacity).toBeLessThanOrEqual(362)
      for (const [tick, expected] of frames.entries()) {
        const frame = sample(tick / 60)
        if (frame.count !== expected.length || !frame.steps.every((v, i) => v.every((x, j) => x === expected[i][j]))) {
          throw new Error(JSON.stringify({ count, prewarm, life, tick, frame, expected }))
        }
      }
    }
  }
})

it('does not reuse a short window when reversing into older births with the same total', () => {
  const { sample } = fixture({ count: 9, life: .5, prewarm: 0 })
  expect(sample(.99).count).toBe(4)
  expect(sample(.9).steps.map(row => row[3])).toEqual([7, 6, 5, 4, 3])
  expect(sample(.99).steps.map(row => row[3])).toEqual([7, 6, 5, 4])
})

it('keeps the final tick at exact delayed restarts and clears the previous epoch on the next double', () => {
  const { read, sample } = fixture({ duration: 10000, prewarm: 2, offset: .1, life: 2, lifeVariation: 1 })
  expect(read().count).toBe(0)
  expect(sample(neighbor(.1, -1)).count).toBe(0)
  const start = sample(.1)
  expect(start.count).toBe(140)
  const distant = sample(10000)
  for (const cycle of [1, 2, 3, 1]) {
    const edge = .1 + cycle * 9998
    expect(sample(neighbor(edge, -1)).steps[0][3]).toBe(699997)
    const end = sample(edge)
    expect(end.time).toEqual([9998 * 60, 0])
    expect(end.steps[0][3]).toBe(699999)
    const restarted = sample(neighbor(edge, 1))
    expect(restarted.steps).toEqual(start.steps)
    expect(restarted.time[0]).toBe(0)
    expect(restarted.time[1]).toBeGreaterThan(0)
    const boundary = edge + 23 / 60
    expect(sample(neighbor(boundary, -1)).time[0]).toBe(22)
    expect(sample(boundary).time).toEqual([23, 0])
  }
  expect(sample(10000).steps).toEqual(distant.steps)
  expect(sample(0).count).toBe(0)
  expect(sample(.1).steps).toEqual(start.steps)
})
