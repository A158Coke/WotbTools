import * as THREE from 'three'
import { type AmbientParticles, buildParticleGeometry } from './ambientParticles.js'
import { makeParticleMaterial } from './ambientParticleShaders.js'
import { pair, triple, type Vec3, type Pair } from './ambientParticleSchema.js'
import { validAlphaSegments, type AlphaSegments } from './attachmentAlphaCurve.js'
import { alignParticleCone } from './attachmentBurstGeometry.js'
import { hash } from './attachmentParticleBirths.js'
import { completedTicks, firstTickAfter, particleHz, ticksUntil } from './particleTicks.js'
import { linearParticleSampler, particleTextureLoader } from './particleTextures.js'
import { bindParticleWindow } from './mapEffectClock.js'
import { registerSoftParticleClock } from '../particleDepth.js'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'

type JointBurst = {
  texture: number
  frames: number[][]
  position: Vec3
  basis: number[]
  direction: Vec3
  range: number
  count: number
  birthWindow: Pair
  duration: number
  life: number
  lifeVariation: number
  speed: number
  size: Pair
  sizeVariation: Pair
  pivot: Pair
  spinYZ: Pair
  variationYZ: Pair
  stretchVelocity: Pair
  softDepthSlope: number
  alphaSegments: AlphaSegments
  lod: NonNullable<AmbientParticles['lod']>
}

const fields = new Set(['texture', 'frames', 'position', 'basis', 'direction', 'range', 'count',
  'birthWindow', 'duration', 'life', 'lifeVariation', 'speed', 'size', 'sizeVariation', 'pivot',
  'spinYZ', 'variationYZ', 'stretchVelocity', 'softDepthSlope', 'alphaSegments', 'lod'])
const bounded = (n: number) => Number.isFinite(n) && Math.abs(n) <= 1e6
const positive = (n: number) => bounded(n) && n > 0
const unit = (v: number[], length: number) => Array.isArray(v) && v.length === length
  && v.every(bounded) && Math.abs(Math.hypot(...v) - 1) < 1e-6

function windowSize(p: JointBurst) {
  return completedTicks(p.birthWindow[1]) - completedTicks(p.birthWindow[0])
}

function timing(p: JointBurst) {
  if (!pair(p.birthWindow) || !positive(p.life) || !bounded(p.lifeVariation) || p.lifeVariation < 0
      || p.life + p.lifeVariation > 3 || !Number.isInteger(p.count) || p.count <= 0 || p.count > particleHz) return false
  const [start, end] = p.birthWindow
  return start > 0 && start < end && end <= 60 && windowSize(p) * p.count >= particleHz
    && positive(p.duration) && p.duration <= 10000 && end + p.life + p.lifeVariation <= p.duration
}

function appearance(p: JointBurst) {
  if (!Array.isArray(p.frames) || p.frames.length !== 1 || !Array.isArray(p.frames[0])
      || p.frames[0].length !== 8 || !p.frames[0].every(Number.isFinite)) return false
  const [u, v, w, h, x, y, a, b] = p.frames[0], alpha = p.alphaSegments
  return Number.isSafeInteger(p.texture) && p.texture >= 0 && positive(p.softDepthSlope)
    && u >= 0 && v >= 0 && u < u + w && v < v + h && u + w <= 1 && v + h <= 1
    && !x && !y && a === 1 && b === 1 && validAlphaSegments(alpha)
    && alpha.keys[0][0] === 0 && alpha.keys.at(-1)![0] <= 1
    && alpha.keys.every((k, i) => k.every(bounded) && (!i || k[0] > alpha.keys[i - 1][0]))
}

export function validJointBurst(value: unknown): value is JointBurst {
  if (!value || typeof value !== 'object' || !Object.keys(value).every(k => fields.has(k))) return false
  const p = value as JointBurst
  return timing(p) && appearance(p) && validTransform(p) && validCorners(p) && validLod(p.lod)
}

function validTransform(p: JointBurst) {
  return triple(p.position) && p.position.every(bounded)
    && unit(p.basis, 4) && unit(p.direction, 3) && bounded(p.range) && p.range >= 0 && p.range <= Math.PI
    && positive(p.speed) && p.speed >= 2 ** -23
}

function validCorners(p: JointBurst) {
  return pair(p.size) && p.size.every(positive)
    && pair(p.sizeVariation) && p.sizeVariation.every(v => bounded(v) && v >= 0)
    && pair(p.pivot) && p.pivot.every(n => Math.abs(n) <= 1)
    && [p.spinYZ, p.variationYZ].every(v => pair(v) && v.every(bounded))
    && pair(p.stretchVelocity) && positive(p.stretchVelocity[0]) && bounded(p.stretchVelocity[1]) && p.stretchVelocity[1] >= 0
}

