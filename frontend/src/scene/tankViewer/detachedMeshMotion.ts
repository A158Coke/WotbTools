import { Euler, MathUtils, Matrix3, Matrix4, Quaternion, type ShaderMaterial, Vector3 } from 'three'
import { registerSoftParticleClock } from '../particleDepth.js'
import type { Pair, Vec3 } from '../playback/ambientParticleSchema.js'
import { curveValue, type AlphaSegments } from '../playback/attachmentAlphaCurve.js'
import { detachedBirths } from '../playback/attachmentBurstClock.js'
import { hash, vanDerCorput } from '../playback/attachmentParticleBirths.js'
import { bindParticleWindow } from '../playback/mapEffectClock.js'
import { sampleParticleLine } from '../playback/mapNestedParticles.js'
import { completedTicks, particleHz, ticksUntil } from '../playback/particleTicks.js'

export interface DetachedMeshMotion {
  detachedBurst: { schema: 1; finish: number; end: number; gap: number; poses: number[][] }
  offset: number
  duration: number
  count: number
  countVariation: number
  life: number
  lifeVariation: number
  radius: number
  innerRadius: number
  emissionBasis: [number, number, number, number]
  speed: number
  speedVariation: number
  velocityOverLife: Pair[]
  size: Vec3
  sizeVariation: Vec3
  sizeOverLife: Pair[]
  angleVariation: Vec3
  orientation: 8
  uvSpeed: Pair
  mask: { speed: Pair }
  vertexAnimation: { frames: number[][]; scale: Pair; speed: Pair; amplitude: number; overLife: AlphaSegments }
}

// Reserve every birth in the maximum number of overlapping 60 Hz steps.
// The emission remainder survives inactive gaps. A slot may be reused only
// after its previous occupant would have expired even at maximum lifetime.
export function detachedMeshSlots(m: DetachedMeshMotion) {
  return Math.ceil(ticksUntil(m.life + m.lifeVariation) * (m.count + m.countVariation) / particleHz)
}

interface MeshBirth {
  tick: number
  initial: number
  life: number
  death: number
  position: Vector3
  velocity: Vector3
  rotation: Matrix3
  size: Vector3
  travel: Float64Array
}

export function detachedMeshBirths(m: DetachedMeshMotion, limit: number): MeshBirth[] | null {
  const slots = detachedMeshSlots(m)
  if (!Number.isSafeInteger(slots) || slots < 1 || slots > 64 || !Number.isSafeInteger(limit)) return null
  const stamps = detachedBirths(m, Math.min(2400, limit))
  if (!stamps) return null
  const emission = new Quaternion().fromArray(m.emissionBasis).normalize()
  const spread = new Vector3().fromArray(m.sizeVariation)
  const pose = new Quaternion(), matrix = new Matrix4(), angles = new Euler(0, 0, 0, 'ZYX')
  return stamps.map(({ tick, initial }, index) => {
    // WGC 0x6f44e9..0x6f4614. Use an explicit preview ordinal instead of
    // the unavailable client group address. Never seed from the reused slot.
    const phi = vanDerCorput(index + 1, 3) * 2 * Math.PI
    const z = 2 * vanDerCorput(index + 1, 5) - 1
    const xy = Math.sqrt(1 - z * z)
    const radius = MathUtils.lerp(m.innerRadius, m.radius, Math.sqrt(hash(index + .125)))
    const at = m.detachedBurst.poses[tick - 1]
    pose.fromArray(at, 3).normalize()
    const direction = new Vector3(xy * Math.cos(phi), xy * Math.sin(phi), z).applyQuaternion(emission).applyQuaternion(pose)
    const position = new Vector3().fromArray(at).addScaledVector(direction, radius)
    const velocity = direction.multiplyScalar(radius ? m.speed + m.speedVariation * hash(index + .25) : 0)
    const size = new Vector3().fromArray(m.size).addScaledVector(spread, hash(index + .375))
    const [ax, ay, az] = m.angleVariation
    angles.set(-ax * hash(index + .5), -ay * hash(index + .625), -az * hash(index + .75))
    const rotation = new Matrix3().setFromMatrix4(matrix.makeRotationFromEuler(angles))
    const life = m.life + m.lifeVariation * hash(index)
    // Integrate the within-batch age separately. Subsequent complete steps
    // sample velocity at their right endpoint. Store only the scalar integral.
    const remaining = life - initial
    const steps = ticksUntil(remaining)
    // Compare absolute deadlines. Subtracting a long delay can round an
    // exact fractional death back into the previous visible interval.
    const endTick = m.offset + (tick + steps) / particleHz
    const death = steps / particleHz === remaining ? endTick : Math.min(endTick, m.offset + tick / particleHz + remaining)
    const travel = new Float64Array(Math.max(1, steps))
    travel[0] = initial * sampleParticleLine(m.velocityOverLife, initial / life)
    for (let i = 1; i < travel.length; i++) {
      const phase = (initial + i / particleHz) / life
      travel[i] = travel[i - 1] + sampleParticleLine(m.velocityOverLife, phase) / particleHz
    }
    return { tick, initial, life, death, position, velocity, size, rotation, travel }
  })
}

