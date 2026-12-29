import * as THREE from 'three'
import { expect, it } from 'vitest'
import { particlesEntry } from './ambientParticleSchema.js'
import { buildAmbientParticles, type AmbientParticles } from './ambientParticles.js'
import { applyMapEffects } from './mapEffectClock.js'
import { disposeObject3D } from '../materialDispose.js'

function row(): AmbientParticles {
  return {
    shape: 'rect', position: [0, 0, .49], rectSize: [.55, .4, .1], radius: 0, innerRadius: 0, range: 0,
    texture: 1, frames: Array.from({ length: 15 }, (_, i) => [i / 16, 0, 1 / 16, 1, 0, 0, 1, 1]),
    color: [1, 1, 1], alpha: 1, blend: 'alpha', alphaOverLife: [[0, 1]], sizeOverLife: [[0, 0], [1, 1]],
    angleBase: 0, angleVariation: 2 * Math.PI, speed: 0, speedVariation: 0, rotation: .1, rotationVariation: .1,
    spin: 0, spinVariation: 0, randomSpinDirection: true, size: [.02, .02], sizeVariation: [.03, .03],
    prewarm: 2, offset: 0, count: 70, countVariation: 0, life: 1, lifeVariation: 1.5,
    loopFrames: false, frameFPS: 1, blendFrames: false, duration: 10000, birthWindow: [0, 10000],
    clearOnRestart: true, environmentFog: true,
    pointGravity: {
      center: [0, 1.58, .6], radius: .5, power: [.65, .6, .65], powerVariation: [3, 3, 5],
      spin: [.26, .43, .61], spinVariation: [.61, .43, .43],
      animation: { keys: [[0, 3.66, 0, 40.44], [1, 18.85, 0, 0]], hold: [0, 0] },
    },
  }
}

it('only admits the bounded, stationary, untrimmed and clearing point attraction variant', () => {
  const p = row()
  expect(particlesEntry(p)).toBe(true)
  for (const fields of [
    { pointGravity: undefined }, { speed: .1 }, { speedVariation: .01 }, { spin: .1 },
    { mapSingleCycle: true }, { count: 121 }, { count: 3.5 }, { countVariation: 1 },
    { repeatCount: 1 }, { prewarm: .25 }, { prewarm: 10000 }, { life: 2 }, { offset: -1 },
    { clearOnRestart: undefined }, { birthWindow: [0, 9999] }, { orientation: 8 },
    { frameFPS: 120 }, { randomFrameOnStart: true }, { frames: [[0, 0, .5, 1, 0, 0, .5, 1]] },
    { animSpeedOverLife: [[0, 1]] }, { noise: {} }, { flow: {} }, { shape: 'point' },
    { constantForces: [{ mode: 1, power: [1, 1, 1], window: [0, 10] }] },
  ]) expect(particlesEntry({ ...p, ...fields }), JSON.stringify(fields)).toBe(false)
  for (const setting of [
    { center: [0, .1] }, { power: [Infinity, 1, 2] }, { radius: -1 }, { powerVariation: [0, -1, 0] },
    { spinVariation: [1, 1, -2] }, { animation: { keys: [[0, 1, -8, 0], [1, 1, 0, 0]], hold: [0, 0] } },
  ]) expect(particlesEntry({ ...p, pointGravity: { ...p.pointGravity, ...setting } })).toBe(false)
})

async function build(p: AmbientParticles, wrap: THREE.Wrapping = THREE.ClampToEdgeWrapping) {
  const scene = new THREE.Scene(), texture = new THREE.Texture()
  scene.userData.ambientParticles = [p]
  texture.minFilter = THREE.LinearFilter
  texture.wrapS = texture.wrapT = wrap
  const built = await buildAmbientParticles({ scene, parser: { getDependency: async () => texture } })
  scene.add(built.group)
  return { scene, ...built }
}

it('keeps the target stable across updates and reconstructs all per-birth fields on a seek', async () => {
  const p = row(), a = await build(p), b = await build(p)
  function state(view: typeof a, time: number) {
    applyMapEffects({ sceneSeconds: time, battleSeconds: -1 }, view.materials, undefined, null)
    const { geometry } = view.group.children[0] as THREE.Mesh<THREE.InstancedBufferGeometry>
    const snapshots = new Map()
    const attr = (name: string) => geometry.getAttribute(name) as THREE.InstancedBufferAttribute
    for (let i = 0; i < geometry.instanceCount; i++) {
      const direction = new THREE.Vector3().fromBufferAttribute(attr('aPointTarget'), i)
      const spin = new THREE.Vector3().fromBufferAttribute(attr('aPointSpin'), i)
      expect(direction.length()).toBeCloseTo(1, 6)
      expect(spin.x * spin.y).toBeGreaterThanOrEqual(0)
      expect(spin.y * spin.z).toBeGreaterThanOrEqual(0)
      const index = attr('aPointStep').getW(i)
      snapshots.set(index, [direction, spin, attr('aState').getY(i), attr('aSpawn').getX(i)])
    }
    expect(snapshots.size).toBe(geometry.instanceCount)
    return snapshots
  }
  try {
    const first = state(a, 0), later = state(a, .25)
    expect(first.size).toBe(140)
    expect([...first.keys()].slice(0, 2)).toEqual([139, 138])
    for (const [id, value] of first) if (later.has(id)) expect(later.get(id)).toEqual(value)
    expect(state(b, .25)).toEqual(later)
    expect(state(a, 9998).has(699999)).toBe(true)
    expect(state(a, 9998.25)).toEqual(later)
    expect(state(a, 0)).toEqual(first)
    expect(state(b, .25)).toEqual(later)
  } finally {
    disposeObject3D(a.scene)
    disposeObject3D(b.scene)
  }
})

it('does not reuse a repeating atlas as a clamped sprite', async () => {
  const built = await build(row(), THREE.RepeatWrapping)
  expect(built.group.children).toHaveLength(0)
  disposeObject3D(built.scene)
})
