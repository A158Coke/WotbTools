import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { curveValue, type AlphaSegments } from '../playback/attachmentAlphaCurve.js'
import { hash } from '../playback/attachmentParticleBirths.js'
import { isSoftParticleActive } from '../particleDepth.js'
import { disposeObject3D } from '../materialDispose.js'
import { buildAttachmentMeshParticles } from './attachmentMeshParticles.js'
import { createParticleBirthClock, integratedParticleTime } from '../playback/particleTimeline.js'
import { validMeshTimeline, type MeshTimeline } from './meshParticleTimeline.js'

const one: AlphaSegments = { keys: [[0, 1, 0, 0]], hold: [0] }
const ramp: AlphaSegments = { keys: [[0, 0, 1, 1], [1, 1, 0, 0]], hold: [0, 0] }
const basic = (): MeshTimeline => ({
  schema: 2, facing: null, seed: 7, lifeSpread: 0, size: { base: [1, 1, 1] },
  spin: { base: [0, 0, 0] }, angle: { base: [0, 0, 0] }, color: [one, ramp, one],
  randomFrame: false, randomSpin: false,
})
const row = { start: .1, end: .4, duration: 20, life: .45 }

describe('signed mesh erosion', () => {
  const erosion: AlphaSegments = {
    keys: [[0, 1.3315789699554443, .07639364898204803, 0], [1, -1.7000000476837158, 0, 0]], hold: [0, 0],
  }
  const motion: MeshTimeline = { ...basic(), erosion, erosionAcceleration: 4, birthTick: 15, randomFrame: true }
  const entry = {
    ...row, name: 'front', mesh: 1, texture: 2, matrix: new THREE.Matrix4().toArray(), rect: [0, 0, 1, 1],
    color: [1, 1, 1], blend: 'alpha', alphaRamp: [[0, .25, 0, 0]], alphaSteps: 0,
    single: true, rate: 1, offset: 0, playOnce: true, ignoreWorldScale: true, backSide: false,
    life: .0625, start: 0, end: .55, duration: 3, fps: 64, loopFrames: true,
    frames: Array.from({ length: 7 }, (_, i) => [i / 7, 0, 1 / 7, 1]), motion,
  }

  it('accepts only complete, finite signed envelopes at normalized ages', () => {
    expect(validMeshTimeline(motion, entry)).toBe(true)
    for (const change of [
      { erosion: undefined }, { erosionAcceleration: undefined }, { erosionAcceleration: Infinity },
      { erosionAcceleration: -1 }, { erosionAcceleration: null }, { erosion: null },
      { erosion: { keys: [[0, NaN, 0, 0]], hold: [0] } },
      { erosion: { keys: [[1.1, 1, 0, 0]], hold: [0] } }, { erosion: { ...erosion, hold: [1] } },
    ]) expect(validMeshTimeline({ ...motion, ...change } as MeshTimeline, entry)).toBe(false)
  })

  it('packs after interpolation, rejects competing paths and repeats camera reads exactly', async () => {
    const scene = new THREE.Scene()
    const plain = { ...entry, motion: basic() }
    scene.userData.ambientMeshParticles = [
      entry, { ...entry, uvScale: [1, 1], motion: { ...motion, birthTick: 30 } }, plain,
      ...[{ motion: 'broken' }, { motion: 1 }, { motion: true }, { motion: null },
        { vertexColors: true }, { blendFrames: true }, { blend: 'additive' }, { environmentFog: true },
        { mask: { texture: 1, frames: [[0, 0, 1, 1]] } }, { fresnel: [.5, 1] }, { uvScale: [1, 2] }, { uvScale: [1, 1, 1] },
        { motion: { facing: null, step: 1, keys: [Array(9).fill(0), Array(9).fill(0)], erosion } },
      ].map(change => ({ ...entry, ...change })),
    ]
    const dependency = async (kind: string) => kind === 'mesh' ? new THREE.Mesh(new THREE.PlaneGeometry()) : new THREE.Texture()
    const { group, materials } = await buildAttachmentMeshParticles({ scene, parser: { getDependency: dependency } as never })
    try {
      expect(materials).toHaveLength(3)
      expect(materials[2].defines.MESH_EROSION).toBe(0)
      expect(materials[2].uniforms.uMeshErosion).toBeUndefined()
      function sample(index: number, time: number) {
        const mat = materials[index], mesh = group.children[index] as THREE.Mesh
        const u = mat.uniforms
        u.uTime.value = time
        mesh.onBeforeRender({} as THREE.WebGLRenderer, scene, new THREE.Camera(), mesh.geometry, mat, group)
        return { alpha: u.uMeshErosion.value.x, acceleration: u.uMeshErosion.value.y,
          frame: u.uMeshTimeline.value.z, age: u.uMeshTimeline.value.x, green: u.uColor.value.y }
      }
      // 1/4 of the lifetime. Evaluating the signed Hermite polynomial
      // before clamping gives a different result than clamping its keys.
      const alpha = 1.3315789699554443 * .84375 - 1.7000000476837158 * .15625 + .07639364898204803 * .140625
      const expected = Math.floor(alpha * 255) / 255
      for (const [i, at] of [[0, .25], [1, .5]]) {
        expect(materials[i].defines.MESH_EROSION).toBe(1)
        expect(sample(i, at - .001)).toMatchObject({ age: -1, alpha: 0 })
        expect(sample(i, at)).toMatchObject({ age: 0, alpha: 1, acceleration: 4, green: 0 })
        const quarter = sample(i, at + 1 / 64)
        expect(quarter).toMatchObject({ alpha: expected, acceleration: 4, green: 63 / 255 })
        expect(sample(i, at + 2 / 64)).toMatchObject({ alpha: 0, green: 127 / 255 })
        expect(sample(i, at + 4 / 64)).toMatchObject({ age: -1, alpha: 0 })
        expect(sample(i, at + 1 / 64)).toEqual(quarter)
        expect(sample(i, at + 1 / 64)).toEqual(quarter)
      }
    } finally {
      disposeObject3D(group)
    }
  })
})

