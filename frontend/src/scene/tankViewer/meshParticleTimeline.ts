import * as THREE from 'three'
import { curveValue, validAlphaSegments, type AlphaSegments } from '../playback/attachmentAlphaCurve.js'
import { hash, vanDerCorput } from '../playback/attachmentParticleBirths.js'
import {
  curves, integratedParticleTime, property, propertyValue, validBirthTimeline, vector,
  type Birth, type BirthTimeline, type Property, type ParticleWindow, type createParticleBirthClock,
} from '../playback/particleTimeline.js'

export interface MeshTimeline extends BirthTimeline {
  schema: 2
  facing: number[] | null
  box?: number[]
  angle: Property
  size: Property
  spin: Property
  noise?: Property
  uvScale?: Property
  uvScrollSpeed?: Property
  maskUvScale?: Property
  maskUvScrollSpeed?: Property
  color: AlphaSegments[]
  randomSpin: boolean
  randomFrame: boolean
  frameSpeed?: AlphaSegments
  erosion?: AlphaSegments
  erosionAcceleration?: number
}

function validErosion({ erosion, erosionAcceleration: acceleration }: MeshTimeline) {
  if (erosion === undefined) return acceleration === undefined
  return typeof acceleration === 'number' && acceleration >= 0 && Number.isFinite(Math.fround(acceleration))
    && validAlphaSegments(erosion) && erosion.keys.every(key =>
      key[0] <= 1 && key.every(v => Number.isFinite(Math.fround(v))))
}

// WGC 0xb64861–0xb648d9 and 0x61aa0a: COLOR1 is clamped and packed
// via truncation to normalized bytes, after evaluating signed curves.
function packedChannel(value: number) {
  return Math.trunc(Math.fround(Math.fround(THREE.MathUtils.clamp(value, 0, 1)) * 255)) / 255
}

export function validMeshTimeline(m: MeshTimeline, p: ParticleWindow) {
  if (!m || m.schema !== 2 || (m.facing !== null && !vector(m.facing, 9))
    || typeof m.randomSpin !== 'boolean' || typeof m.randomFrame !== 'boolean'
    || (m.frameSpeed !== undefined && !validAlphaSegments(m.frameSpeed))
    || !validErosion(m) || !curves(m.color, 3) || (m.box !== undefined && !vector(m.box, 9))
    || ![m.angle, m.spin, m.size].every(value => property(value, 3))
    || (m.noise !== undefined && !property(m.noise, 3))
    || ![m.uvScrollSpeed, m.uvScale, m.maskUvScrollSpeed, m.maskUvScale]
      .every(value => value === undefined || property(value, 2))) return false
  return validBirthTimeline(m, p)
}

function uvScale(uniform: THREE.Vector2, p: Property | undefined, draw: number, birth: Birth) {
  if (p) uniform.set(propertyValue(p, 0, draw, birth), propertyValue(p, 1, draw, birth))
}

export function bindMeshTimeline(m: MeshTimeline, sample: ReturnType<typeof createParticleBirthClock>,
  uniforms: Record<string, THREE.IUniform>, frames: number) {
  const basis = m.facing && new THREE.Matrix3().fromArray(m.facing)
  const box = m.box && new THREE.Matrix3().fromArray(m.box)
  const angles = new THREE.Euler(0, 0, 0, 'ZYX')
  const rotation = new THREE.Matrix4()
  const rotate = new THREE.Matrix3()
  const sizes = [0, 0, 0]
  const radians = [0, 0, 0]
  const uv = [0, 0, 0, 0]
  return (phase: number, worldFacing: boolean) => {
    const birth = sample(phase)
    const state: THREE.Vector3 = uniforms.uMeshTimeline.value
    if (!birth) {
      state.set(-1, 1, 0)
      if (m.erosion) uniforms.uMeshErosion.value.x = 0
      return
    }
    const { age, life, index } = birth
    // 0xb69ff9–0xb6a05e overwrites the per-particle alpha after curve evaluation.
    if (m.erosion) uniforms.uMeshErosion.value.x = packedChannel(curveValue(m.erosion, age / life))
    const seed = m.seed + index * 19
    const initial = m.randomFrame ? Math.floor(hash(seed + 1) * frames) : 0
    const elapsed = m.frameSpeed ? integratedParticleTime(m.frameSpeed, age, life) : age
    state.set(age, life, initial + Math.max(0, elapsed * uniforms.uFps.value))
    const sign = m.randomSpin && hash(seed + 2) < .5 ? -1 : 1
    const displacement: THREE.Vector3 = uniforms.uMotionDisplacement.value
    if (box) {
      const i = m.seed + index
      displacement.set(vanDerCorput(i, 3) - .5, vanDerCorput(i, 2) - .5, vanDerCorput(i, 5) - .5).applyMatrix3(box)
    }
    for (let i = 0; i < 3; i++) {
      sizes[i] = propertyValue(m.size, i, hash(seed + 3), birth)
      radians[i] = -propertyValue(m.angle, i, hash(seed + 4), birth) - sign * propertyValue(m.spin, i, hash(seed + 5), birth, true)
      const color = curveValue(m.color[i], age / life)
      uniforms.uColor.value.setComponent(i, m.erosion ? packedChannel(color) : color)
    }
    rotate.setFromMatrix4(rotation.makeRotationFromEuler(angles.set(radians[0], radians[1], radians[2])))
    const pose: THREE.Matrix3 = uniforms.uMotionBasis.value
    pose.set(sizes[0], 0, 0, 0, sizes[1], 0, 0, 0, sizes[2]).multiply(rotate)
    if (basis && !worldFacing) pose.premultiply(basis)
    uvScale(uniforms.uMeshUvScale.value, m.uvScale, hash(seed + 6), birth)
    uvScale(uniforms.uMaskUvScale.value, m.maskUvScale, hash(seed + 7), birth)
    for (let i = 0; i < 2; i++) {
      if (m.uvScrollSpeed) uv[i] = propertyValue(m.uvScrollSpeed, i, hash(seed + 8), birth, true)
      if (m.maskUvScrollSpeed) uv[2 + i] = propertyValue(m.maskUvScrollSpeed, i, hash(seed + 9), birth, true)
    }
    uniforms.uUvMotion.value.fromArray(uv)
    if (m.noise) {
      uniforms.uNoiseStrength.value = propertyValue(m.noise, 0, hash(seed + 10), birth)
      uniforms.uNoiseOffset.value.set(propertyValue(m.noise, 1, hash(seed + 11), birth, true, 1),
        propertyValue(m.noise, 2, hash(seed + 12), birth, true, 1))
    }
  }
}
