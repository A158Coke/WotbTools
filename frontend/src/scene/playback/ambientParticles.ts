import { registerMapDestructionParticle } from './mapParticleDestruction.js'
import { isNestedSource, isOverLifeForce, makeNestedBirths, prepareNestedGeometry, type NestedSource, type OverLifeForce, type NestedPaths } from './mapNestedParticles.js'
import { windNoiseSize, type FrequencyWind } from '../particleWindNoise.js'
import { isMapParticleLoop, mapParticleLoopBirths, type MapParticleLoop } from './mapParticleLoops.js'
import { CURVE_KEYS, MAX_WINDS, makeParticleMaterial } from './ambientParticleShaders.js'
import * as THREE from 'three'
import { matchesMapVariant } from '../variantFilter.js'
import { validAlphaSegments } from './attachmentAlphaCurve.js'
import type { AlphaSegments } from './attachmentAlphaCurve.js'
import type { ParsedGltf } from '../sceneryAssembly.js'
import { isFuseBlendEdges, isParticleBlend } from './particleBlending.js'
import type { ParticleBlend } from './particleBlending.js'

// Particle layers use the replay clock, per-particle hashes for client RNG
// draws, and fixed 1/60 s wind integration for deterministic seeking.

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
  simpleForce?: { axes: [Pair[], Pair[], Pair[]]; world: boolean; overLife?: Pair[] }
  constantForces?: { mode: number; power: Vec3; window: Pair }[]
  spawnWindow?: Pair
  birthWindow?: Pair
  mapSingleCycle?: true
  layerLoop?: MapParticleLoop
  stretchVelocity?: Pair
  pivot?: Pair
  particleGravity?: Pair[]
  frequencyWinds?: FrequencyWind[]
  birthTint?: [Pair[], Pair[], Pair[], Pair[]]
  nestedSource?: NestedSource
  overLifeForce?: OverLifeForce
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
  singleParticle?: true
  singleReplenish?: true
  destructibleId?: number
  emitterOffset?: Vec3
  ignoreWorldScale?: boolean
  softDepthSlope?: number
  mapFog?: boolean
  startEvent?: "battleStart"
  stopAt?: number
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

function frequencyWind(value: unknown): value is FrequencyWind {
  const w = value as FrequencyWind | undefined
  return !!w && triple(w.direction) && pair(w.window) && 0 <= w.window[0] && w.window[0] < w.window[1]
    && finite(w.power) && finite(w.bias) && finite(w.frequency)
    && (w.frequency > 0 || (finite(w.turbulence) && w.turbulence > 0))
    && (w.turbulence === undefined || (finite(w.turbulence) && w.turbulence >= 0 && w.turbulence <= 100))
    && (w.turbulenceFrequency === undefined || (finite(w.turbulenceFrequency) && w.turbulenceFrequency >= 0))
    && (w.backward === undefined || (Number.isSafeInteger(w.backward) && w.backward >= 0 && w.backward <= 100))
    && (w.velocityTurbulence === undefined || typeof w.velocityTurbulence === 'boolean')
}

