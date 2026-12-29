import * as THREE from 'three'
import { completedTicks, particleHz, ticksUntil } from './particleTicks.js'
import { applyParticleWind, windNoiseSize, type FrequencyWind } from '../particleWindNoise.js'
import { curveValue, type AlphaSegments } from './attachmentAlphaCurve.js'
import type { AmbientParticles } from './ambientParticles.js'
import type { Pair, Vec3 } from './ambientParticleSchema.js'

// Van der Corput radical inverse, digit-reversed in the given base — mirrors
// ParticlesRandom::VanDerCorputRnd so shared spawn indices share randoms.
export function vanDerCorput(n: number, base: number) {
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
export function hash(n: number) {
  let state = (n + 1) * 0x9e3779b1
  state = Math.imul(state ^ (state >>> 15), 0x85ebca6b)
  state = Math.imul(state ^ (state >>> 13), 0xc2b2ae35)
  return ((state ^ (state >>> 16)) >>> 0) / 4294967296
}

function singleBirths(p: Partial<Pick<AmbientParticles, 'singleReplenish' | 'life'>>, start: number, end: number, limit: number) {
  const last = completedTicks(end, start)
  if (last < 1) return []
  if (limit < 1) return null
  if (!p.singleReplenish || !p.life) return [start + 1 / particleHz]
  const stride = ticksUntil(p.life)
  const count = Math.floor((last - 1) / stride) + 1
  if (!Number.isSafeInteger(count) || count > limit) return null
  return Array.from({ length: count }, (_, index) => start + (1 + index * stride) / particleHz)
}

function distanceBirths(path: Vec3[], rate: number, limit: number) {
  const times: number[] = []
  let remainder = 0
  for (let step = 1; step < path.length; step++) {
    const [x, y, z] = path[step - 1], next = path[step]
    remainder += rate * Math.hypot(next[0] - x, next[1] - y, next[2] - z)
    const count = Math.floor(remainder)
    if (!Number.isSafeInteger(count) || times.length + count > limit) return null
    remainder -= count
    for (let i = 1; i <= count; i++) times.push((step - 1 + i / count) / 60)
  }
  return times
}

// Each client step first advances the layer clock, then samples both
// rates. A cubic can undershoot zero. Remove the signed integer part
// even when no particles are emitted, keeping the signed remainder.
function curvedBirths(rate: AlphaSegments, variation: AlphaSegments, end: number, limit: number) {
  const last = completedTicks(end)
  if (!Number.isSafeInteger(last) || last > particleHz * 1024) return null
  const births: number[] = []
  let remainder = 0
  for (let tick = 1; tick <= last; tick++) {
    const t = tick / particleHz
    remainder += (curveValue(rate, t) + curveValue(variation, t) * hash(tick - 1)) / particleHz
    const count = Math.trunc(remainder)
    if (!Number.isSafeInteger(count) || births.length + count > limit) return null
    remainder -= count
    for (let i = 0; i < count; i++) births.push(t)
  }
  return births
}

type Burst = Pick<AmbientParticles, 'birthWindow' | 'count' | 'countVariation' | 'singleParticle'>
  & Partial<Pick<AmbientParticles, 'singleReplenish' | 'life' | 'parentPath' | 'distanceRate' | 'countSegments'
    | 'countVariationSegments' | 'orderedWorldForces' | 'socketStepPoses' | 'constantForces'>>

// A constant, detached emitter can be stationary or sampled on a socket.
// Evaluate the cumulative count once per tick. Summing e.g. 10/60 six
// times would miss the first particle at exactly 0.1 seconds.
function fixedWindBirths(rate: number, end: number, limit: number, birthSteps?: number[]) {
  const full = completedTicks(end)
  if (!Number.isSafeInteger(full) || full > particleHz * 1024) return null
  const births: number[] = []
  for (let tick = 1; tick <= full; tick++) {
    const total = Math.floor(tick * rate / particleHz)
    if (!Number.isSafeInteger(total) || total > limit) return null
    while (births.length < total) {
      births.push(tick / particleHz)
      birthSteps?.push(tick - 1)
    }
  }
  return births
}

/** The archive omits the global RNG state. Integrate the authored rate on
 * deterministic 60 Hz steps so a finite burst can be sought in either direction. */
export function mapBurstBirths(p: Burst, limit: number, birthSteps?: number[]): number[] | null {
  if (p.parentPath && p.distanceRate) return distanceBirths(p.parentPath, p.distanceRate, limit)
  const [start, end] = p.birthWindow!
  if (p.orderedWorldForces === 1 && p.socketStepPoses) return fixedWindBirths(p.count, end, limit, birthSteps)
  if (p.countSegments && p.countVariationSegments) {
    const keys = p.countSegments.keys
    if (p.orderedWorldForces === 1 && !p.constantForces && !p.countVariation && keys.length === 1) {
      return fixedWindBirths(keys[0][1], end, limit)
    }
    return curvedBirths(p.countSegments, p.countVariationSegments, end, limit)
  }
  if (p.singleParticle) return singleBirths(p, start, end, limit)
  if (Math.floor(p.count * (end - start)) > limit) return null
  const births: number[] = []
  const steps = ticksUntil(end, start)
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
    for (let index = 0; index < born; index++) {
      births.push(to)
      birthSteps?.push(step)
    }
  }
  return births
}

