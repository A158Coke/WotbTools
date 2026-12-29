import * as THREE from 'three'
import { buildParticleGeometry } from '../src/scene/playback/ambientParticles.js'
import { applyMapEffects } from '../src/scene/playback/mapEffectClock.js'
import { particlesEntry } from '../src/scene/playback/ambientParticleSchema.js'
import { makeParticleMaterial } from '../src/scene/playback/ambientParticleShaders.js'
import { bindGarageParticleFog } from '../src/scene/tankViewer/garageParticleFog.js'

function image(data, wrap) {
  const texture = new THREE.DataTexture(new Uint8Array(data), 2, 2)
  texture.wrapS = texture.wrapT = wrap
  texture.minFilter = texture.magFilter = THREE.LinearFilter
  texture.needsUpdate = true
  return texture
}

// Closed forms for the two linear 2x2 test ramps. The repeated flow map
// folds back across its edge texels. Only the displaced color reads clamp.
function expected(x, y, age, flow, blend) {
  const u = (x + .5) / 16, v = 1 - (y + .5) / 16
  const direction = t => t < .25 ? -4 * t : 1 - 4 * Math.abs(t - .75)
  const clamp = t => Math.max(0, Math.min(1, 2 * t - .5))
  function read(offset) {
    const a = clamp(u + direction(u) * offset)
    const b = clamp(v - direction(v) * offset)
    return [255 * a, 255 * b, 64, 64 + 128 * a + 32 * b]
  }
  // Each half-cycle interpolates between a forward and a backward read.
  const fraction = (age * flow.speed * 2) % 1
  const forward = read(.5 * fraction * flow.strength)
  const backward = read(.5 * (fraction - 1) * flow.strength)
  const [r, g, b, opacity] = forward.map((value, i) => value + fraction * (backward[i] - value))
  const coverage = opacity / 255 * (1 - Math.exp(-1))
  return [r * .75, g * .75, b * .75 + (blend === 'alpha' ? 255 * .25 : 0)].map(value => value * coverage)
}

export function verifyRateFlow(renderer) {
  const previous = renderer.getRenderTarget()
  const target = new THREE.WebGLRenderTarget(16, 16)
  const pixel = new Uint8Array(4)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 7)
  camera.position.z = 4
  const albedo = image([0, 0, 64, 64, 255, 0, 64, 192, 0, 255, 64, 96, 255, 255, 64, 224], THREE.ClampToEdgeWrapping)
  const flowMap = image([0, 255, 0, 255, 255, 255, 0, 255, 0, 0, 0, 255, 255, 0, 0, 255], THREE.RepeatWrapping)
  // A surface at 4.5 is half a unit behind the billboard in either depth convention.
  const depth = renderer.capabilities.logarithmicDepthBuffer ? Math.log2(5.5) / 3 : 7 * 3.5 / (4.5 * 6)
  const surface = new THREE.DataTexture(new Float32Array([depth]), 1, 1, THREE.RedFormat, THREE.FloatType)
  surface.needsUpdate = true
  let samples = 0
  try {
    renderer.setRenderTarget(target)
    for (const [blend, strength] of [['alpha', 1.5], ['additive', .6]]) {
      const flow = { texture: 1, speed: 1.25, strength }
      const row = {
        blend, flow, shape: 'rect', rectSize: [0, 0, 0], texture: 0, frames: [[0, 0, 1, 1, 0, 0, 1, 1]],
        position: [0, 0, 0], radius: 0, innerRadius: 0, angleBase: 0, angleVariation: 0,
        color: [1, 1, 1], alpha: 1, size: [2, 2], sizeVariation: [0, 0],
        life: 1, lifeVariation: 0, duration: 10000, offset: 0, alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
        rotation: 0, rotationVariation: 0, spin: 0, speed: 0, speedVariation: 0, range: 0,
        count: 1, countVariation: 0, prewarm: 5, clearOnRestart: true, birthWindow: [0, 10000],
        constantForces: [{ mode: 2, power: [-1e-5, 0, 0], window: [0, 10000] }],
        softDepthSlope: 4, environmentFog: true,
      }
      if (!particlesEntry(row)) throw new Error('Invalid flow fixture ' + blend)
      const { geometry } = buildParticleGeometry(row)
      const material = makeParticleMaterial(row, albedo, 1, undefined, flowMap)
      try {
        const scene = new THREE.Scene().add(new THREE.Mesh(geometry, material))
        scene.background = new THREE.Color(0)
        const fog = bindGarageParticleFog([material])
        if (!fog || fog.partial) throw new Error('Missing particle flow fog')
        fog.apply({ mode: 'linear', start: 0, end: 1, limit: .25, color: [0, 0, 1] })
        material.uniforms.uSoftDepth.value = surface
        material.uniforms.uSoftDepthClip.value.set(1, 7)
        material.uniforms.uSoftDepthSize.value.set(16, 16)
        // Subpixel gravity (<0.0001 px) isolates texture reads across
        // a half-phase transition, a full period, a new birth and a rewind.
        for (const tick of [0, 6, 12, 21, 24, 36, 48, 60, 72, 12]) {
          const age = (tick % 60) / 60
          applyMapEffects({ sceneSeconds: 20 + tick / 60, battleSeconds: -1 }, [material], undefined, null)
          renderer.render(scene, camera)
          for (const [x, y] of [[0, 5], [3, 12], [6, 9], [10, 11], [12, 1], [15, 13]]) {
            renderer.readRenderTargetPixels(target, x, y, 1, 1, pixel)
            const rgb = expected(x, y, age, flow, blend)
            if (rgb.some((v, i) => Math.abs(pixel[i] - v) > 2)) {
              throw new Error('Rate flow mismatch ' + JSON.stringify({ blend, age, x, y, rgb, pixel: [...pixel] }))
            }
            samples++
          }
        }
      } finally {
        geometry.dispose()
        material.uniforms.uFrameRects.value.dispose()
        material.dispose()
      }
    }
  } finally {
    renderer.setRenderTarget(previous)
    for (const item of [albedo, flowMap, surface, target]) item.dispose()
  }
  return samples
}
