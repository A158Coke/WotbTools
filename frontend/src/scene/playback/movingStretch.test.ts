import { expect, it } from 'vitest'
import * as THREE from 'three'
import { buildParticleGeometry, particleCycle, type AmbientParticles } from './ambientParticles.js'
import { particlesEntry } from './ambientParticleSchema.js'
import { makeParticleMaterial } from './ambientParticleShaders.js'

function fixture(): AmbientParticles {
  return {
    texture: 0, shape: 'rect', position: [0, 40, 0], rectSize: [.03, 0, 0],
    frames: [[0, 0, 1, 1, 0, 0, 1, 1]], count: 2, countVariation: 0, life: 2.5, lifeVariation: .6,
    radius: 0, innerRadius: 0, angleBase: 0, angleVariation: 0, range: 0, speed: .0001,
    speedVariation: 0, size: [.36, .48], sizeVariation: [0, 0], rotation: 0, rotationVariation: 0, spin: 0,
    blend: 'additive', color: [1, 1, 1], alpha: 1, alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
    duration: 10000, offset: 0, ignoreWorldScale: true, socketStretch: true,
    stretchVelocity: [1, 0], clearOnRestart: true, birthWindow: [0, 10000],
  }
}

it('keeps the live joint center, unscaled particle speed and bounded clearing ring', () => {
  const p = fixture()
  expect(particlesEntry(p)).toBe(true)
  const { geometry, instances } = buildParticleGeometry(p)
  const cycle = particleCycle(p, instances)
  const texture = new THREE.Texture()
  const material = makeParticleMaterial(p, texture, cycle)
  const legacy = makeParticleMaterial({ ...p, socketStretch: undefined }, texture, cycle)
  try {
    expect(instances).toBe(7)
    expect(cycle).toBe(3.5)
    expect(material.defines).toMatchObject({ SOCKET_STRETCH: 1, IGNORE_WORLD_SCALE: 1, STRETCH_VELOCITY: 1 })
    expect(legacy.defines.SOCKET_STRETCH).toBe(0)
    expect(material.uniforms.uAuthoredBirths.value).toBe(1)
    expect(material.uniforms.uMapSingleCycle.value).toBe(0)
    const state = geometry.getAttribute('aState'), motion = geometry.getAttribute('aMotion')
    expect(motion.getW(0)).toBe(Math.fround(p.speed))
    const phase = (time: number) => time % material.uniforms.uDuration.value
    for (const [time, active] of [[.499, 0], [.5, 1], [9999.75, 1], [10000, 0], [10000.5, 1], [.499, 0]]) {
      const started = Array.from({ length: instances }, (_, i) => phase(time) >= state.getX(i))
      expect(Number(started.some(Boolean))).toBe(active)
    }
  } finally {
    for (const m of [material, legacy]) {
      m.uniforms.uFrameRects.value.dispose()
      m.dispose()
    }
    geometry.dispose()
    texture.dispose()
  }
})

it('rejects moving stretches without a complete unscaled clock and physical direction', () => {
  const p = fixture()
  for (const change of [
    { socketStretch: false }, { ignoreWorldScale: false }, { clearOnRestart: undefined },
    { speed: Number.MAX_VALUE }, { stretchVelocity: [1, -1] }, { stretchVelocity: [0, 1] },
    { speed: 0 }, { speed: 2 ** -24 }, { speedVariation: .1 }, { count: 7 }, { countVariation: .1 },
    { offset: .5 }, { birthWindow: [0, 1] }, { prewarm: 10 }, { repeatCount: 1 }, { shape: 'point' },
    { emitterOffset: [0, 0, 0] }, { velocityOverLife: [[0, 1]] }, { stretchVelocity: undefined },
    { constantForces: [{ mode: 1, power: [1, 1, 1], window: [0, 1] }] },
  ]) expect(particlesEntry({ ...p, ...change }), JSON.stringify(change)).toBe(false)
})
