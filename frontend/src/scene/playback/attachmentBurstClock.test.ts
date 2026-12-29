import { ShaderMaterial } from 'three'
import { expect, it } from 'vitest'
import type { AmbientParticles } from './ambientParticles.js'
import { detachedBirths, bindDetachedClock } from './attachmentBurstClock.js'
import { applyMapEffects } from './mapEffectClock.js'

function emitter(count = 55, countVariation = 100, end = Math.fround(.12), gap = Math.fround(.6), finish = 3) {
  return { count, countVariation, offset: 0, duration: finish + 1,
    detachedBurst: { schema: 1, end, gap, finish } } as AmbientParticles
}

function neighbor(t: number, side: 1 | -1) {
  const raw = new Float64Array([t])
  new BigUint64Array(raw.buffer)[0] += BigInt(side)
  return raw[0]
}

// Independent source-step reduction with BigInt quotient and no phase resets.
function reference(p: AmbientParticles) {
  const { finish, gap, end } = p.detachedBurst!
  let local = 0, start = 0, sum = 0n
  const result: { tick: number; initial: number }[] = []
  for (let tick = 1; tick / 60 <= finish; tick++) {
    const age = ++local / 60
    if (age > start + end) {
      local = 0
      start = gap
    } else if (age > start) {
      const mask = 0xffffffffn
      let x = BigInt(3 * tick + 3) * 0x9e3779b1n & mask
      x = (x ^ x >> 15n) * 0x85ebca6bn & mask
      x = (x ^ x >> 13n) * 0xc2b2ae35n & mask
      sum += (BigInt(p.count) << 32n) + BigInt(p.countVariation) * (x ^ x >> 16n)
      const n = Number(sum / (60n << 32n)) - result.length
      for (let i = 0; i < n; i++) result.push({ tick, initial: i * Math.min(age - start, 1 / 60) / n })
    }
  }
  return result
}

it('retains fractional credit across inactive gaps and includes the last active step', () => {
  const ranges = [[1, 7], [45, 51], [89, 95], [133, 139], [177, 180]]
  const active = ranges.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i))
  expect(detachedBirths(emitter(60, 0), 32)?.map(row => row.tick)).toEqual(active)
  expect(detachedBirths(emitter(30, 0), 16)?.map(row => row.tick)).toEqual(active.filter((_, i) => i % 2))
  expect(detachedBirths(emitter(60, 0), 31)).toBeNull()
})

it('uses the absolute random draw and exact 32-bit cumulative count without a threshold tolerance', () => {
  // After 176 active steps this input is 194 / (60 * 2^32) short of its 165th birth.
  const close = emitter(11, 90, 20 / 60, 22 / 60, 6)
  expect(detachedBirths(close, 164)).toHaveLength(164)
  for (const row of [emitter(), emitter(45, 25, Math.fround(.3)), close,
    emitter(0, 240, .4, .1, 10), emitter(240, 0, 10, 0, 10)]) {
    const expected = reference(row)
    expect(detachedBirths(row, expected.length)).toEqual(expected)
    expect(detachedBirths(row, expected.length - 1)).toBeNull()
  }
})

it('excludes an exact gap boundary and clips only initial ages on a partial step', () => {
  const row = emitter(120, 0, 1 / 60, 1 / 120, 3 / 60)
  expect(detachedBirths(row, 4)).toEqual([
    { tick: 1, initial: 0 }, { tick: 1, initial: 1 / 120 },
    { tick: 3, initial: 0 }, { tick: 3, initial: 1 / 240 },
  ])
  expect(detachedBirths(emitter(60, 0, 1 / 60, 1 / 60, 4 / 60), 2)?.map(b => b.tick)).toEqual([1, 4])
  const gap = neighbor(1 / 60, -1)
  expect(detachedBirths(emitter(120, 0, 1 / 60, gap, .05), 4)?.at(-1)).toEqual({ tick: 3, initial: (1 / 60 - gap) / 2 })
})

it('rejects invalid rates, windows and budgets without returning a truncated prefix', () => {
  for (const row of [emitter(-1), emitter(1.5), emitter(10, -2), emitter(50, 191), emitter(50, .1),
    emitter(60, 0, 0), emitter(60, 0, .1, -1), emitter(60, 0, 1, 0, 10.1), emitter(60, 0, 1, 0, .051)]) {
    expect(detachedBirths(row, 1024)).toBeNull()
  }
  expect(detachedBirths(emitter(), Infinity)).toBeNull()
  expect(detachedBirths(emitter(0, 0), 0)).toEqual([])
})

it('separates delayed clocks, retains the tail and restores each absolute deadline after a seek', () => {
  const row = { ...emitter(), offset: 13 }
  const a = new ShaderMaterial({ uniforms: { uTime: { value: 0 } } })
  const b = new ShaderMaterial({ uniforms: { uTime: { value: 0 } } })
  try {
    bindDetachedClock(row, a)
    bindDetachedClock(emitter(), b)
    const read = (t: number) => {
      applyMapEffects({ sceneSeconds: t, battleSeconds: -1 }, [a], undefined, null)
      return a.uniforms.uBurstClock.value.toArray()
    }
    expect(a.uniforms.uBurstClock.value.toArray()).toEqual([-1, 0])
    for (const tick of [1, 7, 45, 123, 180, 216, 239, 123, 45, 1]) {
      const at = row.offset + tick / 60
      expect(read(neighbor(at, -1))[0]).toBe(tick - 1)
      expect(read(at)).toEqual([tick, 0])
      expect(read(neighbor(at, 1))).toEqual([tick, neighbor(at, 1) - at])
    }
    expect(read(17)).toEqual([-1, 0])
    expect(read(neighbor(13, -1))).toEqual([-1, 0])
    expect(read(13)).toEqual([0, 0])
    expect(b.uniforms.uBurstClock.value.toArray()).toEqual([0, 0])
  } finally {
    a.dispose()
    b.dispose()
  }
})
