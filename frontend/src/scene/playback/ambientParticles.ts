import { CURVE_KEYS, MAX_WINDS, ambientParticleVertex, ambientParticleFragment } from './ambientParticleShaders.js'
import * as THREE from 'three'
import { alphaSegmentUniforms, validAlphaSegments } from './attachmentAlphaCurve.js'
import type { AlphaSegments } from './attachmentAlphaCurve.js'
import type { ParsedGltf } from '../sceneryAssembly.js'
import { isFuseBlendEdges, isParticleBlend, particleBlendState, particleBlendUniforms } from './particleBlending.js'
import type { ParticleBlend } from './particleBlending.js'
import { softParticleUniforms } from './softParticleShader.js'

// Rate-based particle layers exported to scene extras "ambientParticles"
// (tools/export_map_ambient_sprites.py). Everything rendered is an analytic
// function of the replay clock, so pause, seek and rewind replay identical
// frames. Two documented differences from the client: the global-RNG draws
// (radius lerp, per-layer variations) become per-particle seeded hashes, and
// wind integrates in fixed 1/60 s steps (the client steps by real frame time).

type Pair = [number, number]
type Vec3 = [number, number, number]
type Frame = number[] // [atlasU, atlasV, atlasW, atlasH, trimX, trimY, trimW, trimH]
type Shape = 'point' | 'disc' | 'ring' | 'rect' | 'sphere'
type Wind = { direction: Vec3; power: number; scale: number; window: number; step: number }

export interface AmbientParticles {
  texture: number
  shape: Shape
  position: Vec3
  frames: Frame[]
  rectSize?: Vec3
  sphereSurface?: boolean
  velocityDirection?: 'radial' | 'horizontal'
  count: number
  countVariation: number
  life: number
  lifeVariation: number
  radius: number
  innerRadius: number
  angleBase: number
  angleVariation: number
  range: number
  speed: number
  speedVariation: number
  size: Pair
  sizeVariation: Pair
  rotation: number
  rotationVariation: number
  spin: number
  spinVariation?: number
  randomSpinDirection?: boolean
  wind?: Wind | null
  winds?: Wind[]
  blend: ParticleBlend
  color: Vec3
  alpha: number
  alphaOverLife: Pair[]
  alphaSegments?: AlphaSegments
  sizeXSegments?: AlphaSegments
  sizeYSegments?: AlphaSegments
  spinSegments?: AlphaSegments
  orientation?: number
  fresnel?: Pair
  simpleForce?: { axes: [Pair[], Pair[], Pair[]]; world: boolean }
  constantForces?: { mode: number; power: Vec3; window: Pair }[]
  spawnWindow?: Pair
  birthWindow?: Pair
  repeatCount?: number
  prewarm?: number
  sizeOverLife: Pair[]
  sizeOverLifeY?: Pair[]
  spinOverLife?: Pair[]
  velocityOverLife?: Pair[]
  colorOverLife?: Pair[][]
  frameFPS?: number
  loopFrames?: boolean
  blendFrames?: boolean
  randomFrameOnStart?: boolean
  animSpeedOverLife?: Pair[]
  duration: number
  offset: number
  basis?: number[]
  emissionBasis?: number[]
  emitterOffset?: Vec3
  ignoreWorldScale?: boolean
  softDepthSlope?: number
  fuseBlendEdges?: [number, number]
  lod?: { distances: number[]; active: boolean[] }
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const pair = (v: unknown): v is Pair => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite)
const triple = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
const MAX_FRAMES = 64
const SHAPES: ReadonlySet<string> = new Set(['point', 'disc', 'ring', 'rect', 'sphere'])

function curve(keys: unknown, high = Infinity, low = 0): keys is Pair[] {
  return Array.isArray(keys) && keys.length >= 1 && keys.length <= CURVE_KEYS
    && keys.every(key => pair(key) && key[0] >= 0 && key[1] >= low && key[1] <= high
      && keys.every((next, i) => i === 0 || next[0] > keys[i - 1][0]))
}

function windEntry(value: unknown): value is Wind {
  if (!value || typeof value !== 'object') return false
  const w = value as Wind
  return triple(w.direction) && [w.power, w.scale, w.window, w.step].every(finite)
    && w.power >= 0 && w.scale >= 0 && w.window > 0 && w.step > 0
}

