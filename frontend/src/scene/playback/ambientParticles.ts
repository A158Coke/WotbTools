import { makeNestedBirths, prepareNestedGeometry, type NestedSource, type OverLifeForce, type NestedPaths } from './mapNestedParticles.js'
import { windNoiseSize, type FrequencyWind } from '../particleWindNoise.js'
import { mapParticleLoopBirths, type MapParticleLoop } from './mapParticleLoops.js'
import { makeParticleMaterial } from './ambientParticleShaders.js'
import * as THREE from 'three'
import { registerTextureDependency } from '../materialDispose.js'
import { matchesMapVariant } from '../variantFilter.js'
import type { AlphaSegments } from './attachmentAlphaCurve.js'
import type { ParsedGltf } from '../sceneryAssembly.js'
import type { ParticleBlend } from './particleBlending.js'
import { particlesEntry, type Pair, type Vec3, type Wind } from './ambientParticleSchema.js'

// Particle layers use the replay clock, per-particle hashes for client RNG
// draws, and fixed 1/60 s wind integration for deterministic seeking.

type Frame = number[] // [atlasU, atlasV, atlasW, atlasH, trimX, trimY, trimW, trimH]
type Shape = 'point' | 'disc' | 'ring' | 'rect' | 'sphere'

export interface AmbientParticles {
  /** Finite parent displacement in emitter space, sampled at 60 Hz. */
  parentPath?: Vec3[]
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
  // One mount-space translation and quaternion per birth in a finite window.
  socketBirthPoses?: number[][]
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
  /** Steady map rows: repeat force/wind layer-time windows on this period. */
  forceCycle?: number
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

function birthChannel(keys: Pair[], t: number): number {
  const next = keys.findIndex(([time]) => time > t)
  if (next < 0) return keys[keys.length - 1][1]
  if (next === 0) return keys[0][1]
  const a = keys[next - 1], b = keys[next]
  return THREE.MathUtils.lerp(a[1], b[1], (t - a[0]) / (b[0] - a[0]))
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
  const birthRotation = new THREE.Quaternion()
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
    const pose = p.socketBirthPoses?.[i]
    if (pose) {
      birthRotation.fromArray(pose, 3).normalize()
      vector.applyQuaternion(birthRotation)
      vector.x += pose[0]
      vector.y += pose[1]
      vector.z += pose[2]
    }
    const born = birthPhase(i)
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
    if (pose) vector.applyQuaternion(birthRotation)
    motion.set([vector.x, vector.y, vector.z, p.speed + p.speedVariation * hash(i)], i * 4)
    state.set([
      born,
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
  if (tint) geometry.setAttribute('aBirthTint', new THREE.InstancedBufferAttribute(tint, 4))
  geometry.instanceCount = instances
  if (nested) geometry.setAttribute('aNestedParent', new THREE.InstancedBufferAttribute(nested.childPath, 3))
  return { geometry, instances, nestedPaths: nested?.paths }
}

const QUAD_POSITIONS = new Float32Array(12)
const QUAD_UVS = new Float32Array([0, 1, 1, 1, 0, 0, 1, 0])
const QUAD_INDICES = new Uint16Array([0, 2, 1, 1, 2, 3])

export interface AmbientParticleBuildOptions {
  stale?: () => boolean
  onProgress?: () => void
  /** Map scene GLBs: steady rows repeat authored force windows per effect cycle. */
  mapParticles?: boolean
}

function mapForceCycle(entry: AmbientParticles, mapParticles: boolean): number | undefined {
  if (entry.forceCycle !== undefined) return entry.forceCycle
  const steady = mapParticles && !entry.mapSingleCycle && !entry.layerLoop
    && !!(entry.frequencyWinds?.length || entry.constantForces?.length || entry.simpleForce)
  return steady ? entry.duration : undefined
}

function disposeParticleMaterial(material: THREE.ShaderMaterial) {
  for (const key of ['uFrameRects', 'uWindNoise', 'uNestedPaths'] as const) {
    const tex = material.uniforms[key]?.value
    if (tex instanceof THREE.Texture) tex.dispose()
  }
  material.dispose()
}

function disposeBuiltGroup(group: THREE.Group, materials: THREE.ShaderMaterial[]) {
  const geometries = new Set<THREE.BufferGeometry>()
  for (const child of group.children) {
    const mesh = child as THREE.Mesh
    if (mesh.geometry) geometries.add(mesh.geometry)
  }
  for (const material of materials) disposeParticleMaterial(material)
  for (const geometry of geometries) geometry.dispose()
  group.clear()
  materials.length = 0
}

export async function buildAmbientParticles(
  gltf: ParsedGltf,
  activeVariant: string | null = null,
  options: AmbientParticleBuildOptions = {},
) {
  const { ambientParticles, wotbNestedRates } = gltf.scene.userData
  const entries: unknown[] = Array.isArray(ambientParticles)
    ? ambientParticles.filter(entry => entry?.parentPath === undefined) : []
  if (wotbNestedRates?.schema === 1 && Array.isArray(wotbNestedRates.layers)) {
    for (const row of wotbNestedRates.layers) if (row?.parentPath !== undefined) entries.push(row)
  }
  const group = new THREE.Group()
  group.name = 'AmbientParticles'
  const materials: THREE.ShaderMaterial[] = []
  const parser = gltf.parser
  if (!parser || !entries.length || options.stale?.()) return { group, materials }
  const candidates: { entry: AmbientParticles; orientations: number[] }[] = []
  for (const entry of entries) {
    if (!matchesMapVariant(entry, activeVariant) || !particlesEntry(entry)) continue
    const orientations = [1, 2, 4, 8].filter(bit => (entry.orientation ?? 1) & bit)
    const maxPerEmitter = Math.min(MAX_EMITTER_INSTANCES, Math.floor(MAX_SCENE_INSTANCES / orientations.length))
    const instances = particleInstanceCount(entry, maxPerEmitter)
    if (!Number.isSafeInteger(instances) || instances <= 0 || instances > maxPerEmitter) continue
    candidates.push({ entry, orientations })
  }
  const textures = new Map<number, Promise<THREE.Texture | null>>()
  const loadTexture = (index: number) => {
    let loading = textures.get(index)
    if (!loading) {
      loading = Promise.resolve()
        .then(() => parser.getDependency('texture', index))
        .then((texture) => {
          if (texture instanceof THREE.Texture) registerTextureDependency(gltf.scene, texture)
          return texture
        })
        .catch(() => null)
      textures.set(index, loading)
    }
    return loading
  }
  // 并发预取所有候选粒子的去重纹理索引，保持首次出现顺序
  for (const { entry } of candidates) loadTexture(entry.texture)
  let remaining = MAX_SCENE_INSTANCES
  for (const { entry, orientations } of candidates) {
    if (options.stale?.()) {
      disposeBuiltGroup(group, materials)
      return { group, materials }
    }
    const limit = Math.min(MAX_EMITTER_INSTANCES, Math.floor(remaining / orientations.length))
    const instances = particleInstanceCount(entry, limit)
    if (!Number.isSafeInteger(instances) || instances <= 0 || instances > limit) continue
    const cost = instances * orientations.length

    let geometry: THREE.InstancedBufferGeometry | undefined
    let nestedPaths: NestedPaths | undefined
    const meshes: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>[] = []
    const createdMaterials: THREE.ShaderMaterial[] = []
    try {
      const texture = await loadTexture(entry.texture)
      if (options.stale?.()) {
        disposeBuiltGroup(group, materials)
        return { group, materials }
      }
      if (!texture) continue
      const built = buildParticleGeometry(entry)
      geometry = built.geometry
      nestedPaths = built.nestedPaths
      const jitter = entry.layerLoop?.startJitter
      const offset = entry.offset + (jitter ? hash(jitter[0]) * jitter[1] : 0)
      // The native loop draws each enabled bit even when isLong replaces its basis.
      for (const orientation of orientations) {
        const material = makeParticleMaterial({
          ...entry, orientation, offset,
          forceCycle: mapForceCycle(entry, options.mapParticles === true),
        }, texture, particleCycle(entry, instances), nestedPaths)
        createdMaterials.push(material)
        material.userData.startEvent = entry.startEvent
        if (entry.destructibleId !== undefined) {
          material.userData.destructibleId = entry.destructibleId
          material.uniforms.uTime.value = -1
        }
        if (entry.mapSingleCycle && entry.birthWindow) {
          material.userData.mapSoftDepthEnd = entry.birthWindow[1] + (entry.nestedSource?.source.birthWindow[1] ?? 0) + entry.life + entry.lifeVariation
        }
        const mesh = new THREE.Mesh(geometry, material)
        if (entry.parentPath) mesh.userData.nestedRate = true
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
      options.onProgress?.()
    } catch {
      geometry?.dispose()
      nestedPaths?.texture.dispose()
      for (const material of createdMaterials) disposeParticleMaterial(material)
    }
  }
  return { group, materials }
}
