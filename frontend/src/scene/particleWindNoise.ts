import type { AlphaSegments } from './playback/attachmentAlphaCurve.js'
import * as THREE from 'three'
import { markSharedResource } from './materialDispose.js'

export const windNoiseSize = 59
const f32 = Math.fround
const lerp = THREE.MathUtils.lerp

// DAVA's two-octave noise. Steam 11.22.0 fills a 59 × 59 table at 0xf77e10.
function perlin(x: number, y: number, wrap: number) {
  const a = Math.floor(x), b = Math.floor(y), u = x - a, v = y - b
  const permute = (n: number) => (34 * n * n + n) % 289
  function dot(ix: number, iy: number, dx: number, dy: number) {
    const seed = f32(permute(permute(ix % wrap) + iy % wrap) / 41)
    const g = 2 * Math.abs(seed - Math.floor(seed)) - 1
    const gx = g - Math.floor(g + 0.5), gy = Math.abs(g) - 0.5
    return (gx * dx + gy * dy) * (1.792842914 - 0.853734721 * (gx * gx + gy * gy))
  }
  const s = u * u * (3 - 2 * u), t = v * v * (3 - 2 * v)
  return 2.3 * lerp(lerp(dot(a, b, u, v), dot(a + 1, b, u - 1, v), s),
    lerp(dot(a, b + 1, u, v - 1), dot(a + 1, b + 1, u - 1, v - 1), s), t)
}

const noiseGrid: THREE.Vector3[] = []

function windNoiseCell(i: number, column: number) {
  const index = (i % windNoiseSize) * windNoiseSize + column
  return noiseGrid[index] ??= new THREE.Vector3().fromArray(
    [[0, 0], [123.4, 129845.6], [-9519, 9051]].map(([ox, oy]) => {
      const x = f32(f32(ox) + f32((i % windNoiseSize) * f32(2 / (windNoiseSize - 1))))
      const y = f32(f32(oy) + f32(column * f32(2 / (windNoiseSize - 1))))
      return perlin(x, y, 8) + 0.5 * perlin(x, y, 16)
    }))
}

export function windNoise(age: number, frequency: number, seed: number, out: THREE.Vector3) {
  const column = seed % windNoiseSize
  const coord = age * frequency * windNoiseSize + column
  const row = Math.floor(coord)
  return out.copy(windNoiseCell(row, column)).lerp(windNoiseCell(row + 1, column), coord - row)
}

// x = particle phase column, y = successive samples of the engine noise.
// RGB carries the three noise axes used by the turbulence term.
let sharedWindNoiseTexture: THREE.DataTexture | null = null

export function makeWindNoiseTexture(): THREE.DataTexture {
  if (sharedWindNoiseTexture) return sharedWindNoiseTexture
  const values = new Float32Array(windNoiseSize * windNoiseSize * 4)
  for (let row = 0; row < windNoiseSize; row++) {
    for (let column = 0; column < windNoiseSize; column++) {
      const cell = windNoiseCell(row, column)
      const index = (row * windNoiseSize + column) * 4
      values[index] = cell.x
      values[index + 1] = cell.y
      values[index + 2] = cell.z
    }
  }
  const texture = new THREE.DataTexture(values, windNoiseSize, windNoiseSize, THREE.RGBAFormat, THREE.FloatType)
  texture.needsUpdate = true
  sharedWindNoiseTexture = markSharedResource(texture)
  return sharedWindNoiseTexture
}


export type FrequencyWind = {
  direction: [number, number, number]
  window: [number, number]
  power: number
  frequency: number
  bias: number
  /** Only ordered world forces can carry a lifetime-dependent amplitude. */
  turbulenceSegments?: AlphaSegments
  turbulence?: number
  turbulenceFrequency?: number
  backward?: number
  velocityTurbulence?: boolean
}

// One fixed step, in the same frame as the supplied wind direction.
// Turbulence either perturbs the heading at constant speed or displaces the particle.
export function applyParticleWind(
  state: { position: THREE.Vector3; speed: THREE.Vector3; seed: number },
  wind: THREE.Vector3, power: number, strength: number, phase: number, scratch: THREE.Vector3,
  f: Pick<FrequencyWind, 'turbulenceFrequency' | 'backward' | 'velocityTurbulence' | 'bias' | 'frequency'>,
) {
  const { position, speed, seed } = state
  const dt = 1 / 60
  if (strength !== 0) {
    windNoise(phase, f.turbulenceFrequency ?? 0, seed, scratch)
    if (seed % 100 < 100 - (f.backward ?? 0) && wind.dot(scratch) < 0) scratch.negate()
    scratch.multiplyScalar(strength * dt)
    if (f.velocityTurbulence) {
      const length = speed.length()
      speed.add(scratch).normalize().multiplyScalar(length)
    } else position.addScaledVector(scratch, dt)
  }
  const multiplier = f.frequency === 0 ? 1 : f.bias + windNoise(phase, f.frequency, seed, scratch).x
  speed.addScaledVector(wind, power * 100 * dt * dt * multiplier)
}

export const frequencyWindGlsl = /* glsl */ `
  #if FREQUENCY_WINDS > 0
    attribute float aWindColumn;
    #if ORDERED_FORCES
      attribute float aWindPercent;
    #endif
    uniform sampler2D uWindNoise;
    uniform vec2 uFrequencyWindWindow[FREQUENCY_WINDS];
    uniform vec4 uFrequencyWindPower[FREQUENCY_WINDS];
    uniform vec2 uFrequencyWindTiming[FREQUENCY_WINDS];
    uniform vec4 uFrequencyWindTurbulence[FREQUENCY_WINDS];
    float particleWindNoise(float age, float frequency) {
      const float width = ${windNoiseSize}.0;
      float coord = age * width * frequency + aWindColumn;
      float a = mod(floor(coord), width);
      vec2 base = vec2(aWindColumn + 0.5, a + 0.5) / width;
      vec2 next = vec2(base.x, (mod(a + 1.0, width) + 0.5) / width);
      return mix(texture2D(uWindNoise, base).r, texture2D(uWindNoise, next).r, fract(coord));
    }
    vec3 particleWindNoise3(float age, float frequency) {
      const float width = ${windNoiseSize}.0;
      float coord = age * width * frequency + aWindColumn;
      float a = mod(floor(coord), width);
      vec2 base = vec2(aWindColumn + 0.5, a + 0.5) / width;
      vec2 next = vec2(base.x, (mod(a + 1.0, width) + 0.5) / width);
      return mix(texture2D(uWindNoise, base).rgb, texture2D(uWindNoise, next).rgb, fract(coord));
    }
  #endif
`

export function frequencyWindUniforms(winds?: FrequencyWind[]): Record<string, THREE.IUniform> {
  if (!winds?.length) return {}
  return {
    uWindNoise: { value: makeWindNoiseTexture() },
    uFrequencyWindWindow: { value: winds.map(w => new THREE.Vector2(...w.window)) },
    uFrequencyWindPower: { value: winds.map(w => new THREE.Vector4(...w.direction, w.power)) },
    uFrequencyWindTiming: { value: winds.map(w => new THREE.Vector2(w.frequency, w.bias)) },
    uFrequencyWindTurbulence: { value: winds.map(w =>
      new THREE.Vector4(w.turbulence ?? 0, w.turbulenceFrequency ?? 0, w.backward ?? 0, w.velocityTurbulence ? 1 : 0)) },
  }
}
