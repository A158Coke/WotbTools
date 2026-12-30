import * as THREE from 'three'
import { curveValue, validAlphaSegments, type AlphaSegments } from '../playback/attachmentAlphaCurve.js'
import { hash } from '../playback/attachmentParticleBirths.js'
import { bindParticleWindow } from '../playback/mapEffectClock.js'
import { completedCycles, completedTicks, particleHz, ticksUntil } from '../playback/particleTicks.js'
import { pair, triple, type Pair, type Vec3 } from '../playback/ambientParticleSchema.js'
import { linearParticleSampler } from '../playback/particleTextures.js'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import type { MeshParticle } from './attachmentMeshParticles.js'

type Rect = [number, number, number, number]
export interface SparseMesh {
  name: string
  mesh: number
  matrix: number[]
  texture: number
  frames: Rect[]
  rect: Rect
  mask: { texture: number; frames: Rect[]; scale: Pair }
  uvScale: Pair
  uvSpeed: Pair
  orientation: 8
  ignoreWorldScale: true
  doubleSided: false
  backSide: false
  blend: 'additive'
  alphaSegments: AlphaSegments
  color: Vec3
  size: Vec3
  count: 0
  countVariation: number
  life: number
  duration: number
  offset: number
  prewarm: 0
  clearOnRestart: true
  repeatCount?: 1
  lod?: { distances: Rect; active: [boolean, boolean, boolean, boolean] }
}

const fields = new Set([
  'name', 'mesh', 'matrix', 'texture', 'frames', 'rect', 'mask', 'uvScale', 'uvSpeed', 'orientation',
  'ignoreWorldScale', 'doubleSided', 'backSide', 'blend', 'alphaSegments', 'color', 'size', 'count',
  'countVariation', 'life', 'duration', 'offset', 'prewarm', 'clearOnRestart', 'repeatCount', 'lod',
])
const full = (v: Rect) => Array.isArray(v) && v.length === 4 && v[0] === 0 && v[1] === 0 && v[2] === 1 && v[3] === 1
const frames = (f: Rect[]) => Array.isArray(f) && f.length === 1 && full(f[0])
const unit = (p: Pair) => pair(p) && p[0] === 1 && p[1] === 1
const bounded = (v: number) => Number.isFinite(v) && Math.abs(v) <= 1e6

function rigid(m: number[]) {
  if (!Array.isArray(m) || m.length !== 16 || !m.every(bounded)
      || m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1) return false
  const rotation = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().fromArray(m))
  const gram = rotation.clone().transpose().multiply(rotation)
  return rotation.determinant() > 0 && gram.elements.every((v, i) => Math.abs(v - (i % 4 === 0 ? 1 : 0)) <= 1e-4)
}

function validTiming(p: SparseMesh) {
  // At most one live particle. Even a just-under-one carry at the last
  // crossing cannot advance a second birth into the previous lifetime.
  return p.count === 0 && (p.countVariation === .5 || p.countVariation === 1)
    && Number.isFinite(p.life) && p.life > 0 && ticksUntil(p.life) <= particleHz / p.countVariation
    && Number.isInteger(p.duration) && p.duration >= 1 && p.duration <= 10000
    && p.clearOnRestart === true && p.prewarm === 0
    && (p.repeatCount === undefined ? p.offset === 0 : p.repeatCount === 1 && bounded(p.offset) && p.offset > 0)
}

function validAppearance(p: SparseMesh) {
  const a = p.alphaSegments, mask = p.mask, lod = p.lod
  if (!mask || typeof mask !== 'object' || !Object.keys(mask).every(k => ['texture', 'frames', 'scale'].includes(k))) return false
  return [p.mesh, p.texture, mask.texture].every(v => Number.isSafeInteger(v) && v >= 0)
    && p.texture !== mask.texture && full(p.rect) && frames(p.frames) && frames(mask.frames)
    && unit(mask.scale) && unit(p.uvScale) && pair(p.uvSpeed) && p.uvSpeed.every(bounded)
    && triple(p.color) && p.color.every(v => v >= 0 && v <= 1)
    && validAlphaSegments(a) && a.keys[0][0] === 0 && a.keys.at(-1)![0] <= 1
    && a.keys.every((k, i) => k.every(bounded) && (!i || k[0] > a.keys[i - 1][0]))
    && (lod === undefined || (!!lod && Array.isArray(lod.distances) && lod.distances.length === 4
      && lod.distances.every(v => bounded(v) && v >= 0) && Array.isArray(lod.active)
      && lod.active.length === 4 && lod.active.every(v => typeof v === 'boolean')))
}

export function validSparseMesh(value: unknown): value is SparseMesh {
  if (!value || typeof value !== 'object' || !Object.keys(value).every(k => fields.has(k))) return false
  const p = value as SparseMesh
  return typeof p.name === 'string' && p.orientation === 8 && p.ignoreWorldScale === true
    && p.doubleSided === false && p.backSide === false && p.blend === 'additive'
    && triple(p.size) && p.size.every(v => v === 1)
    && rigid(p.matrix) && validTiming(p) && validAppearance(p)
}

