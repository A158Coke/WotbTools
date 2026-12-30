import { expect, it } from 'vitest'
import * as THREE from 'three'
import { applyMapEffects } from '../playback/mapEffectClock.js'
import { isSoftParticleActive } from '../particleDepth.js'
import {
  bindDetachedMeshMotion, detachedMeshBirths, detachedMeshSlots, type DetachedMeshMotion,
} from './detachedMeshMotion.js'

function source(): DetachedMeshMotion {
  const life = Math.fround(.05), spread = Math.fround(.1)
  return {
    detachedBurst: { schema: 1, end: Math.fround(.3), gap: Math.fround(.6), finish: 3,
      poses: Array.from({ length: 190 }, () => [0, 0, -.2862951159477234, 0, 0, 0, 1]) },
    count: 45, countVariation: 25, offset: 0, duration: 3 + life + spread,
    life, lifeVariation: spread, radius: spread, innerRadius: 0,
    emissionBasis: [0, Math.SQRT1_2, 0, Math.SQRT1_2], speed: 1, speedVariation: 1,
    velocityOverLife: [[0, 1], [1, .003436426166445017]],
    size: [spread, spread, spread], sizeVariation: [2 * spread, 2 * spread, 2 * spread],
    sizeOverLife: [[0, 0], [.11986681073904037, .6219931244850159], [1, Math.fround(1.4)]],
    angleVariation: [2 * Math.PI, 2 * Math.PI, -2 * Math.PI], orientation: 8,
    uvSpeed: [2, 0], mask: { speed: [2, 0] },
    vertexAnimation: { speed: [1, 1], scale: [1, 1], frames: [[0, 0, 1, 1]], amplitude: .5,
      overLife: { keys: [[0, 1, 0, 0]], hold: [0] } },
  }
}

function bind(m: DetachedMeshMotion, slot = 0) {
  const table = detachedMeshBirths(m, 2400)!
  const material = new THREE.ShaderMaterial({
    defines: { PLAY_ONCE: 1 },
    uniforms: {
      uTime: { value: 0 }, uOffset: { value: m.offset }, uDuration: { value: m.duration },
      uRepeatCount: { value: 1 }, uSoftDepth: { value: null },
      uMotionBasis: { value: new THREE.Matrix3() }, uMotionDisplacement: { value: new THREE.Vector3() },
      uMeshTimeline: { value: new THREE.Vector3() }, uUvMotion: { value: new THREE.Vector4() },
      uVertexRect: { value: new THREE.Vector4() }, uVertexAmplitude: { value: 0 },
    },
  })
  bindDetachedMeshMotion(m, table, slot, material)
  const u = material.uniforms
  return (sceneSeconds: number) => {
    applyMapEffects({ sceneSeconds, battleSeconds: -1 }, [material], undefined, null)
    expect(material.visible).toBe(true)
    return {
      active: isSoftParticleActive(material), age: u.uMeshTimeline.value.x, life: u.uMeshTimeline.value.y,
      center: u.uMotionDisplacement.value.toArray(), basis: u.uMotionBasis.value.toArray(),
      uv: u.uUvMotion.value.toArray(), rect: u.uVertexRect.value.toArray(), amplitude: u.uVertexAmplitude.value,
    }
  }
}

function previous(t: number) {
  const f = new Float64Array([t])
  new BigUint64Array(f.buffer)[0]--
  return f[0]
}

it('uses the exact preview grid and retains credit across gaps with a bounded slot count', () => {
  const m = source()
  const births = detachedMeshBirths(m, 2400)!
  expect(detachedMeshSlots(m)).toBe(12)
  expect(births).toHaveLength(66)
  const windows = [[1, 18], [56, 73], [111, 128], [166, 180]]
  expect(births.every(b => windows.some(([start, end]) => b.tick >= start && b.tick <= end))).toBe(true)
  expect(births.filter(b => b.initial > 0).map(b => [b.tick, b.initial])).toEqual([[3, 1 / 120], [5, 1 / 120]])
  expect(births.at(-1)?.tick).toBe(180)
  expect(detachedMeshBirths(m, 65)).toBeNull()
  expect(detachedMeshBirths({ ...m, life: 2 }, 2400)).toBeNull()
  const constant = detachedMeshBirths({ ...m, count: 60, countVariation: 0 }, 2400)!
  expect(constant.map(b => b.tick)).toEqual(windows.flatMap(([start, end]) =>
    Array.from({ length: end - start + 1 }, (_, i) => start + i)))
})

it('integrates the initial fraction before the regular step and composes independent angle draws', () => {
  // Independent calculation with the authored sphere, speed and size lines:
  // ordinal 3 gives azimuth 2π/9, z=.2. The +X cone rotates (x,y,z) to (z,y,-x).
  const sample = bind(source(), 2)
  const born = sample(3 / 60)
  expect(born.age).toBe(1 / 120)
  const state = sample(4 / 60)
  expect(state.age).toBeCloseTo(.025, 13)
  expect(state.life).toBeCloseTo(.08126044319958153, 13)
  expect(state.center).toEqual([.02561014081, .08064641828, -.38240577466].map(v => expect.closeTo(v, 9)))
  expect(state.basis).toEqual([
    -.08929670096, .04033871628, .12007407802,
    -.10453478344, -.10643679590, -.04198314631,
    .07153653118, -.10518029042, .08853546329,
  ].map(v => expect.closeTo(v, 9)))
  expect(state.uv).toEqual([2.05, 0, 2.05, 0])
  expect(state.rect).toEqual([1.025, 1.025, 1, 1])
  expect(state.amplitude).toBe(.5)
  expect(sample(3 / 60)).toEqual(born)
})

