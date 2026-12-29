import * as THREE from 'three'
import { expect, it } from 'vitest'
import { buildAmbientParticles, buildParticleGeometry, type AmbientParticles } from './ambientParticles.js'
import { particlesEntry } from './ambientParticleSchema.js'
import { disposeObject3D } from '../materialDispose.js'
import { setupParticleEffects } from '../tankViewer/cosmeticParticles.js'

function row(): AmbientParticles {
  const finish = 6 / 60, duration = finish + .25
  const q = Math.SQRT1_2
  const poses = Array.from({ length: 6 }, (_, i) => [i + 1, 2, 3, 0, 0, 0, 1])
  poses[3] = [4, 2, 3, 0, 0, q, q]
  const zero = { keys: [[0, 0, 0, 0] as [number, number, number, number]], hold: [0] }
  return {
    shape: 'point', position: [0, 0, 0], texture: 0, frames: [[0, 0, .5, .5, 0, 0, 1, 1]],
    count: 60, countVariation: 0, life: .25, lifeVariation: 0, duration, offset: .5,
    radius: 0, innerRadius: 0, angleBase: 0, angleVariation: 0, range: 0, rotation: 0, rotationVariation: 0,
    speed: 2, speedVariation: 0, spin: 0, size: [.03, .03], sizeVariation: [0, 0],
    blend: 'additive', color: [1, 1, 1], alpha: 1, alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
    alphaSegments: { keys: [[0, 1, 0, 0]], hold: [0] }, velocityOverLife: [[0, 1]], stretchVelocity: [1, 0],
    birthWindow: [0, finish], repeatCount: 1, constantForces: [{ mode: 2, power: [9, 0, 0], window: [0, duration] }],
    detachedBurst: {
      schema: 1, finish, end: 2 / 60, gap: 0, poses, variation: [0, 0, 0],
      direction: [{ keys: [[0, 1, 0, 0], [.05, -2, 0, 0]], hold: [1, 0] }, zero, zero],
    },
  }
}

it('uses the pose and sign at group time, including the length before the socket rotation', () => {
  const p = row()
  expect(particlesEntry(p)).toBe(true)
  const { geometry } = buildParticleGeometry(p)
  try {
    const pose = geometry.getAttribute('aSpawn'), motion = geometry.getAttribute('aMotion')
    expect(geometry.instanceCount).toBe(4)
    expect([...geometry.getAttribute('aBurstStep').array]).toEqual([1, 0, 2, 0, 4, 0, 5, 0])
    expect([0, 1, 2, 3].map(i => pose.getX(i))).toEqual([1, 2, 4, 5])
    expect([0, 1, 2, 3].map(i => motion.getW(i))).toEqual([2, 2, 4, 4])
    expect(motion.getX(0)).toBeCloseTo(1)
    expect(motion.getY(2)).toBeCloseTo(-1)
    expect(motion.getX(3)).toBeCloseTo(-1)
  } finally { geometry.dispose() }
})

it('accepts a signed linear axis and handles both poles of the cone', () => {
  for (const sign of [-1, 1]) {
    const p = row(), d = p.detachedBurst!.direction
    d[0] = d[1]
    d[2] = { keys: [[0, sign, sign, sign], [1, 2 * sign, 0, 0]], hold: [0, 0] }
    expect(particlesEntry(p)).toBe(true)
    const { geometry } = buildParticleGeometry(p)
    const motion = geometry.getAttribute('aMotion')
    expect(motion.getZ(0)).toBe(sign)
    expect(motion.getW(2)).toBeCloseTo(2 * (1 + 4 / 60))
    geometry.dispose()
  }
})

it('preserves the transverse velocity of small nonaxial directions on both sides of the cone', () => {
  const speeds = (x: number, y: number, z: number) => {
    const p = row()
    p.speed = 1e6
    for (const [i, v] of [x, y, z].entries()) {
      p.detachedBurst!.direction[i] = { keys: [[0, v, 0, 0]], hold: [0] }
    }
    expect(particlesEntry(p)).toBe(true)
    const { geometry } = buildParticleGeometry(p)
    try {
      const motion = geometry.getAttribute('aMotion')
      const v = new THREE.Vector3().fromBufferAttribute(motion, 0).multiplyScalar(motion.getW(0))
      expect(v.x).toBeCloseTo(x * p.speed, 6)
      expect(v.y).toBeCloseTo(y * p.speed, 6)
      expect(v.z).toBeCloseTo(z * p.speed, 6)
    } finally { geometry.dispose() }
  }
  for (const sign of [-1, 1]) {
    speeds(.9e-6, 0, sign * 1.1e-6)
    speeds(-.5e-6, .7e-6, sign * 1.1e-6)
    // acos(z / length) rounds this to an exact pole even with a nonzero projection.
    speeds(.001e-6, -.005e-6, sign)
  }
})

function fixture() {
  const scene = new THREE.Group(), texture = new THREE.Texture()
  texture.minFilter = THREE.LinearFilter
  const parser = { getDependency: async () => texture }
  scene.userData.wotbDetachedRates = { schema: 1, layers: [row()] }
  return { scene, parser, texture }
}

it('skips child sockets, conflicting clocks, regular rows, variant maps and mismatched samplers', async () => {
  for (const key of ['wotbAttachmentRelayPeriod', 'wotbAttachmentParticleLoop', 'wotbAttachmentHideAt', 'gunEffectEnd']) {
    const source = fixture()
    source.scene.userData[key] = 1
    expect((await buildAmbientParticles(source)).materials).toHaveLength(0)
  }
  const source = fixture()
  expect((await buildAmbientParticles(source, null, { mapParticles: true })).materials).toHaveLength(0)
  expect((await buildAmbientParticles(source, null, { allowDetached: false })).materials).toHaveLength(0)
  const data = source.scene.userData
  data.ambientParticles = data.wotbDetachedRates.layers
  delete data.wotbDetachedRates
  expect((await buildAmbientParticles(source)).materials).toHaveLength(0)
  const wrong = fixture()
  wrong.texture.wrapT = THREE.RepeatWrapping
  expect((await buildAmbientParticles(wrong)).materials).toHaveLength(0)
  disposeObject3D(wrong.scene)

  const { scene, parser } = fixture()
  const child = new THREE.Bone()
  child.userData.wotbDetachedRates = structuredClone(scene.userData.wotbDetachedRates)
  scene.add(child)
  const fx = await setupParticleEffects(scene, parser as never)
  try {
    expect(fx?.partial).toBe(true)
    expect(fx?.roots).toHaveLength(1)
    expect(child.children).toHaveLength(0)
    const mesh = fx!.roots[0].children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
    const clock = mesh.material.uniforms.uBurstClock.value
    fx!.update(8)
    expect(clock.x).toBe(-1)
    fx!.update(8.6)
    expect(clock.x).toBe(5) // 8.6 - 8 is just below .6
    fx!.restart()
    fx!.update(8.6)
    expect(clock.x).toBe(-1)
  } finally { disposeObject3D(scene) }
})