function particlesEntry(value: unknown): value is AmbientParticles {
  if (!value || typeof value !== 'object') return false
  const p = value as AmbientParticles
  const winds = p.winds === undefined ? (p.wind ? [p.wind] : []) : p.winds
  return SHAPES.has(p.shape)
    && triple(p.position)
    && Array.isArray(p.frames) && p.frames.length >= 1 && p.frames.length <= MAX_FRAMES
    && p.frames.every(f => Array.isArray(f) && f.length === 8 && f.every(Number.isFinite))
    && (p.shape !== 'rect' || (triple(p.rectSize) && p.rectSize.every(v => v >= 0)))
    && (p.emissionBasis === undefined || (Array.isArray(p.emissionBasis) && p.emissionBasis.length === 4
      && p.emissionBasis.every(Number.isFinite) && p.emissionBasis.some(v => v !== 0)))
    && (p.velocityDirection === undefined || (p.velocityDirection === 'radial' && ['disc', 'ring', 'sphere'].includes(p.shape))
      || (p.velocityDirection === 'horizontal' && p.shape === 'sphere'))
    && (p.shape !== 'sphere' || (typeof p.sphereSurface === 'boolean' || p.sphereSurface === undefined))
    && [p.count, p.life, p.radius, p.innerRadius, p.angleBase, p.angleVariation, p.range,
      p.speed, p.speedVariation, p.rotation, p.rotationVariation, p.spin,
      p.alpha, p.duration, p.offset].every(finite)
    && p.count > 0 && p.life > 0 && p.radius >= 0 && p.innerRadius >= 0 && p.innerRadius <= p.radius
    && p.angleVariation >= 0 && p.range >= 0 && p.speed >= 0 && p.speedVariation >= 0
    && p.duration > 0 && p.offset >= 0 && p.alpha >= 0 && p.alpha <= 1
    && [p.countVariation, p.lifeVariation].every(finite) && p.countVariation >= 0 && p.lifeVariation >= 0
    && (p.spinVariation === undefined || finite(p.spinVariation))
    && pair(p.size) && p.size.every(v => v >= 0) && pair(p.sizeVariation) && p.sizeVariation.every(v => v >= 0)
    && isParticleBlend(p.blend) && triple(p.color)
    && curve(p.alphaOverLife, 1) && curve(p.sizeOverLife, 1e6)
    && (p.sizeOverLifeY === undefined || curve(p.sizeOverLifeY, 1e6))
    && (p.spinOverLife === undefined || curve(p.spinOverLife, 1e6, -1e6))
    && [p.alphaSegments, p.sizeXSegments, p.sizeYSegments, p.spinSegments]
      .every(value => value === undefined || validAlphaSegments(value))
    && (p.fresnel === undefined || (pair(p.fresnel) && p.fresnel[0] >= 0 && p.fresnel[0] <= 1 && p.fresnel[1] > 0))
    && (p.simpleForce === undefined || (p.simpleForce && typeof p.simpleForce.world === 'boolean'
      && p.life + p.lifeVariation <= 6 && Array.isArray(p.simpleForce.axes) && p.simpleForce.axes.length === 3
      && p.simpleForce.axes.every(keys => curve(keys, Infinity, -Infinity))))
    && (p.orientation === undefined || (Number.isSafeInteger(p.orientation) && p.orientation >= 1 && p.orientation <= 15))
    && (p.constantForces === undefined || (Array.isArray(p.constantForces) && p.constantForces.length > 0
      && p.constantForces.length <= 4 && p.life + p.lifeVariation <= 6 && p.constantForces.every(f =>
        f && [1, 2].includes(f.mode) && triple(f.power) && pair(f.window) && f.window[0] >= 0 && f.window[1] >= f.window[0])))
    && (p.prewarm === undefined || (Number.isFinite(p.prewarm) && p.prewarm >= 0))
    && (p.repeatCount === undefined || (Number.isSafeInteger(p.repeatCount) && p.repeatCount > 0))
    && (p.birthWindow === undefined || (pair(p.birthWindow) && p.birthWindow[0] >= 0
      && p.birthWindow[1] > p.birthWindow[0] && p.birthWindow[1] <= p.duration))
    && (p.spawnWindow === undefined || (pair(p.spawnWindow) && p.spawnWindow[0] >= 0
      && p.spawnWindow[1] > p.spawnWindow[0] && p.spawnWindow[1] <= p.duration
      && p.spawnWindow[1] - p.spawnWindow[0] <= p.life + p.lifeVariation))
    && (p.velocityOverLife === undefined || curve(p.velocityOverLife, 1e6))
    && (p.animSpeedOverLife === undefined || curve(p.animSpeedOverLife, 1e6))
    && (p.colorOverLife === undefined
      || (Array.isArray(p.colorOverLife) && p.colorOverLife.length === 3
        && p.colorOverLife.every(c => curve(c, 16))))
    && (p.frameFPS === undefined || (finite(p.frameFPS) && p.frameFPS >= 0))
    && (p.loopFrames === undefined || typeof p.loopFrames === 'boolean')
    && (p.blendFrames === undefined || typeof p.blendFrames === 'boolean')
    && (p.randomFrameOnStart === undefined || typeof p.randomFrameOnStart === 'boolean')
    && Array.isArray(winds) && winds.length <= MAX_WINDS && winds.every(windEntry)
    && (p.emitterOffset === undefined || (p.ignoreWorldScale === true && triple(p.emitterOffset)))
    && (p.ignoreWorldScale === undefined || typeof p.ignoreWorldScale === 'boolean')
    && (p.fuseBlendEdges === undefined || (p.blend === 'fuse-add' && isFuseBlendEdges(p.fuseBlendEdges)))
    && (p.softDepthSlope === undefined || (finite(p.softDepthSlope) && p.softDepthSlope > 0))
    && (p.basis === undefined || (Array.isArray(p.basis) && p.basis.length === 4 && p.basis.every(Number.isFinite)))
    && (p.lod === undefined || (!!p.lod && Array.isArray(p.lod.distances) && p.lod.distances.length === 4
      && p.lod.distances.every(Number.isFinite)
      && Array.isArray(p.lod.active) && p.lod.active.length === 4
      && p.lod.active.every(active => typeof active === 'boolean')))
}

