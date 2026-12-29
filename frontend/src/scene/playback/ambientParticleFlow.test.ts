import * as THREE from 'three'
import { bindFlowClock } from './attachmentFlowRate.js'
import { particlesEntry } from './ambientParticleSchema.js'
import { applyMapEffects } from './mapEffectClock.js'
import { expect, it, vi } from 'vitest'
import { disposeObject3D } from '../materialDispose.js'
import { buildAmbientParticles, type AmbientParticles } from './ambientParticles.js'
import { makeParticleMaterial } from './ambientParticleShaders.js'

function layer(additive = false): AmbientParticles {
  return {
    shape: 'rect', position: [0, 0, 0], rectSize: [.5, .35, .05], radius: 0, innerRadius: 0,
    texture: 2, frames: [[0, 0, 1, 1, 0, 0, 1, 1]], flow: { texture: 3, speed: .1, strength: additive ? .6 : 1.5 },
    blend: additive ? 'additive' : 'alpha', environmentFog: true, softDepthSlope: 99,
    count: additive ? 15 : 30, countVariation: 0, life: additive ? .7 : 1, lifeVariation: additive ? .4 : .5,
    duration: 10000, offset: 0, prewarm: 5, clearOnRestart: true, birthWindow: [0, 10000],
    constantForces: [{ mode: 2, power: [-.05, 0, 0], window: [0, 10000] }],
    angleBase: 0, angleVariation: 2 * Math.PI, range: Math.PI, speed: additive ? 0 : .03, speedVariation: 0,
    size: [.3, .3], sizeVariation: [.3, .3], rotation: 0, rotationVariation: -2 * Math.PI, spin: 0,
    color: additive ? [241 / 255, 21 / 255, 21 / 255] : [0, 0, 0], alpha: 1,
    alphaOverLife: [[0, 1], [1, 0]], sizeOverLife: [[0, 0], [1, 1]],
  }
}

it('only accepts a complete, untrimmed, constant gravity flow layer', () => {
  const base = layer()
  expect(particlesEntry(base)).toBe(true)
  for (const change of [
    { texture: -1 }, { flow: null }, { flow: { ...base.flow, texture: 2 } },
    { flow: { ...base.flow, strength: Infinity } }, { flow: { texture: 3 } },
    { frames: [[0, 0, 1, 1, .5, 0, 1, 1]] }, { frames: [...base.frames, ...base.frames] },
    { blendFrames: true }, { frameFPS: 1 }, { orientation: 2 }, { velocityOverLife: [[0, 1]] },
    { prewarm: 0 }, { prewarm: 1 }, { prewarm: 5.01 }, { prewarm: base.duration },
    { countVariation: 1 }, { count: 18 }, { count: 2.5 }, { clearOnRestart: undefined },
    { birthWindow: undefined, spawnWindow: [0, 1] }, { birthWindow: [0, 4] }, { repeatCount: 1 },
    { constantForces: [] }, { constantForces: [{ ...base.constantForces![0], mode: 1 }] },
    { constantForces: [{ ...base.constantForces![0], window: [0, 15] }] },
    { constantForces: [{ ...base.constantForces![0], power: [0, 1, 0] }] },
    { effectCues: { schema: 1, keys: [[0, true], [1, false]] } },
  ]) expect(particlesEntry({ ...base, ...change }), JSON.stringify(change)).toBe(false)
})

it.each([30, 15])('replays %i/s births, preserving both sides of a clearing restart', count => {
  const row = layer(count === 15)
  const material = new THREE.ShaderMaterial()
  material.uniforms.uTime = { value: 0 }
  bindFlowClock(material, row)
  const sample = (time: number) => {
    applyMapEffects({ sceneSeconds: time, battleSeconds: -1 }, [material], undefined, null)
    const { x, y, z, w } = material.uniforms.uFlowClock.value
    expect(z).toBe(count)
    expect(w).toBe(count === 30 ? 45 : 17)
    expect(y).toBeGreaterThanOrEqual(0)
    return [x, y]
  }
  const warm = count * 5
  expect(sample(0)).toEqual([warm, 0])
  const before = (time: number) => {
    const value = new Float64Array([time])
    new BigUint64Array(value.buffer)[0]--
    return value[0]
  }
  for (const start of [0, 9995, 19990, 9995, 0]) {
    if (start > 0) {
      expect(sample(before(start))[0]).toBe(count * 10000 - 1)
      expect(sample(start)).toEqual([count * 10000, 0])
      expect(sample(start + 1 / 60)[0]).toBe(warm)
    }
    for (const n of [1, 23, 200, 22, 23]) {
      const at = start + n / count
      expect(sample(before(at))[0]).toBe(warm + n - 1)
      expect(sample(at)).toEqual([warm + n, 0])
    }
  }
  material.dispose()
})