function birthChannel(keys: Pair[], t: number): number {
  const next = keys.findIndex(([time]) => time > t)
  if (next < 0) return keys[keys.length - 1][1]
  if (next === 0) return keys[0][1]
  const a = keys[next - 1], b = keys[next]
  return THREE.MathUtils.lerp(a[1], b[1], (t - a[0]) / (b[0] - a[0]))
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
    && (p.destructibleId === undefined || (Number.isSafeInteger(p.destructibleId) && p.destructibleId > 0
      && p.mapSingleCycle === true && p.startEvent === undefined))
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
      && p.simpleForce.axes.every(keys => curve(keys, Infinity, -Infinity))
      && (p.simpleForce.overLife === undefined || curve(p.simpleForce.overLife, Infinity, -Infinity))))
    && (p.orientation === undefined || (Number.isSafeInteger(p.orientation) && p.orientation >= 1 && p.orientation <= 15))
    && (p.constantForces === undefined || (Array.isArray(p.constantForces) && p.constantForces.length > 0
      && p.constantForces.length <= 4 && p.life + p.lifeVariation <= 6 && p.constantForces.every(f =>
        f && [1, 2].includes(f.mode) && triple(f.power) && pair(f.window) && f.window[0] >= 0 && f.window[1] >= f.window[0])))
    && (p.prewarm === undefined || (Number.isFinite(p.prewarm) && p.prewarm >= 0))
    && (p.repeatCount === undefined || (Number.isSafeInteger(p.repeatCount) && p.repeatCount > 0))
    && (p.mapSingleCycle === undefined || (p.mapSingleCycle === true && p.birthWindow !== undefined
      && p.repeatCount === undefined && p.spawnWindow === undefined))
    && (p.singleParticle === undefined || (p.singleParticle === true && p.mapSingleCycle === true && p.nestedSource === undefined))
    && (p.singleReplenish === undefined || (p.singleReplenish === true && p.singleParticle === true && p.lifeVariation === 0))
    && (p.layerLoop === undefined || (p.birthWindow !== undefined && p.mapSingleCycle === undefined
      && p.spawnWindow === undefined && p.repeatCount === undefined && isMapParticleLoop(p.layerLoop, p.duration)))
    && (p.pivot === undefined || (p.mapSingleCycle === true && pair(p.pivot)))
    && (p.nestedSource === undefined || (p.mapSingleCycle === true && isNestedSource(p.nestedSource)))
    && (p.overLifeForce === undefined || (p.nestedSource !== undefined && isOverLifeForce(p.overLifeForce)))
    && (p.frequencyWinds === undefined || (p.mapSingleCycle === true && p.life + p.lifeVariation <= 6
      && Array.isArray(p.frequencyWinds) && p.frequencyWinds.length > 0 && p.frequencyWinds.length <= MAX_WINDS
      && p.frequencyWinds.every(frequencyWind)))
    && (p.birthTint === undefined || (p.mapSingleCycle === true && Array.isArray(p.birthTint)
      && p.birthTint.length === 4 && p.birthTint.every(keys => curve(keys, 1) && keys[keys.length - 1][0] <= 1)))
    && (p.particleGravity === undefined || (p.mapSingleCycle === true && p.life + p.lifeVariation <= 6
      && curve(p.particleGravity, Infinity, -Infinity)))
    && (p.stretchVelocity === undefined || (p.mapSingleCycle === true && pair(p.stretchVelocity)))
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
    && (p.mapFog === undefined || typeof p.mapFog === 'boolean')
    && (p.stopAt === undefined || (p.startEvent === "battleStart" && finite(p.stopAt) && p.stopAt > (p.offset ?? 0)))
    && (p.startEvent === undefined || p.startEvent === "battleStart")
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


// Cap buffer memory and draw work before allocating any emitter data.
const MAX_EMITTER_INSTANCES = 8192
const MAX_SCENE_INSTANCES = 65536

// Client rate jitter: every 1 s emission window spawns number + rnd ×
// numberVariation particles (ParticleEffectSystem). The runtime replaces the
// client RNG with the stable per-index hash, so each window takes one fixed
// draw and the steady-state pool spans ceil(life + lifeVariation) windows —
// every window's births then stay alive at most once per pool cycle. Zero
// variation keeps the analytic pool (ceil(count × max life), phase i/count).
function particleWindows(p: AmbientParticles): number {
  return Math.max(1, Math.ceil(p.life + p.lifeVariation))
}

function windowInstances(p: AmbientParticles, window: number): number {
  return Math.max(1, Math.round(p.count + p.countVariation * hash(window)))
}

/** The archive omits the global RNG state. Integrate the authored rate on
 * deterministic 60 Hz steps so a finite burst can be sought in either direction. */
function mapBurstBirths(p: Pick<AmbientParticles, 'birthWindow' | 'count' | 'countVariation' | 'singleParticle'>
  & Partial<Pick<AmbientParticles, 'singleReplenish' | 'life'>>, limit: number): number[] | null {
  const [start, end] = p.birthWindow!
  if (p.singleParticle) {
    const first = start + 1 / 60
    if (first > end) return []
    if (!p.singleReplenish || !p.life) return [first]
    const spacing = Math.ceil(p.life * 60) / 60
    const count = Math.floor((end - first) / spacing) + 1
    return count <= limit ? Array.from({ length: count }, (_, index) => first + index * spacing) : null
  }
  if (Math.floor(p.count * (end - start)) > limit) return null
  const births: number[] = []
  const steps = Math.ceil((end - start) * 60)
  // A stalled or malicious asset cannot spend an unbounded number of simulation steps.
  if (!Number.isSafeInteger(steps) || steps > 60 * 1024) return null
  let pending = 0
  for (let step = 0; step < steps; step++) {
    const from = start + step / 60
    const to = Math.min(end, start + (step + 1) / 60)
    pending += (p.count + p.countVariation * hash(step)) * (to - from)
    const born = Math.floor(pending + 1e-9)
    if (births.length + born > limit) return null
    pending -= born
    for (let index = 0; index < born; index++) births.push(to)
  }
  return births
}