// Van der Corput radical inverse, digit-reversed in the given base — mirrors
// ParticlesRandom::VanDerCorputRnd so shared spawn indices share randoms.
function vanDerCorput(n: number, base: number) {
  let result = 0
  let denom = base
  while (n > 0) {
    result += (n % base) / denom
    n = Math.floor(n / base)
    denom *= base
  }
  return result
}

// Deterministic replacement for the client's global-RNG draws.
function hash(n: number) {
  let state = (n + 1) * 0x9e3779b1
  state = Math.imul(state ^ (state >>> 15), 0x85ebca6b)
  state = Math.imul(state ^ (state >>> 13), 0xc2b2ae35)
  return ((state ^ (state >>> 16)) >>> 0) / 4294967296
}

function curveUniform(keys: Pair[]) {
  const filled = keys.map(([t, v]) => new THREE.Vector2(t, v))
  while (filled.length < CURVE_KEYS) filled.push(filled[filled.length - 1])
  return filled
}

// Expand the existing native cubic curve evaluator for each property.
function spriteSegmentUniforms(name: string, curve?: AlphaSegments): Record<string, THREE.IUniform> {
  if (!curve) return {}
  return {
    ['uSegment' + name]: { value: curve.keys.map(key => new THREE.Vector4(...key)) },
    ['uSegment' + name + 'Hold']: { value: curve.hold },
  }
}

function frameTexture(frames: Frame[]) {
  const rowLength = frames.length * 4
  const data = new Float32Array(rowLength * 2)
  frames.forEach((frame, i) => {
    data.set(frame.slice(0, 4), i * 4)
    data.set(frame.slice(4, 8), rowLength + i * 4)
  })
  const texture = new THREE.DataTexture(data, frames.length, 2, THREE.RGBAFormat, THREE.FloatType)
  texture.minFilter = THREE.NearestFilter
  texture.magFilter = THREE.NearestFilter
  texture.wrapS = THREE.ClampToEdgeWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.colorSpace = THREE.NoColorSpace
  texture.needsUpdate = true
  return texture
}