function reference(motion: MeshTimeline & { loop: Required<NonNullable<MeshTimeline['loop']>> }) {
  const { gap, gapSpread, activeSpread } = motion.loop
  const { lifeSpread } = motion
  let origin = 0, open = row.start, close = row.end, cycle = 0
  let born = -1, life = 0, index = -1
  const evidence = []
  for (let frame = 0; frame <= 600; frame++) {
    const t = frame / 60
    if (born >= 0 && (frame - born) / 60 >= life) born = -1
    if (t <= motion.loop.finish) {
      const local = (frame - origin) / 60
      if (local > close) {
        origin = frame
        const seed = motion.seed + cycle++ * 2
        open = gap + gapSpread * hash(seed + .1)
        close = open + (row.end - row.start) + activeSpread * hash(seed + .2)
      } else if (born < 0 && local > open) {
        born = frame
        life = row.life + lifeSpread * hash(motion.seed + ++index * 19)
      }
    }
    evidence.push({ t, value: born < 0 ? null : { age: t - born / 60, life, index } })
  }
  return evidence
}

describe('mesh birth windows', () => {
  it.each([0, .47].flatMap(lifeSpread => [0, .15, 1.1].map(gap => ({ lifeSpread, gap }))))(
    'matches tick-by-tick replay with gap $gap and lifetime variation $lifeSpread', ({ gap, lifeSpread }) => {
      const gapSpread = gap === .15 ? .35 : 0
      const activeSpread = gap === .15 ? .2 : 0
      const motion = { ...basic(), lifeSpread, loop: { gap, finish: 8, gapSpread, activeSpread } }
      const clock = createParticleBirthClock(row, motion)
      const evidence = reference(motion)
      const incremental = createParticleBirthClock(row, motion)
      for (const { t, value } of evidence) expect(incremental(t)).toEqual(value)
      for (const { t, value } of [...evidence.slice().reverse(), ...evidence]) {
        expect(clock(t), 'phase ' + t + ' gap ' + gap).toEqual(value)
      }
    },
  )

  it.each([
    { start: 2.05, end: 4, life: .2, first: 124, stride: 12 },
    { start: 0, end: 18, life: 4.15, first: 1, stride: 249 },
  ])('compares exact tick times at the first birth and every refill for $life seconds', p => {
    const layer = { ...p, duration: 20 }
    const clock = createParticleBirthClock(layer, basic())
    const times = Array.from({ length: 1201 }, (_, i) => i / 60)
    const ref = []
    let born = -1, index = -1
    for (const [i, t] of times.entries()) {
      if (born >= 0 && (i - born) / 60 >= p.life) born = -1
      if (born < 0 && t > p.start && t <= p.end) {
        born = i
        index++
      }
      ref.push(born < 0 ? null : { age: t - born / 60, index, life: p.life })
    }
    for (const i of [...times.keys(), ...Array.from(times.keys()).reverse()]) {
      expect(clock(times[i]), 'tick ' + i).toEqual(ref[i])
    }
    expect(clock(p.first / 60)).toMatchObject({ index: 0, age: 0 })
    expect(clock((p.first + 2 * p.stride) / 60)).toMatchObject({ index: 2, age: 0 })
  })

  it('keeps the exact end tick and never rounds away a real gap or a longer life', () => {
    const p = { start: 2, end: 2.05, duration: 12, life: 4.15 }
    const fixed = { ...basic(), birthTick: 123 }
    expect(validMeshTimeline(fixed, p)).toBe(true)
    expect(validMeshTimeline(fixed, { ...p, duration: 2.05 })).toBe(true)
    expect(validMeshTimeline(fixed, { ...p, end: 2.05 - 2 ** -51 })).toBe(false)
    expect(validMeshTimeline(fixed, { ...p, start: 2.05, end: 3 })).toBe(false)
    expect(validMeshTimeline({ ...basic(), birthTick: 124 }, p)).toBe(false)
    expect(createParticleBirthClock(p, fixed)((123 + 249) / 60)).toBeNull()
    expect(createParticleBirthClock({ ...p, life: 4.15 + 2 ** -50 }, fixed)((123 + 249) / 60)).not.toBeNull()
    const shorter = createParticleBirthClock({ ...p, start: 2.05 - 2 ** -51 }, basic())
    expect(shorter(2.05)?.age).toBe(0)
  })

  it('resets strictly after the last tick and waits for the entire loop gap', () => {
    const layer = { start: 0, end: 2.05, life: .1, duration: 14 }
    const clock = createParticleBirthClock(layer, { ...basic(), loop: { gap: 2.05, finish: 14 } })
    for (const start of [124, 371, 618]) {
      expect(clock((start + 123) / 60)).toBeNull()
      expect(clock((start + 124) / 60)?.age).toBe(0)
    }
  })

  it('preserves long constant lifetimes, finite births and the first strict start tick', () => {
    const clock = createParticleBirthClock({ ...row, life: 10000, duration: 100000 }, basic())
    expect(clock(.1)).toBeNull()
    expect(clock(7 / 60)?.age).toBe(0)
    expect(clock(9999)?.age).toBeCloseTo(9999 - 7 / 60)
    expect(clock(10001)).toBeNull()
    const single = createParticleBirthClock({ ...row, life: .1 }, { ...basic(), birthTick: 12 })
    expect(single(.15)).toBeNull()
    expect(single(.2)?.age).toBe(0)
    expect(single(.31)).toBeNull()
    const long = createParticleBirthClock({ start: 0, end: 1e6, duration: 1e6, life: .25 }, basic())
    expect(long(900000)?.index).toBe(3599999)
  })

  it('bounds history and rejects incomplete or contradictory inputs', () => {
    const m = basic()
    expect(validMeshTimeline(m, row)).toBe(true)
    for (const bad of [{ seed: -1 }, { lifeSpread: -1 }, { birthTick: 6 }, { birthTick: 25 },
      { size: { base: [1] } }, { facing: [] }, { color: [one] }, { randomSpin: 1 }, { loop: null },
      { loop: { gap: 0, finish: 12 }, birthTick: 8 }, { box: [0] }, { noise: { base: [1, NaN, 2] } }]) {
      expect(validMeshTimeline({ ...m, ...bad } as MeshTimeline, row)).toBe(false)
    }
    expect(validMeshTimeline({ ...m, lifeSpread: .1 }, { ...row, end: 1e6, duration: 1e6 })).toBe(false)
  })
})

