import { speedWindows, type SpeedHistory } from './attachmentSpeedRates.js'
import { fixedBirthWindow } from './mapParticleWindow.js'
import { bindEffectCues, bindParticleWindow, type EffectCues } from './mapEffectClock.js'
import { hash, vanDerCorput, mapBurstBirths, planBurst, prepareBurst, type ParentBurst } from './attachmentParticleBirths.js'
import { makeNestedBirths, prepareNestedGeometry, sampleParticleLine, type NestedSource, type OverLifeForce, type NestedPaths } from './mapNestedParticles.js'
import { windNoiseSize, type FrequencyWind } from '../particleWindNoise.js'
import { mapParticleLoopBirths, type MapParticleLoop } from './mapParticleLoops.js'
import { makeParticleMaterial } from './ambientParticleShaders.js'
import * as THREE from 'three'
import { disposeTexture } from '../materialDispose.js'
import { pointAttributes, type PointGravity } from './attachmentPointGravity.js'
import { bindPointClock, pointSlots } from './attachmentPointClock.js'
import { rateSlots } from './attachmentFlowRate.js'
import { particleAtlasViews, particleTextureLoader, disposeBuiltGroup, disposeParticleMaterial } from './particleTextures.js'
import { bindDetachedClock, detachedBirths } from './attachmentBurstClock.js'
import { placeDetachedBirths, type DetachedBurst } from './attachmentBurstGeometry.js'
import { matchesMapVariant } from '../variantFilter.js'
import type { AlphaSegments } from './attachmentAlphaCurve.js'
import type { ParsedGltf } from '../sceneryAssembly.js'
import type { ParticleBlend } from './particleBlending.js'
import { MAX_EMITTER_INSTANCES, particlesEntry, type Pair, type Vec3, type Wind } from './ambientParticleSchema.js'

// Particle layers use the replay clock, per-particle hashes for client RNG
// draws, and fixed 1/60 s wind integration for deterministic seeking.

type Frame = number[] // [atlasU, atlasV, atlasW, atlasH, trimX, trimY, trimW, trimH]
type Shape = 'point' | 'disc' | 'ring' | 'rect' | 'sphere'