function validLod(lod: JointBurst['lod']) {
  return !!lod && Array.isArray(lod.distances) && lod.distances.length === 4
    && lod.distances.every((v, i, list) => bounded(v) && v >= 0 && (!i || list[i - 1] <= v))
    && Array.isArray(lod.active) && lod.active.length === 4 && lod.active.every(b => typeof b === 'boolean')
}

// Strictly after start, through the last step at end. The first partial
// step earns full credit. There is at most one birth per active step.
export function jointBirthTicks(p: JointBurst) {
  const first = firstTickAfter(p.birthWindow[0])
  return Array.from({ length: Math.floor(windowSize(p) * p.count / particleHz) },
    (_, i) => first - 1 + Math.ceil((i + 1) * particleHz / p.count))
}

function bindClock(p: JointBurst, ticks: number[], g: THREE.InstancedBufferGeometry, m: THREE.ShaderMaterial) {
  const ages = new THREE.InstancedBufferAttribute(new Float32Array(ticks.length), 1)
  const spins = new THREE.InstancedBufferAttribute(new Float32Array(ticks.length * 4), 4)
  const rates = new Float64Array(ticks.length * 2)
  const deaths = ticks.map((t, i) => {
    rates[i * 2] = p.spinYZ[0] + p.variationYZ[0] * hash(i + .125)
    rates[i * 2 + 1] = p.spinYZ[1] + p.variationYZ[1] * hash(i + .25)
    const life = p.life + p.lifeVariation * hash(i), steps = ticksUntil(life)
    return steps / particleHz === life ? (t + steps) / particleHz : t / particleHz + life
  })
  g.setAttribute('aJointAge', ages)
  g.setAttribute('aJointSpin', spins)
  m.defines.JOINT_BURST = 1
  let live = false
  function sample(time: number) {
    live = false
    for (const [i, tick] of ticks.entries()) {
      const start = tick / particleHz
      const active = time >= start && time < deaths[i]
      ages.setX(i, active ? time - start : -1)
      if (!active) continue
      // Keep both small angles at CPU precision until the final attribute
      // write. The same orientation is used for every camera and pass.
      const y = rates[i * 2] * (time - start), z = rates[i * 2 + 1] * (time - start)
      spins.setXYZW(i, Math.sin(y), Math.sin(z), Math.cos(y), Math.cos(z))
      live = true
    }
    ages.needsUpdate = true
    if (live) spins.needsUpdate = true
  }
  sample(0)
  bindParticleWindow(m, sample)
  registerSoftParticleClock(m, () => live)
}

function buildLayer(p: JointBurst, texture: THREE.Texture) {
  const ticks = jointBirthTicks(p)
  const rotation = new THREE.Quaternion()
  alignParticleCone(rotation, new THREE.Vector3(...p.direction))
  const row: AmbientParticles = {
    ...p, shape: 'point', countVariation: 0, speedVariation: 0, radius: 0, innerRadius: 0,
    angleBase: 0, angleVariation: 0, rotation: 0, rotationVariation: 0, spin: 0,
    color: [1, 1, 1], alpha: 1, alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
    ignoreWorldScale: true, socketStretch: true, emissionBasis: rotation.toArray(), blend: 'additive', offset: 0,
  }
  const { geometry } = buildParticleGeometry(row, Float32Array.from(ticks, t => t / particleHz))
  const material = makeParticleMaterial(row, texture, p.duration)
  bindClock(p, ticks, geometry, material)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.position.fromArray(row.position)
  mesh.frustumCulled = false
  return mesh
}

export async function buildJointBursts(scene: THREE.Object3D, parser: GLTF['parser'], allowed: boolean) {
  const group = new THREE.Group(), materials: THREE.ShaderMaterial[] = []
  group.name = 'JointBursts'
  const plan = scene.userData.wotbJointBursts
  if (plan === undefined) return { group, materials, partial: false }
  if (!allowed || plan?.schema !== 1 || typeof plan.jointUid !== 'string' || !plan.jointUid
      || !Array.isArray(plan.layers) || !plan.layers.length || plan.layers.length > 16) return { group, materials, partial: true }
  const load = particleTextureLoader(scene, parser)
  for (const row of plan.layers) {
    if (!validJointBurst(row)) continue
    const texture = await load(row.texture)
    if (!texture || !linearParticleSampler(texture, THREE.ClampToEdgeWrapping)) continue
    const mesh = buildLayer(row, texture)
    group.add(mesh)
    materials.push(mesh.material)
  }
  return { group, materials, partial: materials.length !== plan.layers.length }
}