type Flight = { at: number; life: number; position: Vec3; velocity: Vec3; size: Pair; basis: [number, number, number, number] }
type Force = { kind: 'drag' | 'grav'; power: Vec3; window: Pair } | ({ kind: 'wind' } & FrequencyWind)
export type ParentBurst = { sameTick?: true; parents: Flight[]; scale?: [AlphaSegments, AlphaSegments]; forces: Force[] }

const dt = 1 / particleHz
const zero = new THREE.Vector3()

// The source survives at its last valid position after the parent is retired.
// Free children need this trajectory only once, while the geometry is built.
export function flightPath(flight: Flight, forces: Force[], index: number) {
  const position = new THREE.Vector3(...flight.position), velocity = new THREE.Vector3(...flight.velocity)
  const scratch = new THREE.Vector3(), wind = new THREE.Vector3()
  const seed = Math.floor(hash(index + .73) * windNoiseSize)
  const state = { position, speed: velocity, seed }
  const samples = [position.clone()]
  for (let step = 1, end = ticksUntil(flight.life); step < end; step++) {
    const age = step / particleHz, time = flight.at + age
    const phase = age / flight.life
    position.addScaledVector(velocity, dt)
    for (const f of forces) {
      if (time < f.window[0] || time > f.window[1]) continue
      if (f.kind === 'drag') {
        velocity.multiply(scratch.fromArray(f.power).multiplyScalar(-dt).addScalar(1).max(zero))
      } else if (f.kind === 'grav') {
        velocity.z -= f.power[0] * dt
      } else if (f.kind === 'wind') {
        applyParticleWind(state, wind.fromArray(f.direction), f.power, f.turbulence ?? 0, phase, scratch, f)
      }
    }
    samples.push(position.clone())
  }
  return samples
}

type BurstInput = Parameters<typeof mapBurstBirths>[0] & Pick<AmbientParticles, 'life' | 'lifeVariation' | 'parentBurst'>

export function planBurst(p: BurstInput, limit: number) {
  const { parents, sameTick } = p.parentBurst!
  if (p.singleParticle) return planSingleBurst(p, limit)
  const times = mapBurstBirths(p, Math.floor(limit / parents.length))
  if (!times?.length) return null
  // A group appended during its parent update sees the parent's age zero.
  const ages = sameTick ? times.map(age => Math.max(0, age - dt)) : times
  const rows: { parent: number; age: number }[] = []
  for (let parent = 0; parent < parents.length; parent++) {
    for (const age of ages) rows.push({ parent, age })
  }
  return rows
}

// A single expires before it can be replaced. Use the same lifetime
// draw as aState.y, including when a short-lived child is replenished.
function planSingleBurst(p: BurstInput, limit: number) {
  const { parents, sameTick } = p.parentBurst!
  const rows: { parent: number; age: number }[] = []
  const [start, end] = p.birthWindow!
  const last = completedTicks(end, start)
  if (last < 1) return null
  const shift = sameTick ? 1 : 0
  for (let parent = 0; parent < parents.length; parent++) {
    let tick = 1
    while (tick <= last) {
      if (rows.length >= limit) return null
      const life = p.life + p.lifeVariation * hash(rows.length)
      rows.push({ parent, age: start + (tick - shift) / particleHz })
      tick += ticksUntil(life)
    }
  }
  return rows
}

export function prepareBurst(p: Pick<AmbientParticles, 'position' | 'parentBurst'>, rows: NonNullable<ReturnType<typeof planBurst>>) {
  const { parents, forces, scale } = p.parentBurst!
  const paths = parents.map((parent, i) => flightPath(parent, forces, i))
  const origin = new THREE.Vector3(...p.position)
  return rows.map(({ parent, age }) => {
    const source = parents[parent], path = paths[parent]
    const frame = p.parentBurst!.sameTick ? Math.round(age * particleHz) : completedTicks(age)
    const step = Math.min(frame, path.length - 1)
    const phase = (step / particleHz) / source.life
    const position = path[step].clone().sub(origin)
    const size = source.size.map((v, i) => scale ? v * curveValue(scale[i], phase) : v)
    return { at: source.at + age, pose: [...position.toArray(), ...source.basis], size }
  })
}
