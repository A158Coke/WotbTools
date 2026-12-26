import * as THREE from 'three'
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
  const first = start + 1 / 60
  if (first > end) return []
  if (!p.singleReplenish || !p.life) return [first]
  const spacing = Math.ceil(p.life * 60) / 60
  const count = Math.floor((end - first) / spacing) + 1
  return count <= limit ? Array.from({ length: count }, (_, index) => first + index * spacing) : null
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

/** The archive omits the global RNG state. Integrate the authored rate on
 * deterministic 60 Hz steps so a finite burst can be sought in either direction. */
export function mapBurstBirths(p: Pick<AmbientParticles, 'birthWindow' | 'count' | 'countVariation' | 'singleParticle'>
  & Partial<Pick<AmbientParticles, 'singleReplenish' | 'life' | 'parentPath' | 'distanceRate'>>,
  limit: number, birthSteps?: number[]): number[] | null {
  if (p.parentPath && p.distanceRate) return distanceBirths(p.parentPath, p.distanceRate, limit)
  const [start, end] = p.birthWindow!
  if (p.singleParticle) return singleBirths(p, start, end, limit)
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

const dt = 1 / 60
const zero = new THREE.Vector3()

// The source survives at its last valid position after the parent is retired.
// Free children need this trajectory only once, while the geometry is built.
export function flightPath(flight: Flight, forces: Force[], index: number) {
  const position = new THREE.Vector3(...flight.position), velocity = new THREE.Vector3(...flight.velocity)
  const scratch = new THREE.Vector3(), wind = new THREE.Vector3()
  const seed = Math.floor(hash(index + .73) * windNoiseSize)
  const state = { position, speed: velocity, seed }
  const samples = [position.clone()]
  for (let step = 1; step < Math.ceil(flight.life * 60); step++) {
    const age = step * dt, time = flight.at + age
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

export function planBurst(p: AmbientParticles, limit: number) {
  const { parents, sameTick } = p.parentBurst!
  // New groups appended during the parent update run later in that
  // same iteration. Their first 60 Hz update sees the parent's age zero.
  const relative = (age: number) => sameTick ? Math.max(0, age - dt) : age
  const times = mapBurstBirths(p, Math.floor(limit / parents.length))
  if (!times?.length) return null
  const rows: { parent: number; age: number }[] = []
  for (let parent = 0; parent < parents.length; parent++) {
    if (!p.singleParticle) {
      for (const age of times) rows.push({ parent, age: relative(age) })
    } else {
      // A single expires before it can be replaced. Use the same lifetime
      // draw as aState.y, including when a short-lived child is replenished.
      let age = times[0]
      while (age <= p.birthWindow![1]) {
        if (rows.length >= limit) return null
        const life = p.life + p.lifeVariation * hash(rows.length)
        rows.push({ parent, age: relative(age) })
        age += Math.ceil(life * 60) * dt
      }
    }
  }
  return rows
}

export function prepareBurst(p: AmbientParticles, rows: NonNullable<ReturnType<typeof planBurst>>) {
  const { parents, forces, scale } = p.parentBurst!
  const paths = parents.map((parent, i) => flightPath(parent, forces, i))
  const origin = new THREE.Vector3(...p.position)
  return rows.map(({ parent, age }) => {
    const source = parents[parent], path = paths[parent]
    const frame = p.parentBurst!.sameTick ? Math.round(age * 60) : Math.floor(age * 60)
    const step = Math.min(frame, path.length - 1)
    const phase = step * dt / source.life
    const position = path[step].clone().sub(origin)
    const size = source.size.map((v, i) => scale ? v * curveValue(scale[i], phase) : v)
    return { at: source.at + age, pose: [...position.toArray(), ...source.basis], size }
  })
}