it('keeps the detached center at the birth transform but interpolates the current Y,X,-Z basis', () => {
  const m = source()
  m.count = 60
  m.countVariation = 0
  m.size = [1, 1, 1]
  m.sizeVariation = [0, 0, 0]
  m.sizeOverLife = [[0, 1]]
  m.angleVariation = [0, 0, 0]
  m.speed = m.speedVariation = 0
  m.innerRadius = 0
  m.detachedBurst.poses[0] = [1, 2, 3, 0, 0, 0, 1]
  m.detachedBurst.poses[1] = [91, 92, 93, 0, 0, Math.SQRT1_2, Math.SQRT1_2]
  const sample = bind(m)
  const first = sample(1 / 60)
  const radius = .09957259842001491
  expect(first.center).toEqual([1 - .6 * radius, 2 + .4 * Math.sqrt(3) * radius, 3 + .4 * radius]
    .map(v => expect.closeTo(v, 12)))
  expect(first.basis).toEqual([0, 1, 0, 1, 0, 0, 0, 0, -1])
  const mid = sample(1.5 / 60)
  expect(mid.center).toEqual(first.center)
  const d = Math.SQRT1_2
  expect(mid.basis).toEqual([-d, d, 0, d, d, 0, 0, 0, -1].map(v => expect.closeTo(v, 12)))
  const end = sample(2 / 60)
  expect(end.center).toEqual(first.center)
  expect(end.basis).toEqual([-1, 0, 0, 0, 1, 0, 0, 0, -1].map(v => expect.closeTo(v, 12)))
  expect(sample(1 / 60)).toEqual(first)
})

it('does not show a future slot before its birth, between batches, or on its death boundary', () => {
  const m = source()
  m.offset = .25
  m.life = 1 / 32
  m.lifeVariation = 0
  m.count = 120
  m.countVariation = 0
  const first = bind(m, 0), second = bind(m, 1)
  const at = m.offset + 1 / 60
  for (const t of [0, m.offset, previous(at)]) expect(first(t).active).toBe(false)
  expect(first(at).age).toBe(0)
  expect(second(at).age).toBe(1 / 120)
  expect(first(previous(at + m.life)).active).toBe(true)
  expect(first(at + m.life).active).toBe(false)
  expect(second(at + .025).active).toBe(false)
  expect(first(at + .025).active).toBe(true)
  expect(first(previous(m.offset + 3 / 60)).active).toBe(false)
  expect(first(m.offset + 3 / 60).age).toBe(0)
  expect(first(m.offset + .8).active).toBe(false)
  expect(second(at).age).toBe(1 / 120)
})

it('keeps the final batch through its own lifetime and reconstructs identical states on interleaved seeks', () => {
  const m = source()
  const table = detachedMeshBirths(m, 2400)!
  const slot = (table.length - 1) % detachedMeshSlots(m)
  const a = bind(m, slot), b = bind(m, slot)
  const last = table.at(-1)!
  const end = last.tick / 60 + last.life - last.initial
  const tail = a(3.01)
  expect(tail.active).toBe(true)
  expect(a(3)).toEqual(b(3))
  for (const t of [3.5, 0, .2, 1.1, 2.85, m.duration, 3.01]) b(t)
  expect(a(3.01)).toEqual(tail)
  expect(a(previous(end)).active).toBe(true)
  expect(a(end).active).toBe(false)
  expect(a(m.duration).active).toBe(false)
  expect(a(3.01)).toEqual(tail)
})

it('retains every birth in its own slot before, at and after reuse, including short lives', () => {
  const m = source()
  const table = detachedMeshBirths(m, 2400)!
  const slots = detachedMeshSlots(m)
  const render = Array.from({ length: slots }, (_, i) => bind(m, i))
  for (let i = table.length - 1; i >= 0; --i) {
    const { tick, initial, life } = table[i]
    const at = tick / 60, end = at + (life - initial)
    const slot = render[i % slots]
    expect(slot(previous(at)).active).toBe(false)
    const start = slot(at)
    expect(start.active).toBe(true)
    expect(start.age).toBe(initial)
    expect(start.life).toBe(life)
    expect(slot(previous(end)).active).toBe(true)
    expect(slot(end).active).toBe(false)
    expect(slot(at)).toEqual(start)
  }
  // The second particle of a batch may already exceed its lifetime
  // on the birth tick. It must not replace a visible first particle.
  const short = { ...m, count: 120, countVariation: 0, life: 1 / 240, lifeVariation: 0 }
  expect(bind(short, 0)(1 / 60).active).toBe(true)
  expect(bind(short, 1)(1 / 60).active).toBe(false)
})

it('samples a partial interval at the requested age and preserves the velocity curve break', () => {
  const m = source()
  m.count = 60
  m.countVariation = m.lifeVariation = 0
  m.life = .1
  m.velocityOverLife = [[0, 2], [.2, .5], [1, 1.5]]
  const slot = bind(m), start = slot(1 / 60)
  const sampled = slot(2.5 / 60)
  const age = 1.5 / 60
  const integrated = (2 - 1.5 * (1 / 6) / .2) / 60 + (.5 + (.25 - .2) / .8) / 120
  const direction = [-.6, .4 * Math.sqrt(3), .4]
  for (let axis = 0; axis < 3; axis++) {
    const shift = integrated * (1 + .15827992372214794) * direction[axis]
    expect(sampled.center[axis] - start.center[axis]).toBeCloseTo(shift, 12)
  }
  expect(sampled.age).toBeCloseTo(age, 14)
  expect(slot(previous(7 / 60)).active).toBe(true)
  expect(slot(7 / 60).age).toBe(0)
  expect(slot(2.5 / 60)).toEqual(sampled)
})