// For orientation bit 8, the render object's current normalized Y and X
// axes form the basis, with Y cross X as the third axis (0xb935e3,
// 0xb69489, 0xb93c3f). DAVA axes are converted once by the model parent.
const facing = new Matrix3().set(0, 1, 0, 1, 0, 0, 0, 0, -1)

export function bindDetachedMeshMotion(
  m: DetachedMeshMotion, births: readonly MeshBirth[], slot: number, material: ShaderMaterial,
) {
  const slots = detachedMeshSlots(m), poses = m.detachedBurst.poses
  const { uniforms } = material
  const state: Vector3 = uniforms.uMeshTimeline.value
  const basis: Matrix3 = uniforms.uMotionBasis.value
  const center: Vector3 = uniforms.uMotionDisplacement.value
  const current = new Quaternion(), next = new Quaternion(), matrix = new Matrix4()
  const scale = new Vector3(), scaled = new Matrix3()
  const animation = m.vertexAnimation
  const [u, v, width, height] = animation.frames[0]
  function sample(time: number) {
    state.set(-1, 1, 0)
    if (time < m.offset || time >= m.offset + m.duration) return
    const tick = completedTicks(time, m.offset)
    let lo = 0, hi = Math.max(0, Math.ceil((births.length - slot) / slots))
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (births[slot + mid * slots].tick <= tick) lo = mid + 1
      else hi = mid
    }
    if (!lo) return
    const b = births[slot + (lo - 1) * slots]
    if (time >= b.death) return
    const steps = tick - b.tick
    const dt = time - (m.offset + tick / particleHz)
    const age = b.initial + steps / particleHz + dt
    const phase = age / b.life
    state.set(age, b.life, 0)
    const travel = b.travel[steps] + dt * sampleParticleLine(m.velocityOverLife, phase)
    center.copy(b.position).addScaledVector(b.velocity, travel)

    current.fromArray(poses[tick - 1], 3).normalize()
    if (dt > 0 && tick < poses.length) {
      next.fromArray(poses[tick], 3).normalize()
      current.slerp(next, Math.min(1, dt * particleHz))
    }
    scale.copy(b.size).multiplyScalar(sampleParticleLine(m.sizeOverLife, phase))
    matrix.makeRotationFromQuaternion(current)
    basis.setFromMatrix4(matrix).multiply(facing)
    scaled.set(scale.x, 0, 0, 0, scale.y, 0, 0, 0, scale.z)
    basis.multiply(scaled).multiply(b.rotation)

    // The client initializes each scroll offset with its speed and
    // advances it by the elapsed age, including the first partial step.
    const clock = 1 + age
    uniforms.uUvMotion.value.set(m.uvSpeed[0] * clock, m.uvSpeed[1] * clock,
      m.mask.speed[0] * clock, m.mask.speed[1] * clock)
    uniforms.uVertexRect.value.set(u + animation.speed[0] * clock, v + animation.speed[1] * clock,
      width * animation.scale[0], height * animation.scale[1])
    uniforms.uVertexAmplitude.value = animation.amplitude * curveValue(animation.overLife, phase)
  }
  sample(material.uniforms.uTime.value)
  bindParticleWindow(material, sample)
  registerSoftParticleClock(material, () => state.x >= 0)
}
