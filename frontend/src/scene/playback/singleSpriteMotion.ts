import * as THREE from 'three'
import { registerSoftParticleClock } from '../particleDepth.js'
import { curveValue, validAlphaSegments, type AlphaSegments } from './attachmentAlphaCurve.js'
import { hash, vanDerCorput } from './attachmentParticleBirths.js'
import {
  createParticleBirthClock, curves, property, propertyValue, validBirthTimeline, vector,
  type BirthTimeline, type ParticleWindow, type Property,
} from './particleTimeline.js'

type Axis = 'camera' | 'x' | 'y' | 'z'
type Vec3 = [number, number, number]

export interface SpriteMotion extends BirthTimeline {
  schema: 2
  angle: Property
  spin: Property
  randomSpin: boolean
  sizeSpread: number[]
  speed: number
  speedSpread: number
  velocity: AlphaSegments
  emission: number[]
  cone: number
  drag: number[]
  tint?: AlphaSegments[]
}

interface Sprite extends ParticleWindow {
  axes: Axis
  size: [number, number]
  playOnce?: boolean
}

export function validSpriteMotion(m: SpriteMotion, p: Sprite) {
  return m.schema === 2 && validBirthTimeline(m, p) && m.birthTick === undefined
    && property(m.angle, 3) && property(m.spin, 3) && typeof m.randomSpin === 'boolean'
    && vector(m.sizeSpread, 2) && m.sizeSpread.every((v, i) => v + p.size[i] > 0)
    && p.life + m.lifeSpread <= 6 && [m.speed, m.speedSpread, m.cone].every(Number.isFinite)
    && m.cone >= 0 && m.cone <= Math.PI && vector(m.emission, 4) && Math.abs(Math.hypot(...m.emission) - 1) <= 1e-5
    && Array.isArray(m.drag) && m.drag.length <= 4 && m.drag.every(n => Number.isFinite(n) && n >= 0)
    && validAlphaSegments(m.velocity) && (m.tint === undefined || curves(m.tint, 3))
}

export function nativeSpriteBasis(axis: Axis, [x, y, z]: Vec3, basis = new THREE.Matrix3(), rotation = new THREE.Matrix3()) {
  const [cx, cy, cz] = [Math.cos(x), Math.cos(y), Math.cos(z)]
  const [sx, sy, sz] = [Math.sin(x), Math.sin(y), Math.sin(z)]
  rotation.set(
    cx * cz, cy * sz + sy * cz * sx, sy * sz - cy * cz * sx,
    -cx * sz, cy * cz - sy * sz * sx, sy * cz + cy * sz * sx,
    sx, -sy * cx, cy * cx,
  )
  // AppendSimpleParticles uses the unswapped basis table. The mesh particle
  // path requests the other order for Y and Z, so its basis cannot be reused.
  if (axis === 'x') basis.set(0, 0, 1, 1, 0, 0, 0, 1, 0)
  else if (axis === 'y') basis.set(1, 0, 0, 0, 0, -1, 0, 1, 0)
  else if (axis === 'z') basis.set(0, 1, 0, 1, 0, 0, 0, 0, -1)
  else basis.set(-1, 0, 0, 0, -1, 0, 0, 0, 1)
  return basis.multiply(rotation)
}

// Isotropic drag changes speed without rotating the local direction. Build at
// most 360 steps on a new birth. Later cameras and rewinds just sample it.
function distanceSampler(m: SpriteMotion) {
  let previous = -1
  const distance = new Float64Array(361)
  const damping = m.drag.reduce((a, drag) => a * Math.max(0, 1 - drag / 60), 1)
  return (index: number, age: number, life: number, initial: number) => {
    if (previous !== index) {
      let speed = initial
      for (let i = 1; i <= Math.ceil(life * 60); i++) {
        distance[i] = distance[i - 1] + speed * curveValue(m.velocity, Math.min(1, i / (life * 60))) / 60
        speed *= damping
      }
      previous = index
    }
    const f = age * 60, i = Math.floor(f)
    return THREE.MathUtils.lerp(distance[i], distance[Math.min(360, i + 1)], f - i)
  }
}

export function bindSpriteMotion(material: THREE.ShaderMaterial, p: Sprite, m: SpriteMotion) {
  const { uniforms: u } = material
  const sample = createParticleBirthClock(p, m)
  const distance = distanceSampler(m)
  const rotation = new THREE.Matrix3()
  const angle: Vec3 = [0, 0, 0]
  const emit = new THREE.Quaternion().fromArray(m.emission).normalize()
  registerSoftParticleClock(material, phase => sample(phase) !== null)
  return () => {
    const elapsed = Math.max(0, u.uTime.value - u.uOffset.value) + u.uPrewarm.value
    const birth = sample(p.playOnce ? elapsed : elapsed % p.duration)
    material.uniformsNeedUpdate = true
    if (!birth) {
      u.uSpriteBirth.value.set(-1, 0)
      return
    }
    const { age, life, index } = birth
    u.uLife.value = life
    u.uSpriteBirth.value.set(age, index)
    const seed = m.seed + index * 19
    const sign = m.randomSpin && hash(seed + 2) < .5 ? -1 : 1
    for (let i = 0; i < 3; i++) {
      angle[i] = propertyValue(m.angle, i, hash(seed + 4), birth) + sign * propertyValue(m.spin, i, hash(seed + 5), birth, true)
      if (m.tint) u.uColor.value.setComponent(i, Math.trunc(curveValue(m.tint[i], hash(seed + 6)) * 255) / 255)
    }
    nativeSpriteBasis(p.axes, angle, u.uNativeBasis.value, rotation)
    const size = hash(seed + 3)
    u.uSize.value.set(p.size[0] + m.sizeSpread[0] * size, p.size[1] + m.sizeSpread[1] * size)
    const theta = vanDerCorput(m.seed + index, 3) * m.cone
    const phi = vanDerCorput(m.seed + index, 4) * 2 * Math.PI
    u.uFollowOffset.value.set(Math.cos(phi) * Math.sin(theta), Math.sin(phi) * Math.sin(theta), Math.cos(theta))
      .applyQuaternion(emit).multiplyScalar(distance(index, age, life, m.speed + m.speedSpread * hash(seed + 7)))
  }
}