export function particleInstanceCount(p: AmbientParticles, limit = MAX_EMITTER_INSTANCES): number {
  if (p.nestedSource) return makeNestedBirths(p, mapBurstBirths, limit)?.length ?? limit + 1
  if (p.layerLoop) return mapParticleLoopBirths(p.birthWindow!, p.layerLoop, p.count, p.countVariation, limit, hash)?.length ?? limit + 1
  if (p.mapSingleCycle) return mapBurstBirths(p, limit)?.length ?? limit + 1
  if (p.spawnWindow) return Math.floor(p.count * (p.spawnWindow[1] - p.spawnWindow[0]))
  if (p.birthWindow || !p.countVariation) return Math.max(1, Math.ceil(p.count * (p.life + p.lifeVariation)))
  const windows = particleWindows(p)
  if (windows > limit) return limit + 1
  let total = 0
  for (let window = 0; window < windows; window++) {
    total += windowInstances(p, window)
    if (total > limit) return limit + 1
  }
  return total
}

export function particleCycle(p: AmbientParticles, instances: number): number {
  if (p.spawnWindow) return p.duration
  if (p.countVariation && !p.birthWindow) return particleWindows(p)
  return instances / p.count
}

export function buildParticleGeometry(p: AmbientParticles) {
  const childBirths = p.nestedSource ? makeNestedBirths(p, mapBurstBirths, MAX_EMITTER_INSTANCES) : null
  const burstBirths = p.layerLoop
    ? mapParticleLoopBirths(p.birthWindow!, p.layerLoop, p.count, p.countVariation, MAX_EMITTER_INSTANCES, hash)
    : p.mapSingleCycle && !p.nestedSource ? mapBurstBirths(p, MAX_EMITTER_INSTANCES) : null
  const instances = childBirths?.length ?? burstBirths?.length ?? particleInstanceCount(p)
  if (!Number.isSafeInteger(instances) || instances <= 0 || instances > MAX_EMITTER_INSTANCES) {
    throw new RangeError('Ambient particle emitter instance budget exceeded')
  }
  const nested = childBirths && prepareNestedGeometry(p, childBirths, hash)
  const spawn = new Float32Array(instances * 3)
  const motion = new Float32Array(instances * 4)
  const state = new Float32Array(instances * 4)
  const spin = new Float32Array(instances), frame = new Float32Array(instances)
  const windColumns = p.frequencyWinds && new Float32Array(instances)
  const tint = p.birthTint && new Float32Array(instances * 4)
  const sizeY = new Float32Array(instances)
  const windowed = !p.spawnWindow && !p.birthWindow && p.countVariation > 0
  const windowCounts: number[] = []
  if (windowed) {
    for (let window = 0; window < particleWindows(p); window++) windowCounts.push(windowInstances(p, window))
  }
  let window = 0
  let windowStart = 0
  // Calls walk the geometry slots in order, so each age window is visited once.
  function birthPhase(i: number): number {
    if (nested) return nested.time(i)
    if (burstBirths) return burstBirths[i]
    if (p.spawnWindow) return p.spawnWindow[0] + (i + 1) / p.count
    if (p.birthWindow) return p.birthWindow[0] + (i + 1) / p.count
    if (windowed) {
      if (i >= windowStart + windowCounts[window]) {
        windowStart += windowCounts[window]
        window += 1
      }
      return window + (i - windowStart) / windowCounts[window]
    }
    return i / p.count
  }
  const quaternion = p.basis && p.basis.every(Number.isFinite)
    ? new THREE.Quaternion().fromArray(p.basis).normalize() : new THREE.Quaternion()
  if (p.emissionBasis) quaternion.multiply(new THREE.Quaternion().fromArray(p.emissionBasis).normalize())
  const radial = new THREE.Vector3()
  const vector = new THREE.Vector3()
  for (let i = 0; i < instances; i++) {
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
      // DAVA PrepareEmitterParameters uses Lerp(inner, outer, sqrt(random)) for SPHERE volume.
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
      (p.size[0] + p.sizeVariation[0] * hash(i)) * (nested?.sizeMultiplier(i, 0) ?? 1),
      p.rotation + p.rotationVariation * hash(i),
    ], i * 4)
    let spinValue = p.spinVariation === undefined
      ? p.spin * hash(i)
      : p.spin + p.spinVariation * hash(i)
    if (p.randomSpinDirection && hash(i + 0.5) < 0.5) spinValue = -spinValue
    spin[i] = spinValue
    sizeY[i] = (p.size[1] + p.sizeVariation[1] * hash(i)) * (nested?.sizeMultiplier(i, 1) ?? 1)
    if (windColumns) windColumns[i] = Math.floor(hash(i + 0.73) * windNoiseSize)
    if (tint && p.birthTint) tint.set(p.birthTint.map(channel => Math.trunc(birthChannel(channel, hash(i + 0.31)) * 255) / 255), i * 4)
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
  if (windColumns) geometry.setAttribute('aWindColumn', new THREE.InstancedBufferAttribute(windColumns, 1))
  if (tint) geometry.setAttribute('aBirthTint', new THREE.InstancedBufferAttribute(tint, 4))
  geometry.instanceCount = instances
  if (nested) geometry.setAttribute('aNestedParent', new THREE.InstancedBufferAttribute(nested.childPath, 3))
  return { geometry, instances, nestedPaths: nested?.paths }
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