export interface AmbientParticles {
  /** Finite parent displacement in emitter space, sampled at 60 Hz. */
  parentPath?: Vec3[]
  parentBurst?: ParentBurst
  distanceRate?: number
  turbulenceCurve?: AlphaSegments
  environmentFog?: true
  texture: number
  pointGravity?: PointGravity
  detachedBurst?: DetachedBurst
  flow?: { texture: number; speed: number; strength: number }
  noise?: { texture: number; scale: number; scroll: Pair; erosion: AlphaSegments }
  shape: Shape
  position: Vec3
  frames: Frame[]
  rectSize?: Vec3
  sphereSurface?: boolean
  velocityDirection?: 'radial' | 'horizontal'
  count: number
  countVariation: number
  countSegments?: AlphaSegments
  countVariationSegments?: AlphaSegments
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
  rotationVariationJitter?: number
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
  constantForces?: { mode: number; power: Vec3; window: Pair; gravitySegments?: AlphaSegments }[]
  spawnWindow?: Pair
  clearOnRestart?: true
  // One mount-space translation and quaternion per birth in a finite window.
  socketBirthPoses?: number[][]
  socketForces?: { frequency: number; values: Vec3[] }
  socketStepPoses?: number[][]
  birthWindow?: Pair
  mapSingleCycle?: true
  layerLoop?: MapParticleLoop
  stretchVelocity?: Pair
  /** A live attachment joint supplies translation and rotation, never the velocity scale. */
  socketStretch?: true
  pivot?: Pair
  particleGravity?: Pair[]
  frequencyWinds?: FrequencyWind[]
  orderedWorldForces?: 1
  birthSpeed?: Pair[]
  birthTint?: [Pair[], Pair[], Pair[], Pair[]]
  nestedSource?: NestedSource
  overLifeForce?: OverLifeForce
  repeatCount?: number
  prewarm?: number
  /** Steady map rows: repeat force/wind layer-time windows on this period. */
  forceCycle?: number
  sizeOverLife: Pair[]
  sizeOverLifeY?: Pair[]
  spinOverLife?: Pair[]
  velocityOverLife?: Pair[]
  velocitySegments?: AlphaSegments
  colorOverLife?: Pair[][]
  frameFPS?: number
  loopFrames?: boolean
  blendFrames?: boolean
  randomFrameOnStart?: boolean
  animSpeedOverLife?: Pair[]
  duration: number
  offset: number
  effectCues?: EffectCues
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

// Cap buffer memory and draw work before allocating any emitter data.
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

function explicitBirths(p: AmbientParticles) {
  return p.mapSingleCycle || p.countSegments !== undefined
}

export function particleInstanceCount(p: AmbientParticles, limit = MAX_EMITTER_INSTANCES): number {
  if (p.parentBurst) return planBurst(p, limit)?.length ?? limit + 1
  if (p.nestedSource) return makeNestedBirths(p, mapBurstBirths, limit)?.length ?? limit + 1
  if (p.layerLoop) return mapParticleLoopBirths(p.birthWindow!, p.layerLoop, p.count, p.countVariation, limit, hash)?.length ?? limit + 1
  if (explicitBirths(p)) return mapBurstBirths(p, limit)?.length ?? limit + 1
  if (p.spawnWindow) return Math.floor(p.count * (p.spawnWindow[1] - p.spawnWindow[0]))
  if (p.detachedBurst) return detachedBirths(p, limit)?.length ?? 0
  if (p.pointGravity) return pointSlots(p)
  if (p.flow || p.noise) return rateSlots(p)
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
  if (p.spawnWindow || p.distanceRate || p.countSegments) return p.duration
  if (p.countVariation && !p.birthWindow) return particleWindows(p)
  return instances / p.count
}

export function buildParticleGeometry(p: AmbientParticles, initial?: Float32Array) {
  const planned = p.parentBurst ? planBurst(p, MAX_EMITTER_INSTANCES) : null
  const childBirths = p.nestedSource ? makeNestedBirths(p, mapBurstBirths, MAX_EMITTER_INSTANCES) : null
  const socketSteps: number[] | undefined = p.socketStepPoses && []
  const detached = p.detachedBurst && detachedBirths(p, MAX_EMITTER_INSTANCES)
  if (detached) initial = Float32Array.from(detached, b => b.tick / 60)
  const burstBirths = p.layerLoop
    ? mapParticleLoopBirths(p.birthWindow!, p.layerLoop, p.count, p.countVariation, MAX_EMITTER_INSTANCES, hash)
    : initial ?? (explicitBirths(p) && !p.nestedSource && !p.parentBurst ? mapBurstBirths(p, MAX_EMITTER_INSTANCES, socketSteps) : null)
  const instances = planned?.length ?? childBirths?.length ?? burstBirths?.length ?? particleInstanceCount(p)
  if (!Number.isSafeInteger(instances) || instances <= 0 || instances > MAX_EMITTER_INSTANCES) {
    throw new RangeError('Ambient particle emitter instance budget exceeded')
  }
  const free = planned && prepareBurst(p, planned)
  const nested = childBirths && prepareNestedGeometry(p, childBirths, hash)
  const spawn = new Float32Array(instances * 3)
  const motion = new Float32Array(instances * 4)
  const state = new Float32Array(instances * 4)
  const spin = new Float32Array(instances), frame = new Float32Array(instances)
  const windColumns = p.frequencyWinds && new Float32Array(instances)
  const windPercent = p.orderedWorldForces && new Float32Array(instances)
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
    if (free) return free[i].at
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
  const birthRotation = new THREE.Quaternion()
  const radial = new THREE.Vector3()
  const vector = new THREE.Vector3()
  function fill(i: number, slot: number) {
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
    const pose = socketSteps ? p.socketStepPoses![socketSteps[i]] : free?.[i].pose ?? p.socketBirthPoses?.[i]
    if (pose) {
      birthRotation.fromArray(pose, 3).normalize()
      vector.applyQuaternion(birthRotation)
      vector.x += pose[0]
      vector.y += pose[1]
      vector.z += pose[2]
    }
    const born = birthPhase(slot)
    if (p.parentPath) {
      // A free child inherits only the displacement at birth. Once the
      // parent retires, the last valid sample remains available.
      const path = p.parentPath
      const frame = Math.min(born * 60, path.length - 1)
      const left = Math.floor(frame)
      const a = path[left], b = path[Math.min(left + 1, path.length - 1)]
      vector.x += THREE.MathUtils.lerp(a[0], b[0], frame - left)
      vector.y += THREE.MathUtils.lerp(a[1], b[1], frame - left)
      vector.z += THREE.MathUtils.lerp(a[2], b[2], frame - left)
    }
    spawn.set([vector.x, vector.y, vector.z], slot * 3)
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
    if (pose) vector.applyQuaternion(birthRotation)
    const speed = p.birthSpeed ? sampleParticleLine(p.birthSpeed, born) : p.speed
    motion.set([vector.x, vector.y, vector.z, speed + p.speedVariation * hash(i)], slot * 4)
    // Sample the signed property amplitude before the independent birth multiplier.
    const variation = p.rotationVariationJitter === undefined ? p.rotationVariation
      : p.rotationVariation + (2 * hash(i + 0.125) - 1) * p.rotationVariationJitter
    state.set([
      born,
      p.life + p.lifeVariation * hash(i),
      (p.size[0] + p.sizeVariation[0] * hash(i)) * (free?.[i].size[0] ?? nested?.sizeMultiplier(i, 0) ?? 1),
      p.rotation + variation * hash(i),
    ], slot * 4)
    let spinValue = p.spinVariation === undefined
      ? p.spin * hash(i)
      : p.spin + p.spinVariation * hash(i)
    if (p.randomSpinDirection && hash(i + 0.5) < 0.5) spinValue = -spinValue
    spin[slot] = spinValue
    sizeY[slot] = (p.size[1] + p.sizeVariation[1] * hash(i)) * (free?.[i].size[1] ?? nested?.sizeMultiplier(i, 1) ?? 1)
    if (windColumns) windColumns[slot] = Math.floor(hash(i + 0.73) * windNoiseSize)
    // The table has only 59 columns. Keep its legacy lookup and draw
    // the ordered wind's backward probability separately on [0, 100).
    if (windPercent) windPercent[slot] = Math.floor(hash(i + 0.37) * 100)
    if (tint && p.birthTint) tint.set(p.birthTint.map(channel => Math.trunc(sampleParticleLine(channel, hash(i + 0.31)) * 255) / 255), slot * 4)
    frame[slot] = p.randomFrameOnStart ? Math.floor(hash(i + 0.25) * p.frames.length) : 0
  }
  for (let slot = 0; slot < instances; slot++) fill(slot, slot)
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.setIndex(new THREE.BufferAttribute(QUAD_INDICES, 1))
  geometry.setAttribute('position', new THREE.BufferAttribute(QUAD_POSITIONS, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(QUAD_UVS, 2))
  geometry.setAttribute('aSpawn', new THREE.InstancedBufferAttribute(spawn, 3))
  geometry.setAttribute('aMotion', new THREE.InstancedBufferAttribute(motion, 4))
  geometry.setAttribute('aState', new THREE.InstancedBufferAttribute(state, 4))
  geometry.setAttribute('aSpin', new THREE.InstancedBufferAttribute(spin, 1))
  geometry.setAttribute('aSizeY', new THREE.InstancedBufferAttribute(sizeY, 1))
  geometry.setAttribute('aFrame', new THREE.InstancedBufferAttribute(frame, 1))
  if (windColumns) geometry.setAttribute('aWindColumn', new THREE.InstancedBufferAttribute(windColumns, 1))
  if (windPercent) geometry.setAttribute('aWindPercent', new THREE.InstancedBufferAttribute(windPercent, 1))
  if (tint) geometry.setAttribute('aBirthTint', new THREE.InstancedBufferAttribute(tint, 4))
  geometry.instanceCount = instances
  if (detached) placeDetachedBirths(p, geometry, detached)
  if (nested) geometry.setAttribute('aNestedParent', new THREE.InstancedBufferAttribute(nested.childPath, 3))
  const point = p.pointGravity && pointAttributes(geometry, p.pointGravity, !!p.randomSpinDirection)
  function refill(first: number, stride = 1) {
    // Reconstruct the entire derived state from the source birth ordinal,
    // including frame, tint, rotation and size. Ring indices are not seeds.
    for (let slot = 0; slot < geometry.instanceCount; slot++) {
      fill(first + stride * slot, slot)
      point?.(first + stride * slot, slot)
    }
    for (const attribute of Object.values(geometry.attributes)) {
      if (attribute instanceof THREE.InstancedBufferAttribute) attribute.needsUpdate = true
    }
  }
  return { geometry, instances, nestedPaths: nested?.paths, refill }
}

const QUAD_POSITIONS = new Float32Array(12)
const QUAD_UVS = new Float32Array([0, 1, 1, 1, 0, 0, 1, 0])
const QUAD_INDICES = new Uint16Array([0, 2, 1, 1, 2, 3])

export interface AmbientParticleBuildOptions {
  stale?: () => boolean
  onProgress?: () => void
  /** Map scene GLBs: steady rows repeat authored force windows per effect cycle. */
  mapParticles?: boolean
  speedHistory?: SpeedHistory
  allowDetached?: boolean
}

function mapForceCycle(entry: AmbientParticles, mapParticles: boolean): number | undefined {
  if (entry.forceCycle !== undefined) return entry.forceCycle
  const steady = mapParticles && !explicitBirths(entry) && !entry.layerLoop
    && !!(entry.frequencyWinds?.length || entry.constantForces?.length || entry.simpleForce)
  return steady ? entry.duration : undefined
}

export async function buildAmbientParticles(
  gltf: ParsedGltf,
  activeVariant: string | null = null,
  options: AmbientParticleBuildOptions = {},
) {
  const { ambientParticles, wotbNestedRates } = gltf.scene.userData
  const entries: unknown[] = Array.isArray(ambientParticles)
    ? ambientParticles.filter(entry => entry?.parentPath === undefined && entry?.parentBurst === undefined) : []
  if (wotbNestedRates?.schema === 1 && Array.isArray(wotbNestedRates.layers)) {
    for (const row of wotbNestedRates.layers) if (row?.parentPath !== undefined || row?.parentBurst !== undefined) entries.push(row)
  }
  const speeds = speedWindows(options.mapParticles ? undefined : gltf.scene.userData.wotbSpeedRates, options.speedHistory)
  entries.push(...speeds.keys())
  const { wotbDetachedRates: detached, gunEffectEnd, wotbAttachmentRelayPeriod,
    wotbAttachmentParticleLoop, wotbAttachmentHideAt } = gltf.scene.userData
  const boundary = entries.length
  if (options.allowDetached !== false && !options.mapParticles && detached?.schema === 1
      && [gunEffectEnd, wotbAttachmentRelayPeriod, wotbAttachmentParticleLoop, wotbAttachmentHideAt].every(v => v === undefined)
      && Array.isArray(detached.layers) && detached.layers.length <= 16) entries.push(...detached.layers)
  const group = new THREE.Group()
  group.name = 'AmbientParticles'
  const materials: THREE.ShaderMaterial[] = []
  const parser = gltf.parser
  if (!parser || !entries.length || options.stale?.()) return { group, materials }
  const candidates: { entry: AmbientParticles; orientations: number[]; window?: ReturnType<typeof fixedBirthWindow> }[] = []
  for (const [i, entry] of entries.entries()) {
    if (!matchesMapVariant(entry, activeVariant) || !particlesEntry(entry)) continue
    if ((i >= boundary) !== (entry.detachedBurst !== undefined)) continue
    if (entry.pointGravity && (options.mapParticles || gltf.scene.userData.gunEffectEnd !== undefined)) continue
    const orientations = [1, 2, 4, 8].filter(bit => (entry.orientation ?? 1) & bit)
    const maxPerEmitter = Math.min(MAX_EMITTER_INSTANCES, Math.floor(MAX_SCENE_INSTANCES / orientations.length))
    const window = options.mapParticles ? fixedBirthWindow(entry, maxPerEmitter) : undefined
    const instances = speeds.get(entry)?.initial.length ?? window?.initial.length ?? particleInstanceCount(entry, maxPerEmitter)
    if (!Number.isSafeInteger(instances) || instances <= 0 || instances > maxPerEmitter) continue
    candidates.push({ entry, orientations, window })
  }
  const loadTexture = particleTextureLoader(gltf.scene, parser)
  const atlasView = particleAtlasViews(gltf.scene)
  // 并发预取所有候选粒子的去重纹理索引，保持首次出现顺序
  for (const { entry } of candidates) {
    loadTexture(entry.texture)
    const map = entry.flow ?? entry.noise
    if (map) loadTexture(map.texture)
  }
  let remaining = MAX_SCENE_INSTANCES
  let builtEntries = 0
  for (const { entry, orientations, window } of candidates) {
    if (options.stale?.()) {
      disposeBuiltGroup(group, materials)
      return { group, materials }
    }
    const limit = Math.min(MAX_EMITTER_INSTANCES, Math.floor(remaining / orientations.length))
    const instances = speeds.get(entry)?.initial.length ?? window?.initial.length ?? particleInstanceCount(entry, limit)
    if (!Number.isSafeInteger(instances) || instances <= 0 || instances > limit) continue
    const cost = instances * orientations.length

    let geometry: THREE.InstancedBufferGeometry | undefined
    let nestedPaths: NestedPaths | undefined
    const meshes: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>[] = []
    const createdMaterials: THREE.ShaderMaterial[] = []
    try {
      const texture = await loadTexture(entry.texture)
      const map = entry.flow ?? entry.noise
      const auxiliary = map && await loadTexture(map.texture)
      if (options.stale?.()) {
        disposeBuiltGroup(group, materials)
        return { group, materials }
      }
      if (!texture || (map && !auxiliary)) continue
      const speed = speeds.get(entry)
      const built = buildParticleGeometry(entry, speed?.initial ?? window?.initial)
      geometry = built.geometry
      const sample = window?.bind(geometry.getAttribute('aState'))
      const speedPhase = speed?.bind(geometry, built.refill)
      nestedPaths = built.nestedPaths
      const jitter = entry.layerLoop?.startJitter
      const offset = entry.offset + (jitter ? hash(jitter[0]) * jitter[1] : 0)
      // The native loop draws each enabled bit even when isLong replaces its basis.
      for (const orientation of orientations) {
        const material = makeParticleMaterial({
          ...entry, orientation, offset,
          forceCycle: mapForceCycle(entry, options.mapParticles === true),
        }, texture, particleCycle(entry, instances), nestedPaths, auxiliary, atlasView)
        bindEffectCues(material, entry)
        if (entry.pointGravity) bindPointClock(entry, geometry, material, built.refill)
        if (entry.detachedBurst) bindDetachedClock(entry, material)
        if (sample) bindParticleWindow(material, sample)
        if (speedPhase) {
          material.userData.speedRate = true
          bindParticleWindow(material, time => { material.uniforms.uTime.value = speedPhase(time) })
        }
        createdMaterials.push(material)
        material.userData.startEvent = entry.startEvent
        if (entry.destructibleId !== undefined) {
          material.userData.destructibleId = entry.destructibleId
          material.uniforms.uTime.value = -1
        }
        if (explicitBirths(entry) && entry.birthWindow) {
          material.userData.mapSoftDepthEnd = entry.birthWindow[1] + (entry.parentBurst?.parents.at(-1)?.at ?? entry.nestedSource?.source.birthWindow[1] ?? 0) + entry.life + entry.lifeVariation
        }
        const mesh = new THREE.Mesh(geometry, material)
        if (entry.parentPath || entry.parentBurst) mesh.userData.nestedRate = true
        if (entry.parentBurst) mesh.userData.parentBurst = true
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
      builtEntries++
      options.onProgress?.()
    } catch {
      geometry?.dispose()
      const released = new Set<object>()
      disposeTexture(nestedPaths?.texture, released)
      for (const material of createdMaterials) disposeParticleMaterial(material, released)
    }
  }
  return { group, materials, builtEntries }
}