function sampler(wrap: THREE.Wrapping) {
  const texture = new THREE.Texture()
  texture.wrapS = texture.wrapT = wrap
  texture.minFilter = texture.magFilter = THREE.LinearFilter
  return texture
}

it('shares both parsed textures but keeps layer-local flow, fog and soft-depth parameters', async () => {
  const scene = new THREE.Scene()
  scene.userData.ambientParticles = [layer(), layer(true)]
  const sprite = sampler(THREE.ClampToEdgeWrapping), flow = sampler(THREE.RepeatWrapping)
  const getDependency = vi.fn(async (_kind: string, index: number) => index === 2 ? sprite : flow)
  const release = vi.fn()
  flow.addEventListener('dispose', release)
  sprite.addEventListener('dispose', release)
  const built = await buildAmbientParticles({ scene, parser: { getDependency } })
  scene.add(built.group)
  try {
    expect(built.builtEntries).toBe(2)
    expect(getDependency.mock.calls).toEqual([['texture', 2], ['texture', 3]])
    for (const [i, material] of built.materials.entries()) {
      expect(material.defines).toMatchObject({ RATE_FLOW: 1, SOFT_PARTICLES: 1 })
      expect(material.uniforms.uSprite.value).toBe(sprite)
      expect(material.uniforms.uFlow.value).toBe(flow)
      expect(material.uniforms.uFlowRateAndStrength.value.toArray()).toEqual([.1, i === 0 ? 1.5 : .6])
      expect(material.userData.environmentFog).toBe(true)
      expect(material.uniforms.uSoftDepthSlope.value).toBe(99)
    }
    const [a, b] = built.materials
    a.uniforms.uTime.value = 3
    expect(b.uniforms.uTime.value).toBe(0)
  } finally {
    disposeObject3D(scene)
  }
  expect(release).toHaveBeenCalledTimes(2)
})

it.each(['absent', 'rejected', 'wrong sampler'] as const)('omits only the flow layer if the second texture is %s', async mode => {
  const scene = new THREE.Scene()
  const plain = { ...layer(), flow: undefined, prewarm: undefined, clearOnRestart: undefined, birthWindow: undefined }
  scene.userData.ambientParticles = [layer(), plain]
  const sprite = sampler(THREE.ClampToEdgeWrapping)
  const built = await buildAmbientParticles({ scene, parser: {
    async getDependency(_, index) {
      if (index === 2) return sprite
      if (mode === 'rejected') throw new Error('Image failed')
      return mode === 'absent' ? null : sampler(THREE.ClampToEdgeWrapping)
    },
  } })
  scene.add(built.group)
  try {
    expect(built.builtEntries).toBe(1)
    expect(built.materials[0].defines.RATE_FLOW).toBe(0)
    expect(built.materials[0].uniforms.uFlow).toBeUndefined()
    expect(built.materials[0].uniforms.uSprite.value).toBe(sprite)
  } finally {
    disposeObject3D(scene)
  }
})

it('releases the prefetched flow map when the source color is missing', async () => {
  const scene = new THREE.Scene()
  scene.userData.ambientParticles = [layer()]
  const flow = sampler(THREE.RepeatWrapping)
  const released = vi.fn()
  flow.addEventListener('dispose', released)
  const built = await buildAmbientParticles({ scene, parser: {
    getDependency: async (_, index) => index === 3 ? flow : null,
  } })
  scene.add(built.group)
  disposeObject3D(scene)
  expect(built.group.children).toHaveLength(0)
  expect(released).toHaveBeenCalledOnce()
})

it('rejects incompatible color or filter settings without mutating shared textures', () => {
  const sprite = sampler(THREE.ClampToEdgeWrapping), flow = sampler(THREE.RepeatWrapping)
  try {
    const build = () => makeParticleMaterial(layer(), sprite, 1, undefined, flow)
    sprite.colorSpace = THREE.SRGBColorSpace
    expect(build).toThrow(/flow texture/)
    expect(sprite.colorSpace).toBe(THREE.SRGBColorSpace)
    sprite.colorSpace = THREE.NoColorSpace
    sprite.wrapT = THREE.RepeatWrapping
    expect(build).toThrow(/flow texture/)
    sprite.wrapT = THREE.ClampToEdgeWrapping
    flow.minFilter = THREE.NearestFilter
    expect(build).toThrow(/flow texture/)
    expect(flow.minFilter).toBe(THREE.NearestFilter)
  } finally {
    sprite.dispose()
    flow.dispose()
  }
})