export async function buildAmbientParticles(gltf: ParsedGltf, activeVariant: string | null = null) {
  const entries: unknown = gltf.scene.userData.ambientParticles
  const group = new THREE.Group()
  group.name = 'AmbientParticles'
  const materials: THREE.ShaderMaterial[] = []
  const parser = gltf.parser
  if (!parser || !Array.isArray(entries)) return { group, materials }
  const textures = new Map<number, Promise<THREE.Texture | null>>()
  let remaining = MAX_SCENE_INSTANCES
  for (const entry of entries) {
    if (!matchesMapVariant(entry, activeVariant) || !particlesEntry(entry)) continue
    const orientations = [1, 2, 4, 8].filter(bit => (entry.orientation ?? 1) & bit)
    const limit = Math.min(MAX_EMITTER_INSTANCES, Math.floor(remaining / orientations.length))
    const instances = particleInstanceCount(entry, limit)
    if (!Number.isSafeInteger(instances) || instances <= 0 || instances > limit) continue
    const cost = instances * orientations.length

    let geometry: THREE.InstancedBufferGeometry | undefined
    let nestedPaths: NestedPaths | undefined
    const meshes: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>[] = []
    try {
      let loading = textures.get(entry.texture)
      if (!loading) {
        loading = Promise.resolve().then(() => parser.getDependency('texture', entry.texture)).catch(() => null)
        textures.set(entry.texture, loading)
      }
      const texture = await loading
      if (!texture) continue
      const built = buildParticleGeometry(entry)
      geometry = built.geometry
      nestedPaths = built.nestedPaths
      const jitter = entry.layerLoop?.startJitter
      const offset = entry.offset + (jitter ? hash(jitter[0]) * jitter[1] : 0)
      // The native loop draws each enabled bit even when isLong replaces its basis.
      for (const orientation of orientations) {
        const material = makeParticleMaterial({ ...entry, orientation, offset }, texture, particleCycle(entry, instances), nestedPaths)
        material.userData.startEvent = entry.startEvent
        if (entry.destructibleId !== undefined) registerMapDestructionParticle(material, entry.destructibleId, offset)
        if (entry.mapSingleCycle && entry.birthWindow) {
          material.userData.mapSoftDepthEnd = entry.birthWindow[1] + (entry.nestedSource?.source.birthWindow[1] ?? 0) + entry.life + entry.lifeVariation
        }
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
      nestedPaths?.texture.dispose()
      for (const mesh of meshes) mesh.material.dispose()
    }
  }
  return { group, materials }
}