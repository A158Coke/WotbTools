import { InstancedBufferAttribute, type InstancedBufferGeometry, Quaternion, Vector3 } from 'three'
import { type AlphaSegments, curveValue } from './attachmentAlphaCurve.js'
import { hash } from './attachmentParticleBirths.js'
import type { Vec3 } from './ambientParticleSchema.js'
import { particleHz } from './particleTicks.js'
import type { AmbientParticles } from './ambientParticles.js'

export type DetachedBurst = {
  schema: 1
  finish: number
  gap: number
  end: number
  direction: [AlphaSegments, AlphaSegments, AlphaSegments]
  variation: Vec3
  poses: number[][]
}

export function alignParticleCone(rotation: Quaternion, vector: Vector3, length = vector.length()) {
  const { x, y, z } = vector
  const radial = Math.hypot(x, y)
  if (radial === 0) {
    rotation.set(z < 0 ? 1 : 0, 0, 0, z < 0 ? 0 : 1)
  } else {
    // Rotate +Z onto the direction. Form the larger half-angle term
    // from length + |z|, avoiding cancellation close to either pole.
    const large = length + Math.abs(z)
    const norm = Math.hypot(radial, large)
    if (z >= 0) rotation.set(-y / norm, x / norm, 0, large / norm)
    else rotation.set(-y / radial * (large / norm), x / radial * (large / norm), 0, radial / norm)
  }
}

// The emitter rotates the cone before its parent joint rotates the whole
// birth. A later pose cannot bend the trajectory of a detached particle.
export function placeDetachedBirths(
  p: AmbientParticles, geometry: InstancedBufferGeometry, births: { tick: number; initial: number }[],
) {
  const { poses, direction, variation } = p.detachedBurst!
  const motion = geometry.getAttribute('aMotion'), spawn = geometry.getAttribute('aSpawn')
  const stamps = new InstancedBufferAttribute(new Float32Array(births.length * 2), 2)
  const rotation = new Quaternion(), vector = new Vector3()
  for (const [i, { tick, initial }] of births.entries()) {
    const pose = poses[tick - 1]
    stamps.setXY(i, tick, initial)
    spawn.setXYZ(i, pose[0], pose[1], pose[2])
    for (let j = 0; j < 3; j++) {
      const scale = 2 * hash(i + (j + 1) / 8) - 1
      // The source is keyed to group time, not to the local loop window.
      vector.setComponent(j, curveValue(direction[j], tick / particleHz) + variation[j] * scale)
    }
    const length = vector.length()
    if (length <= 1e-6) throw new Error('Missing emission direction')
    alignParticleCone(rotation, vector, length)
    vector.fromBufferAttribute(motion, i).applyQuaternion(rotation)
    vector.applyQuaternion(rotation.fromArray(pose, 3).normalize())
    motion.setXYZW(i, vector.x, vector.y, vector.z, motion.getW(i) * length)
  }
  geometry.setAttribute('aBurstStep', stamps)
}

export const burstClockGlsl = /* glsl */ `
  attribute vec2 aBurstStep;
  uniform vec2 uBurstClock;
`

export const burstAgeGlsl = /* glsl */ `
  float elapsedSteps = uBurstClock.x - aBurstStep.x;
  if (elapsedSteps < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float effectTime = uBurstClock.x / 60.0 + uBurstClock.y;
  float age = aBurstStep.y + elapsedSteps / 60.0 + uBurstClock.y;
`

// A batch has a separate initial movement interval. Subsequent updates use
// the normal 60 Hz grid even if the initial fraction was nonzero.
export const burstForceGlsl = /* glsl */ `
  float initial = aBurstStep.y;
  worldDisplacement = worldSpeed * (initial * curveAt(uVelocityCurve, initial / aState.y));
  worldSpeed.y -= uNativeForces[0].x * initial;
  for (int step = 0; step < FORCE_STEPS; step++) {
    if (float(step) > elapsedSteps) break;
    float dt = float(step) < elapsedSteps ? 1.0 / 60.0 : uBurstClock.y;
    if (dt <= 0.0) break;
    float particleTime = initial + float(step) / 60.0 + dt;
    worldDisplacement += worldSpeed * (dt * curveAt(uVelocityCurve, particleTime / aState.y));
    worldSpeed.y -= uNativeForces[0].x * dt;
  }
`
