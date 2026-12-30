import * as THREE from 'three'
import { verifyJointBurst } from './browser-fixtures/attachment-joint-burst.js'
import { verifySparseMesh } from './browser-fixtures/attachment-sparse-mesh.js'
import { verifyDetachedMesh } from './browser-fixtures/attachment-detached-mesh.js'
import { verifyDetachedBurst } from './browser-fixtures/attachment-detached-burst.js'
import { verifyPointGravity } from './shader-check-point-gravity.js'
import { buildParticleGeometry } from '../src/scene/playback/ambientParticles.js'
import { applyMapEffects } from '../src/scene/playback/mapEffectClock.js'
import { particlesEntry } from '../src/scene/playback/ambientParticleSchema.js'
import { makeParticleMaterial } from '../src/scene/playback/ambientParticleShaders.js'
import { bindGarageParticleFog } from '../src/scene/tankViewer/garageParticleFog.js'

function image(data, wrap, width = 2) {
  const texture = new THREE.DataTexture(new Uint8Array(data), width, 2)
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

const base = {
  texture: 0, position: [0, 0, 0], radius: 0, innerRadius: 0, angleBase: 0, angleVariation: 0,
  color: [1, 1, 1], alpha: 1, size: [2, 2], sizeVariation: [0, 0],
  lifeVariation: 0, offset: 0, alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
  rotation: 0, rotationVariation: 0, spin: 0, speed: 0, speedVariation: 0, range: 0,
  countVariation: 0, prewarm: 5, clearOnRestart: true, softDepthSlope: 4, environmentFog: true,
}

function release(geometry, material) {
  geometry.dispose()
  material.uniforms.uFrameRects.value.dispose()
  material.dispose()
}

function makeLayer(row, albedo, auxiliary, surface) {
  if (!particlesEntry(row)) throw new Error('Invalid rate particle fixture ' + JSON.stringify(row))
  const { geometry } = buildParticleGeometry(row)
  const material = makeParticleMaterial(row, albedo, geometry.instanceCount / row.count, undefined, auxiliary)
  const scene = new THREE.Scene().add(new THREE.Mesh(geometry, material))
  scene.background = new THREE.Color(0)
  const fog = bindGarageParticleFog([material])
  if (!fog || fog.partial) {
    release(geometry, material)
    throw new Error('Missing particle fog')
  }
  fog.apply({ mode: 'linear', start: 0, end: 1, limit: .25, color: [0, 0, 1] })
  material.uniforms.uSoftDepth.value = surface
  material.uniforms.uSoftDepthClip.value.set(1, 7)
  material.uniforms.uSoftDepthSize.value.set(16, 16)
  return { geometry, material, scene }
}

// A single particle can be alive at a time. At 13/s the first three births
// land on steps 5, 10, 14. Step 180 finishes the old period. The next step
// sees the last 30 Hz warmup birth again. Rows give step, age in steps and
// optional warmup marker. An absent age means the preceding slot is dead.
const noiseTimes = [
  [0, 0, true], [1, 1, true], [4], [5, 0], [6, 1], [8, 3], [9], [10, 0],
  [13, 3], [14, 0], [15, 1], [175], [180, 0], [181, 1, true], [185, 0], [15, 1],
]

// These two ramps are the analytical result of bilinear filtering the
// checkerboard and the color atlas. Coordinates span the entire atlas.
function noiseExpected(x, y, frame, steps, warm, noise) {
  if (steps === undefined) return [0, 0, 0]
  const clock = 1 + (steps + (warm ? 2 : 1)) / 60
  const u = (frame + (x + .5) / 16) / 8, v = 1 - (y + .5) / 16
  const triangle = t => Math.abs(t - 2 * Math.round(t / 2))
  const a = triangle((u + clock * noise.scroll[0]) * 8 - .5)
  const b = triangle((v + clock * noise.scroll[1]) * 2 - .5)
  const shift = (2 * (a + b - 2 * a * b) - 1) * noise.scale
  const col = Math.min(7, Math.max(0, (u + shift) * 8 - .5))
  const row = Math.min(1, Math.max(0, (v + shift) * 2 - .5))
  const t = steps * 16 / 60
  const erosion = 1.2 - .5 * t - .8 * t ** 2 + .2 * t ** 3
  const byte = Math.floor(255 * Math.min(1, Math.max(0, erosion)))
  const alpha = Math.max(0, 104 + 15 * col + 46 * row - (255 - byte))
  const coverage = alpha / 255 * (1 - Math.exp(-1))
  return [(16 + 32 * col) * .75, (24 + 208 * row) * .75, 192 * .75 + 255 * .25].map(c => c * coverage)
}

function verifyNoise(renderer, target, camera, surface) {
  const colors = [], checker = []
  for (let j = 0; j < 2; j++) {
    for (let i = 0; i < 8; i++) {
      colors.push(16 + 32 * i, 24 + 208 * j, 192, 104 + 15 * i + 46 * j)
      checker.push(((i + j) % 2) * 255, 17, 32, 255)
    }
  }
  const albedo = image(colors, THREE.ClampToEdgeWrapping, 8)
  const noiseMap = image(checker, THREE.RepeatWrapping, 8)
  const noise = {
    texture: 1, scale: .3, scroll: [.625, -.375],
    erosion: { keys: [[0, 1.2, -.5, -1.5], [1, .1, 0, 0]], hold: [0, 0] },
  }
  const row = {
    ...base, noise, shape: 'disc', blend: 'alpha', count: 13, life: 1 / 16, randomFrameOnStart: true,
    frames: Array.from({ length: 8 }, (_, i) => [i / 8, 0, 1 / 8, 1, 0, 0, 1, 1]),
    duration: 8, birthWindow: [0, 8], constantForces: [{ mode: 1, power: [1, 1, 1], window: [0, 8] }],
  }
  const pixel = new Uint8Array(4)
  let samples = 0
  try {
    const { geometry, material, scene } = makeLayer(row, albedo, noiseMap, surface)
    try {
      // Supply known draws to isolate frame selection in the fragment shader.
      const frames = geometry.getAttribute('aFrame')
      for (const frame of [0, 1, 7]) {
        frames.array.fill(frame)
        frames.needsUpdate = true
        for (const [tick, steps, warm] of noiseTimes) {
          applyMapEffects({ sceneSeconds: tick / 60, battleSeconds: -1 }, [material], undefined, null)
          renderer.render(scene, camera)
          for (const [x, y] of [[0, 0], [3, 5], [6, 12], [10, 8], [12, 14], [15, 3]]) {
            renderer.readRenderTargetPixels(target, x, y, 1, 1, pixel)
            const rgb = noiseExpected(x, y, frame, steps, warm, noise)
            if (rgb.some((v, i) => Math.abs(pixel[i] - v) > 2)) {
              throw new Error('Noise mismatch ' + JSON.stringify({ frame, tick, x, y, rgb, pixel: [...pixel] }))
            }
            samples++
          }
        }
      }
      // At half-life the curve is .775. Read alpha before blending and
      // depth attenuation: the native byte is 197, rounding would give 198.
      for (let i = 3; i < albedo.image.data.length; i += 4) albedo.image.data[i] = 255
      albedo.needsUpdate = true
      material.blending = THREE.NoBlending
      material.uniforms.uSoftDepthSize.value.set(0, 0)
      applyMapEffects({ sceneSeconds: 1 / 32, battleSeconds: -1 }, [material], undefined, null)
      renderer.render(scene, camera)
      renderer.readRenderTargetPixels(target, 8, 8, 1, 1, pixel)
      if (pixel[3] !== 197) throw new Error('Noise erosion byte ' + pixel[3])
      samples++
    } finally {
      release(geometry, material)
    }

    // White texels with alpha 128 let the blue channel count live particles.
    albedo.image.data.fill(255)
    for (let i = 3; i < albedo.image.data.length; i += 4) albedo.image.data[i] = 128
    albedo.needsUpdate = true
    const opaque = { ...noise, erosion: { keys: [[0, 1, 0, 0]], hold: [0] } }
    for (const [count, life, prewarm, checks] of [
      // At 13/s the births on steps 10 and 14 overlap even though 13 * .075 < 1.
      [13, .075, 5, [[0, 192], [1, 128], [10, 128], [13, 128], [14, 192], [15, 128], [180, 192], [181, 128], [14, 192]]],
      // At 4/s the last warmup births are at -14 and 0. Step 15 adds a
      // third before step 16 retires the first. Repeat across a restart.
      [4, .5, 5, [[0, 192], [14, 192], [15, 224], [16, 192], [195, 224], [15, 224]]],
      // Warmup exactly fills four slots. The fifth must start empty.
      [4, 1, 1, [[0, 240], [14, 240], [15, 248], [16, 240], [0, 240]]],
    ]) {
      const overlap = { ...row, count, life, prewarm, noise: opaque }
      const layer = makeLayer(overlap, albedo, noiseMap, surface)
      try {
        layer.material.uniforms.uSoftDepthSize.value.set(0, 0)
        for (const [tick, blue] of checks) {
          applyMapEffects({ sceneSeconds: tick / 60, battleSeconds: -1 }, [layer.material], undefined, null)
          renderer.render(layer.scene, camera)
          renderer.readRenderTargetPixels(target, 8, 8, 1, 1, pixel)
          if (pixel[2] !== blue) throw new Error('Noise overlap ' + JSON.stringify({ count, life, tick, blue, actual: pixel[2] }))
          samples++
        }
      } finally {
        release(layer.geometry, layer.material)
      }
    }
  } finally {
    albedo.dispose()
    noiseMap.dispose()
  }
  return samples
}

export async function verifyRateFlow(renderer) {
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
    samples += await verifyPointGravity(renderer)
    samples += await verifyDetachedBurst(renderer)
    samples += await verifyDetachedMesh(renderer)
    samples += await verifySparseMesh(renderer)
    samples += await verifyJointBurst(renderer)
    samples += verifyNoise(renderer, target, camera, surface)
    for (const [blend, strength] of [['alpha', 1.5], ['additive', .6]]) {
      const flow = { texture: 1, speed: 1.25, strength }
      const row = {
        ...base, blend, flow, shape: 'rect', rectSize: [0, 0, 0], frames: [[0, 0, 1, 1, 0, 0, 1, 1]],
        count: 1, life: 1, duration: 10000, birthWindow: [0, 10000],
        constantForces: [{ mode: 2, power: [-1e-5, 0, 0], window: [0, 10000] }],
      }
      const { geometry, material, scene } = makeLayer(row, albedo, flowMap, surface)
      try {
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
        release(geometry, material)
      }
    }
  } finally {
    renderer.setRenderTarget(previous)
    for (const item of [albedo, flowMap, surface, target]) item.dispose()
  }
  return samples
}