export function makeParticleMaterial(p: AmbientParticles, texture: THREE.Texture, cycle: number) {
  texture.colorSpace = THREE.NoColorSpace
  const lod = p.lod?.active ?? [true, true, true, true]
  const distances = p.lod?.distances ?? [0, 0, 0, 0]
  const winds = p.winds === undefined ? (p.wind ? [p.wind] : []) : p.winds
  // GLSL arrays are declared at MAX_WINDS; every element needs a value.
  const windDir = winds.map(w => new THREE.Vector3(...w.direction))
  const windGain = winds.map(w => w.scale * w.power * w.step)
  const windEnd = winds.map(w => w.window)
  while (windDir.length < MAX_WINDS) windDir.push(new THREE.Vector3())
  while (windGain.length < MAX_WINDS) windGain.push(0)
  while (windEnd.length < MAX_WINDS) windEnd.push(-1)
  const frameTex = frameTexture(p.frames)
  const identity: Pair[] = [[0, 1]]
  return new THREE.ShaderMaterial({
    defines: {
      SOFT_PARTICLES: p.softDepthSlope === undefined ? 0 : 1, DISPLAY_LOD: p.lod ? 1 : 0,
      IGNORE_WORLD_SCALE: p.ignoreWorldScale ? 1 : 0,
      ALPHA_SEGMENTS: p.alphaSegments?.keys.length ?? 0,
      PARTICLE_SPIN_CURVE: p.spinOverLife ? 1 : 0,
      SIZE_X_SEGMENTS: p.sizeXSegments?.keys.length ?? 0,
      SIZE_Y_SEGMENTS: p.sizeYSegments?.keys.length ?? 0,
      SPIN_SEGMENTS: p.spinSegments?.keys.length ?? 0,
      FORCE_COUNT: p.constantForces?.length ?? 0,
      SIMPLE_FORCE: p.simpleForce ? 1 : 0,
      RATE_FRESNEL: p.fresnel ? 1 : 0,
      FORCE_STEPS: Math.ceil((p.life + p.lifeVariation) * 60),
      DIRECTED_PLANE: p.orientation && p.orientation !== 1 ? 1 : 0,
    },
    uniforms: {
      ...softParticleUniforms(p.softDepthSlope),
      ...alphaSegmentUniforms(p.alphaSegments),
      ...spriteSegmentUniforms('SizeX', p.sizeXSegments),
      ...spriteSegmentUniforms('SizeY', p.sizeYSegments),
      ...spriteSegmentUniforms('Spin', p.spinSegments),
      uLocalFacing: { value: new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(
        p.basis ? new THREE.Quaternion().fromArray(p.basis).normalize() : new THREE.Quaternion())) },
      uPlaneAxis: { value: p.orientation ?? 1 },
      uRateFresnel: { value: new THREE.Vector2(...(p.fresnel ?? [0, 1])) },
      uSimpleX: { value: curveUniform(p.simpleForce?.axes[0] ?? identity) },
      uSimpleY: { value: curveUniform(p.simpleForce?.axes[1] ?? identity) },
      uSimpleZ: { value: curveUniform(p.simpleForce?.axes[2] ?? identity) },
      uSimpleIsWorldAligned: { value: p.simpleForce?.world ? 1 : 0 },
      uNativeForces: { value: p.constantForces?.map(({ power, mode }) =>
        new THREE.Vector4(power[0], power[2], power[1], mode)) ?? [] },
      uForceWindow: { value: p.constantForces?.map(({ window }) => new THREE.Vector2(...window)) ?? [] },
      uBirthStart: { value: p.birthWindow?.[0] ?? p.spawnWindow?.[0] ?? 0 },
      ...particleBlendUniforms(p.blend, p.fuseBlendEdges),
      uTime: { value: 0 },
      uEmitterOffset: { value: new THREE.Vector3(...(p.emitterOffset ?? [0, 0, 0])) },
      uSprite: { value: texture },
      uFrameRects: { value: frameTex },
      uFrameCount: { value: p.frames.length },
      uHasFrameAnim: { value: (p.frameFPS ?? 0) > 0 ? 1 : 0 },
      uFrameFPS: { value: p.frameFPS ?? 0 },
      uLoopFrames: { value: p.loopFrames === false ? 0 : 1 },
      uHasBlendFrames: { value: p.blendFrames ? 1 : 0 },
      uCycle: { value: cycle },
      uAuthoredBirths: { value: (p.birthWindow || p.spawnWindow) && p.repeatCount ? 1 : 0 },
      uBirthEnd: { value: p.birthWindow?.[1] ?? p.spawnWindow?.[1] ?? p.duration },
      uOffset: { value: p.offset },
      uDuration: { value: p.duration },
      uRepeatCount: { value: p.repeatCount ?? 0 },
      uPrewarm: { value: p.prewarm ?? 0 },
      uColor: { value: new THREE.Vector3(...p.color) },
      uHasColorCurve: { value: p.colorOverLife ? 1 : 0 },
      uColorCurveR: { value: curveUniform(p.colorOverLife?.[0] ?? identity) },
      uColorCurveG: { value: curveUniform(p.colorOverLife?.[1] ?? identity) },
      uColorCurveB: { value: curveUniform(p.colorOverLife?.[2] ?? identity) },
      uAlpha: { value: p.alpha },
      uAlphaCurve: { value: curveUniform(p.alphaOverLife) },
      uSizeCurve: { value: curveUniform(p.sizeOverLife) },
      // No dedicated Y curve means the exporter guarantees X == Y curves, so
      // the Y axis follows the X over-life curve.
      uSizeCurveY: { value: curveUniform(p.sizeOverLifeY ?? p.sizeOverLife) },
      uSpinCurve: { value: curveUniform(p.spinOverLife ?? identity) },
      uVelocityCurve: { value: curveUniform(p.velocityOverLife ?? identity) },
      uAnimSpeedCurve: { value: curveUniform(p.animSpeedOverLife ?? identity) },
      uHasAnimSpeed: { value: p.animSpeedOverLife ? 1 : 0 },
      uWindDir: { value: windDir },
      uWindGain: { value: windGain },
      uWindEnd: { value: windEnd },
      uWindCount: { value: winds.length },
      uLodDistances: { value: new THREE.Vector4(...distances) },
      uLodMask: { value: new THREE.Vector4(...lod.map(Number)) },
    },
    vertexShader: ambientParticleVertex(p),
    fragmentShader: ambientParticleFragment(p.blend),
    ...particleBlendState(p.blend),
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
}

// Cap buffer memory and draw work before allocating any emitter data.
const MAX_EMITTER_INSTANCES = 8192
const MAX_SCENE_INSTANCES = 65536

// Client rate jitter: every 1 s emission window spawns number + rnd ×
// numberVariation particles (ParticleEffectSystem). The runtime replaces the
// client RNG with the stable per-index hash, so each window takes one fixed
// draw and the steady-state pool spans ceil(life + lifeVariation) windows —
// every window's births then stay alive at most once per pool cycle. Zero
// variation keeps the analytic pool (ceil(count × max life), phase i/count).
// Evaluated windows (spawnWindow/birthWindow) keep their authored budgets.
function particleWindows(p: AmbientParticles): number {
  return Math.max(1, Math.ceil(p.life + p.lifeVariation))
}

function windowInstances(p: AmbientParticles, window: number): number {
  return Math.max(1, Math.round(p.count + p.countVariation * hash(window)))
}

export function particleInstanceCount(p: AmbientParticles): number {
  if (p.spawnWindow) return Math.floor(p.count * (p.spawnWindow[1] - p.spawnWindow[0]))
  if (!p.countVariation) return Math.max(1, Math.ceil(p.count * (p.life + p.lifeVariation)))
  let total = 0
  for (let window = 0; window < particleWindows(p); window++) total += windowInstances(p, window)
  return total
}

export function particleCycle(p: AmbientParticles, instances: number): number {
  if (p.spawnWindow) return p.duration
  if (p.countVariation && !p.birthWindow) return particleWindows(p)
  return instances / p.count
}

export function buildParticleGeometry(p: AmbientParticles) {
  const instances = particleInstanceCount(p)
  if (!Number.isSafeInteger(instances) || instances <= 0 || instances > MAX_EMITTER_INSTANCES) {
    throw new RangeError('Ambient particle emitter instance budget exceeded')
  }
  const spawn = new Float32Array(instances * 3)
  const motion = new Float32Array(instances * 4)
  const state = new Float32Array(instances * 4)
  const spin = new Float32Array(instances)
  const frame = new Float32Array(instances)
  // Y carries its own authored size and variation in every layer; without a
  // dedicated Y curve it follows the X over-life curve (the exporter writes
  // sizeOverLifeY only when X and Y differ).
  const sizeY = new Float32Array(instances)
  const windowed = !p.spawnWindow && !p.birthWindow && p.countVariation > 0
  const windowCounts: number[] = []
  if (windowed) {
    for (let window = 0; window < particleWindows(p); window++) windowCounts.push(windowInstances(p, window))
  }
  // Birth phase: windowed pools place each window's draw inside its own
  // 1 s span; the analytic pools stride 1/rate through the cycle.
  function birthPhase(i: number): number {
    if (p.spawnWindow) return p.spawnWindow[0] + (i + 1) / p.count
    if (p.birthWindow) return p.birthWindow[0] + (i + 1) / p.count
    if (windowed) {
      let window = 0
      let slot = i
      while (slot >= windowCounts[window]) { slot -= windowCounts[window]; window += 1 }
      return window + slot / windowCounts[window]
    }
    return i / p.count
  }
  const quaternion = p.basis && p.basis.every(Number.isFinite)
    ? new THREE.Quaternion(p.basis[0], p.basis[1], p.basis[2], p.basis[3]).normalize() : new THREE.Quaternion()
  if (p.emissionBasis) {
    quaternion.multiply(new THREE.Quaternion().fromArray(p.emissionBasis).normalize())
  }
  const radial = new THREE.Vector3()
  const vector = new THREE.Vector3()
  for (let i = 0; i < instances; i++) {
    // ParticleEffectSystem::PrepareEmitterParameters spawn sampling.
    if (p.shape === 'rect') {
      const size = p.rectSize ?? [0, 0, 0]
      vector.set(size[0] * (vanDerCorput(i, 3) - 0.5),
        size[1] * (vanDerCorput(i, 2) - 0.5),
        size[2] * (vanDerCorput(i, 5) - 0.5))
    } else if (p.shape === 'sphere') {
      // Equal-height bands have equal area on a sphere.
      const azimuth = 2 * Math.PI * vanDerCorput(i, 3)
      const z = 2 * vanDerCorput(i, 5) - 1
      const xy = Math.sqrt(1 - z * z)
      const radius = p.sphereSurface
        ? p.radius
        : p.innerRadius + (p.radius - p.innerRadius) * Math.sqrt(hash(i))
      vector.set(radius * xy * Math.cos(azimuth), radius * xy * Math.sin(azimuth), radius * z)
    } else if (p.shape === 'point') {
      vector.set(0, 0, 0)
    } else {
      const angle = p.angleBase + p.angleVariation * vanDerCorput(i, 3)
      const radius = p.shape === 'disc'
        ? p.innerRadius + (p.radius - p.innerRadius) * Math.sqrt(hash(i))
        : p.radius
      vector.set(radius * Math.cos(angle), radius * Math.sin(angle), 0)
    }
    radial.copy(vector).normalize()
    vector.applyQuaternion(quaternion)
    spawn.set([vector.x, vector.y, vector.z], i * 3)
    // Speed cone through emissionRange (lines 1217-1223).
    if (p.velocityDirection === 'radial') {
      vector.copy(radial)
    } else if (p.velocityDirection === 'horizontal') {
      const theta = Math.PI * 0.5 + (vanDerCorput(i, 3) * 2 - 1) * p.range
      const phi = hash(i + 7) * Math.PI * 2
      vector.set(Math.cos(phi) * Math.sin(theta), Math.sin(phi) * Math.sin(theta), Math.cos(theta))
    } else if (p.range > 0) {
      const theta = vanDerCorput(i, 3) * p.range
      const phi = vanDerCorput(i, 4) * Math.PI * 2
      vector.set(Math.cos(phi) * Math.sin(theta), Math.sin(phi) * Math.sin(theta), Math.cos(theta))
    } else {
      vector.set(0, 0, 1)
    }
    vector.applyQuaternion(quaternion)
    motion.set([vector.x, vector.y, vector.z, p.speed + p.speedVariation * hash(i)], i * 4)
    state.set([
      birthPhase(i),
      p.life + p.lifeVariation * hash(i),
      p.size[0] + p.sizeVariation[0] * hash(i),
      p.rotation + p.rotationVariation * hash(i),
    ], i * 4)
    let spinValue = p.spinVariation === undefined
      ? p.spin * hash(i)
      : p.spin + p.spinVariation * hash(i)
    if (p.randomSpinDirection && hash(i + 0.5) < 0.5) spinValue = -spinValue
    spin[i] = spinValue
    sizeY[i] = p.size[1] + p.sizeVariation[1] * hash(i)
    frame[i] = p.randomFrameOnStart ? Math.floor(hash(i + 0.25) * p.frames.length) : 0
  }
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.index = QUAD.index
  geometry.setAttribute('position', QUAD.getAttribute('position')!)
  geometry.setAttribute('uv', QUAD.getAttribute('uv')!)
  geometry.setAttribute('aSpawn', new THREE.InstancedBufferAttribute(spawn, 3))
  geometry.setAttribute('aMotion', new THREE.InstancedBufferAttribute(motion, 4))
  geometry.setAttribute('aState', new THREE.InstancedBufferAttribute(state, 4))
  geometry.setAttribute('aSpin', new THREE.InstancedBufferAttribute(spin, 1))
  geometry.setAttribute('aSizeY', new THREE.InstancedBufferAttribute(sizeY, 1))
  geometry.setAttribute('aFrame', new THREE.InstancedBufferAttribute(frame, 1))
  geometry.instanceCount = instances
  return { geometry, instances }
}

const QUAD = (() => {
  const position = new Float32Array(12)
  const uv = new Float32Array(8)
  ;[[0, 1], [1, 1], [0, 0], [1, 0]].forEach(([x, y], i) => {
    position.set([0, 0, 0], i * 3)
    uv.set([x, y], i * 2)
  })
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  geometry.setIndex([0, 2, 1, 1, 2, 3])
  return geometry
})()

export async function buildAmbientParticles(gltf: ParsedGltf) {
  const entries: unknown = gltf.scene.userData.ambientParticles
  const group = new THREE.Group()
  group.name = 'AmbientParticles'
  const materials: THREE.ShaderMaterial[] = []
  const parser = gltf.parser
  if (!parser || !Array.isArray(entries)) return { group, materials }
  const textures = new Map<number, Promise<THREE.Texture | null>>()
  let remaining = MAX_SCENE_INSTANCES
  for (const entry of entries) {
    if (!particlesEntry(entry)) continue
    const orientations = [1, 2, 4, 8].filter(bit => (entry.orientation ?? 1) & bit)
    const instances = particleInstanceCount(entry)
    const cost = instances * orientations.length
    if (!Number.isSafeInteger(instances) || instances <= 0
      || instances > MAX_EMITTER_INSTANCES || cost > remaining) continue

    let geometry: THREE.InstancedBufferGeometry | undefined
    const meshes: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>[] = []
    try {
      let loading = textures.get(entry.texture)
      if (!loading) {
        loading = Promise.resolve().then(() => parser.getDependency('texture', entry.texture)).catch(() => null)
        textures.set(entry.texture, loading)
      }
      const texture = await loading
      if (!texture) continue
      geometry = buildParticleGeometry(entry).geometry
      for (const orientation of orientations) {
        const material = makeParticleMaterial({ ...entry, orientation }, texture, particleCycle(entry, instances))
        const mesh = new THREE.Mesh(geometry, material)
        mesh.position.set(...entry.position)
        // The vertex shader owns spawn placement and motion.
        mesh.frustumCulled = false
        meshes.push(mesh)
      }
      for (const mesh of meshes) {
        group.add(mesh)
        materials.push(mesh.material)
      }
      remaining -= cost
    } catch {
      geometry?.dispose()
      for (const mesh of meshes) mesh.material.dispose()
    }
  }
  return { group, materials }
}