it('sums the same per-tick UV velocity for holds, coincident changes and cubic segments', () => {
  const speed: AlphaSegments = { keys: [[.1, -1, 3, 2], [.25, 1, 0, 0], [.25, 4, 0, 0], [.8, 1, 1, 2]],
    hold: [0, 0, 1, 0] }
  for (const curve of [one, ramp, speed]) {
    for (const life of [.318, 1, 7, 16.25]) {
      let sum = 0
      for (let i = 0; i < life * 60; i++) {
        const dt = Math.min(.4, life * 60 - i)
        const next = curveValue(curve, Math.min(1, (i + 1) / (life * 60)))
        expect(integratedParticleTime(curve, (i + dt) / 60, life)).toBeCloseTo((sum + dt * next) / 60, 8)
        sum += next
      }
    }
  }
})

it('drives the color and depth passes from one clock and resets noise, pose, color and mask on rewind', async () => {
  const scene = new THREE.Scene()
  const motion: MeshTimeline = {
    ...basic(), loop: { gap: 1, finish: 7 }, lifeSpread: .1,
    size: { base: [1, 1, 1], spread: [2, 2, 2] }, spin: { base: [.5, 0, 0] },
    noise: { base: [2, 1, -2], curves: [ramp, one, one] }, box: new THREE.Matrix3().toArray(),
    uvScrollSpeed: { base: [1, 2] }, maskUvScrollSpeed: { base: [-1, 1], curves: [one, ramp] },
  }
  const entry = {
    ...row, name: 'clock', mesh: 1, texture: 2, matrix: new THREE.Matrix4().toArray(), rect: [0, 0, 1, 1],
    color: [1, 1, 1], blend: 'rgb-add', alphaRamp: [[0, 1, 0, 0]], alphaSteps: 0,
    single: true, rate: 1, offset: 2, playOnce: false, prewarm: .05, softDepthSlope: 1, ignoreWorldScale: true,
    noise: { texture: 3, rect: [0, 0, 1, 1], speed: [1, -2], strength: 2 }, backSide: true,
    mask: { texture: 4, frames: [[0, 0, 1, 1]] }, motion, repeatCount: 2,
  }
  scene.userData.ambientMeshParticles = [entry, { ...entry, single: false }, { ...entry, doubleSided: true },
    { ...entry, motion: { ...motion, schema: 3 } }, { ...entry, noise: undefined }, { ...entry, mask: undefined }]
  const dependency = async (kind: string) => kind === 'mesh' ? new THREE.Mesh(new THREE.PlaneGeometry()) : new THREE.Texture()
  const { group, materials } = await buildAttachmentMeshParticles({ scene, parser: { getDependency: dependency } as never })
  expect(materials).toHaveLength(1)
  const mat = materials[0], mesh = group.children[0] as THREE.Mesh
  expect(mat.side).toBe(THREE.BackSide)
  expect(mat.blendDst).toBe(THREE.OneFactor)
  const u = mat.uniforms
  function at(t: number) {
    u.uTime.value = t + entry.offset - entry.prewarm
    const active = isSoftParticleActive(mat)
    mesh.onBeforeRender({} as THREE.WebGLRenderer, scene, new THREE.Camera(), mesh.geometry, mat, group)
    return { active, age: u.uMeshTimeline.value.x, life: u.uMeshTimeline.value.y, color: u.uColor.value.toArray(),
      noise: u.uNoiseOffset.value.toArray(), strength: u.uNoiseStrength.value, uv: u.uUvMotion.value.toArray(),
      pos: u.uMotionDisplacement.value.toArray(), pose: u.uMotionBasis.value.toArray() }
  }
  const first = at(.31)
  expect(first.active).toBe(true)
  expect(first.age).toBeCloseTo(.31 - 7 / 60)
  expect(first.uv[2]).toBeCloseTo(-first.age)
  expect(first.noise[0]).toBeCloseTo(1 + first.age)
  expect(first.strength).toBeCloseTo(2 * first.color[1])
  expect(at(.9)).toMatchObject({ active: false, age: -1 })
  const next = at(1.62)
  expect(next.active).toBe(true)
  expect(next.pos).not.toEqual(first.pos)
  expect(next.life).not.toBe(first.life)
  expect(at(40.31).active).toBe(false)
  expect(at(.31)).toEqual(first)
  expect(at(.31)).toEqual(first)
  disposeObject3D(group)
})
