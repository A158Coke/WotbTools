import type { BufferGeometry } from 'three'
import { guaranteedBirth } from '../playback/attachmentBurstSchema.js'
import { validAlphaSegments, type AlphaSegments } from '../playback/attachmentAlphaCurve.js'
import { curve, pair, triple, type Pair, type Vec3 } from '../playback/ambientParticleSchema.js'
import { completedTicks, particleHz, ticksUntil } from '../playback/particleTicks.js'
import { detachedMeshSlots, type DetachedMeshMotion } from './detachedMeshMotion.js'

export { detachedMeshSlots }

type Rect = [number, number, number, number]
type Atlas = { texture: number; frames: Rect[] }
export type DetachedMesh = DetachedMeshMotion & Atlas & {
  name: string
  mesh: number
  rect: Rect
  color: Vec3
  position: Vec3
  repeatCount: 1
  doubleSided: true
  backSide: false
  environmentFog: true
  blend: 'additive'
  softDepthSlope: number
  uvScale: Pair
  alphaSegments: AlphaSegments
  mask: Atlas & { scale: Pair }
  vertexAnimation: Atlas & { masked: false; randomFrameOnStart: false }
  lod?: { distances: Rect; active: [boolean, boolean, boolean, boolean] }
}

const allowed = new Set([
  'detachedBurst', 'count', 'countVariation', 'duration', 'offset', 'repeatCount', 'life', 'lifeVariation',
  'radius', 'innerRadius', 'speed', 'speedVariation', 'velocityOverLife', 'size', 'sizeVariation',
  'sizeOverLife', 'position', 'angleVariation', 'orientation', 'emissionBasis', 'blend', 'color',
  'alphaSegments', 'doubleSided', 'backSide', 'environmentFog', 'softDepthSlope', 'lod', 'name', 'mesh',
  'texture', 'frames', 'rect', 'uvScale', 'uvSpeed', 'mask', 'vertexAnimation',
])

const bounded = (n: number) => Number.isFinite(n) && Math.abs(n) <= 1e6
const positive = (n: number) => bounded(n) && n > 0
const nonnegative = (n: number) => bounded(n) && n >= 0
const index = (n: number) => Number.isSafeInteger(n) && n >= 0
const rect = (r: Rect) => Array.isArray(r) && r.length === 4 && r[0] === 0 && r[1] === 0 && r[2] === 1 && r[3] === 1
const atlas = (a: Atlas) => a && index(a.texture) && Array.isArray(a.frames) && a.frames.length === 1 && rect(a.frames[0])
const unitScale = (v: Pair) => pair(v) && v[0] === 1 && v[1] === 1
const unitRotation = (v: number[]) => Array.isArray(v) && v.length === 4 && v.every(bounded)
  && Math.abs(Math.hypot(...v) - 1) < 1e-5

function validAtlas(p: DetachedMesh) {
  const vertex = p.vertexAnimation
  if (!atlas(p) || !atlas(p.mask) || !atlas(vertex) || !rect(p.rect)) return false
  const amplitude = vertex.overLife
  return new Set([p.texture, p.mask.texture, vertex.texture]).size === 3
    && unitScale(p.uvScale) && unitScale(vertex.scale) && pair(p.mask.scale) && p.mask.scale.every(positive)
    && [p.uvSpeed, p.mask.speed, vertex.speed].every(v => pair(v) && v.every(bounded) && v.every(Number.isInteger))
    && vertex.masked === false && vertex.randomFrameOnStart === false && positive(vertex.amplitude)
    && validAlphaSegments(amplitude) && amplitude.keys.length === 1 && amplitude.hold[0] === 0
    && amplitude.keys[0].every((v, i) => v === (i === 1 ? 1 : 0))
}

function validEmission(p: DetachedMesh) {
  const b = p.detachedBurst
  if (!b || b.schema !== 1 || !positive(b.finish) || b.finish > 10 || !nonnegative(b.gap)
      || !positive(b.end) || b.end < 1 / particleHz || b.end >= b.finish
      || completedTicks(b.finish) / particleHz !== b.finish) return false
  if (!Number.isInteger(p.count) || p.count <= 0 || !index(p.countVariation)
      || p.count + p.countVariation > 240 || detachedMeshSlots(p) > 64) return false
  if (!Array.isArray(b.poses) || b.poses.length !== ticksUntil(p.duration)) return false
  if (!b.poses.every(v => Array.isArray(v) && v.length === 7 && v.every(bounded) && unitRotation(v.slice(3)))) return false
  return guaranteedBirth(b, p.count)
}

function validKinematics(p: DetachedMesh) {
  return p.orientation === 8 && p.repeatCount === 1 && nonnegative(p.offset)
    && positive(p.life) && nonnegative(p.lifeVariation) && p.life + p.lifeVariation <= 3
    && positive(p.duration) && validEmission(p) && p.duration === p.detachedBurst.finish + p.life + p.lifeVariation
    && positive(p.radius) && nonnegative(p.innerRadius) && p.innerRadius < p.radius
    && nonnegative(p.speed) && nonnegative(p.speedVariation)
    && triple(p.position) && p.position.every(n => n === 0) && unitRotation(p.emissionBasis)
    && triple(p.angleVariation) && p.angleVariation.every(bounded)
    && [p.size, p.sizeVariation].every(v => triple(v) && v.every(nonnegative) && v.every(n => n === v[0]))
    && p.size[0] > 0
    && [p.velocityOverLife, p.sizeOverLife].every(c => curve(c, 1e6) && c[0][0] === 0 && c.at(-1)![0] <= 1)
}

function validAppearance(p: DetachedMesh) {
  const a = p.alphaSegments, lod = p.lod
  return p.blend === 'additive' && p.doubleSided === true && p.backSide === false
    && p.environmentFog === true && positive(p.softDepthSlope)
    && triple(p.color) && p.color.every(v => v >= 0 && v <= 1)
    && validAlphaSegments(a) && a.keys[0][0] === 0 && a.keys.at(-1)![0] <= 1
    && a.keys.every((k, i) => k.every(bounded) && (!i || k[0] > a.keys[i - 1][0]))
    && (lod === undefined || (!!lod && Array.isArray(lod.distances) && lod.distances.length === 4
      && lod.distances.every(nonnegative) && Array.isArray(lod.active) && lod.active.length === 4
      && lod.active.every(active => typeof active === 'boolean')))
}

export function validDetachedMesh(value: unknown): value is DetachedMesh {
  if (!value || typeof value !== 'object' || !Object.keys(value).every(k => allowed.has(k))) return false
  const p = value as DetachedMesh
  return typeof p.name === 'string' && index(p.mesh) && validKinematics(p) && validAppearance(p) && validAtlas(p)
}

export function detachedMeshGeometry(geometry: BufferGeometry) {
  const { position, normal, uv } = geometry.attributes
  const indices = geometry.index
  return !!indices && indices.count > 0 && indices.count % 3 === 0 && position?.itemSize === 3
    && normal?.itemSize === 3 && uv?.itemSize === 2 && !geometry.hasAttribute('color')
    && position.count > 0 && position.count === normal.count && position.count === uv.count
    && indices.array.every(i => i < position.count)
}