export function sparseJoint(model: THREE.Object3D, target: THREE.Object3D, parser: GLTF['parser'],
  plan = target.userData.wotbSparseMeshes) {
  if (!plan || !(target instanceof THREE.Bone) || target === model) return false
  const data = model.userData
  if ([data.gunEffectEnd, data.wotbAttachmentRelayPeriod, data.wotbAttachmentParticleLoop, data.wotbAttachmentHideAt]
    .some(v => v !== undefined)) return false
  // GLTFLoader may reduce its association map when loading another scene.
  // Its node extras still reference the original envelope in that case.
  const nodes = parser.json?.nodes, skins = parser.json?.skins
  if (!Array.isArray(nodes) || !Array.isArray(skins)) return false
  const index = parser.associations?.get(target)?.nodes ?? nodes.findIndex(n => n.extras?.wotbSparseMeshes === plan || n.extras?.wotbJointBursts === plan)
  const extrasAtNode = nodes[index]?.extras
  if (!Number.isSafeInteger(index) || index < 0
      || (extrasAtNode?.wotbSparseMeshes !== plan && extrasAtNode?.wotbJointBursts !== plan)) return false
  const owners = skins.filter(s => Array.isArray(s.joints) && s.joints.includes(index))
  if (owners.length !== 1) return false
  const { joints, extras } = owners[0], i = joints.indexOf(index)
  const ids = extras?.wotbJointUids
  if (!Array.isArray(ids) || ids.length !== joints.length || new Set(ids).size !== ids.length
      || joints.lastIndexOf(index) !== i || ids[i] !== plan.jointUid) return false
  let bound = false
  model.traverse(node => {
    if (node instanceof THREE.SkinnedMesh && node.skeleton?.bones[i] === target) bound = true
  })
  return bound
}

export function sparseMeshRows(node: THREE.Object3D, allowed: boolean): MeshParticle[] {
  const plan = node.userData.wotbSparseMeshes
  if (!allowed || !(node instanceof THREE.Bone) || plan?.schema !== 1 || typeof plan.jointUid !== 'string'
      || !plan.jointUid || !Array.isArray(plan.layers) || plan.layers.length > 16) return []
  return plan.layers.filter(validSparseMesh).map((p: SparseMesh): MeshParticle => ({
    name: p.name, mesh: p.mesh, matrix: p.matrix, texture: p.texture, rect: p.rect, frames: p.frames, mask: p.mask,
    alphaSegments: p.alphaSegments, alphaRamp: [], alphaSteps: 0, color: p.color, blend: p.blend,
    rate: 0, start: 0, end: p.duration, duration: p.duration, life: p.life, offset: p.offset,
    ignoreWorldScale: true, playOnce: p.repeatCount === 1, lod: p.lod, sparse: p,
  }))
}

export function sparseSamplers(texture: THREE.Texture, mask: THREE.Texture | null) {
  return !!mask && linearParticleSampler(texture, THREE.RepeatWrapping)
    && linearParticleSampler(mask, THREE.ClampToEdgeWrapping)
}

// One immutable list per accepted half-integer rate, shared across clocks.
// The remainder and a single 32-bit draw are always exact JS integers.
const tables = new Map<number, readonly number[]>()
export function sparseBirthTicks(variation: number): readonly number[] {
  if (variation !== .5 && variation !== 1) throw new RangeError('Invalid sparse rate')
  const cached = tables.get(variation)
  if (cached) return cached
  const births: number[] = []
  const unit = 2 ** 32, threshold = particleHz * unit / variation
  let remainder = 0
  for (let tick = 1; tick <= 10000 * particleHz; tick++) {
    remainder += hash(tick * 3 + 2) * unit
    if (remainder >= threshold) {
      remainder -= threshold
      births.push(tick)
    }
  }
  tables.set(variation, Object.freeze(births))
  return births
}

export function sparseAge(p: SparseMesh, time: number) {
  if (!Number.isFinite(time) || time < p.offset) return -1
  let cycle = p.repeatCount === 1 ? 0 : completedCycles(time, p.offset, p.duration)
  if (cycle && time === p.offset + cycle * p.duration) cycle--
  const origin = p.offset + cycle * p.duration
  const tick = Math.min(p.duration * particleHz, completedTicks(time, origin))
  const ticks = sparseBirthTicks(p.countVariation)
  let lo = 0, hi = ticks.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (ticks[mid] <= tick) lo = mid + 1
    else hi = mid
  }
  if (!lo) return -1
  const born = ticks[lo - 1], start = origin + born / particleHz
  const steps = ticksUntil(p.life)
  const death = steps / particleHz === p.life ? origin + (born + steps) / particleHz : start + p.life
  return time < death ? time - start : -1
}

export function bindSparseMesh(p: SparseMesh, material: THREE.ShaderMaterial) {
  const { uniforms } = material
  const [x, y, z] = p.size
  // Orientation 8 selects local Y, X and their cross product. Only the
  // center inherits the full joint scale in the shader.
  uniforms.uMotionBasis.value.set(0, y, 0, x, 0, 0, 0, 0, -z)
  uniforms.uSparseOpacity = { value: 0 }
  function sample(time: number) {
    const age = sparseAge(p, time)
    uniforms.uMeshTimeline.value.set(age, p.life, 0)
    if (age < 0) return
    const opacity = curveValue(p.alphaSegments, age / p.life)
    uniforms.uSparseOpacity.value = Math.trunc(255 * Math.min(1, Math.max(0, opacity))) / 255
    uniforms.uUvMotion.value.set(p.uvSpeed[0] * (1 + age), p.uvSpeed[1] * (1 + age), 0, 0)
  }
  sample(0)
  bindParticleWindow(material, sample)
}
