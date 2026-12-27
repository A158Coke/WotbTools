import * as THREE from 'three'
import { particleHz, ticksUntil } from './particleTicks.js'
import { windNoise, windNoiseSize, type FrequencyWind } from '../particleWindNoise.js'
import type { AmbientParticles } from './ambientParticles.js'

type Pair = [number, number]
type Vector = [number, number, number]
type SourceForce = { kind: 'drag' | 'grav'; window: Pair; power: Vector } | (FrequencyWind & { kind: 'wind' })

export interface OverLifeForce {
  vector: Vector
  curve: Pair[]
  world: boolean
}

export interface NestedSource {
  inheritPosition: boolean
  basis?: [number, number, number, number]
  source: {
    shape: 'disc' | 'point'
    count: number
    life: number
    birthWindow: Pair
    size: Pair
    sizeVariation: Pair
    radius: number
    innerRadius: number
    angleBase: number
    angleVariation: number
    range: number
    speed: number
    speedVariation: number
    emissionBasis?: [number, number, number, number]
    velocity: Pair[]
    forces: SourceForce[]
    simple?: OverLifeForce
  }
}

type BirthPlan = (p: Pick<AmbientParticles, 'birthWindow' | 'count' | 'countVariation'>, limit: number) => number[] | null
type Draw = (index: number) => number
const STEP = 1 / particleHz
const MAX_PARENTS = 64
const vector = (value: unknown, length: number): value is number[] =>
  Array.isArray(value) && value.length === length && value.every(Number.isFinite)

function validCurve(value: unknown): value is Pair[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 8 && value.every((key, i) =>
    vector(key, 2) && key[0] >= 0 && key[0] <= 1 && (!i || key[0] > value[i - 1][0]))
}

export function isOverLifeForce(force: OverLifeForce): boolean {
  return !!force && vector(force.vector, 3) && validCurve(force.curve) && typeof force.world === 'boolean'
}

function validSourceForces(forces: SourceForce[]) {
  return Array.isArray(forces) && forces.length <= 4 && forces.every(f => !!f && vector(f.window, 2)
    && 0 <= f.window[0] && f.window[0] < f.window[1]
    && ((f.kind === 'drag' || f.kind === 'grav') ? vector(f.power, 3)
      : f.kind === 'wind' && vector(f.direction, 3) && Number.isFinite(f.power)
        && Number.isFinite(f.frequency) && f.frequency > 0 && Number.isFinite(f.bias)))
}

export function isNestedSource(value: NestedSource): boolean {
  const source = value?.source
  if (!source || typeof value.inheritPosition !== 'boolean'
      || (value.basis !== undefined && !vector(value.basis, 4))) return false
  return validSourceWindow(source) && validSourceShape(source)
}

function validSourceWindow({ count, life, birthWindow, shape, size, sizeVariation }: NestedSource['source']) {
  return (shape === 'disc' || shape === 'point') && vector(birthWindow, 2)
    && birthWindow[0] >= 0 && birthWindow[0] < birthWindow[1]
    && Number.isFinite(count) && count > 0 && (birthWindow[1] - birthWindow[0]) * count <= MAX_PARENTS
    && Number.isFinite(life) && life > 0 && life <= 6 && vector(size, 2) && vector(sizeVariation, 2)
    && [...size, ...sizeVariation].every(v => v >= 0)
}

function validSourceShape(source: NestedSource['source']) {
  const { simple, forces } = source
  return [source.radius, source.innerRadius, source.angleBase, source.angleVariation, source.range,
      source.speed, source.speedVariation].every(v => Number.isFinite(v) && v >= 0)
    && source.innerRadius <= source.radius
    && (source.emissionBasis === undefined || vector(source.emissionBasis, 4))
    && validCurve(source.velocity) && (simple === undefined || isOverLifeForce(simple))
    && validSourceForces(forces)
}

const sourceBirths = (row: NestedSource, plan: BirthPlan) =>
  plan({ ...row.source, countVariation: 0 }, MAX_PARENTS)

export function makeNestedBirths(p: AmbientParticles, plan: BirthPlan, limit: number) {
  const row = p.nestedSource
  if (!row) return null
  const parents = sourceBirths(row, plan)
  if (!parents?.length) return null
  const children = plan(p, Math.floor(limit / parents.length))
  if (!children?.length) return null
  return { parents, children, length: parents.length * children.length }
}

export function sampleParticleLine(keys: Pair[], t: number) {
  const next = keys.findIndex(([time]) => time > t)
  if (next < 0) return keys[keys.length - 1][1]
  if (next === 0) return keys[0][1]
  const a = keys[next - 1], b = keys[next]
  return THREE.MathUtils.lerp(a[1], b[1], (t - a[0]) / (b[0] - a[0]))
}

function cone(theta: number, phi: number, out: THREE.Vector3) {
  return out.set(Math.sin(theta) * Math.cos(phi), Math.sin(theta) * Math.sin(phi), Math.cos(theta))
}

function makeParentPaths(p: AmbientParticles, parents: number[], draw: Draw) {
  const source = p.nestedSource!.source
  // A parent is deleted before the step which reaches its lifespan. Its last source remains available.
  const samples = ticksUntil(source.life)
  const data = new Float32Array(samples * parents.length * 4)
  const random = (index: number, salt: number) => draw(index + salt / 29)
  const basis = new THREE.Quaternion().fromArray(p.nestedSource!.basis ?? p.basis ?? [0, 0, 0, 1]).normalize()
  const emission = basis.clone().multiply(new THREE.Quaternion().fromArray(source.emissionBasis ?? [0, 0, 0, 1]).normalize())
  const simple = source.simple && new THREE.Vector3(...source.simple.vector)
  if (simple && !source.simple?.world) simple.applyQuaternion(basis)
  const speed = new THREE.Vector3(), position = new THREE.Vector3(), scratch = new THREE.Vector3()
  parents.forEach((born, index) => {
    const angle = source.angleBase + source.angleVariation * random(index, 1)
    const radius = source.innerRadius + (source.radius - source.innerRadius) * Math.sqrt(random(index, 2))
    position.set(0, 0, 0)
    if (source.shape === 'disc') position.set(radius * Math.cos(angle), radius * Math.sin(angle), 0).applyQuaternion(emission)
    cone(random(index, 3) * source.range, random(index, 4) * Math.PI * 2, speed)
    speed.applyQuaternion(emission).multiplyScalar(source.speed + source.speedVariation * random(index, 5))
    const seed = Math.floor(random(index, 6) * windNoiseSize)
    for (let step = 0; step < samples; step++) {
      const age = step / particleHz
      const phase = age / source.life
      if (step) {
        position.addScaledVector(speed, STEP * sampleParticleLine(source.velocity, phase))
        const time = born + age - source.birthWindow[0]
        for (const force of source.forces) {
          if (time < force.window[0] || time > force.window[1]) continue
          if (force.kind === 'drag') speed.multiply(scratch.fromArray(force.power).multiplyScalar(-STEP).addScalar(1).max(zero))
          if (force.kind === 'grav') speed.z -= force.power[0] * STEP
          if (force.kind === 'wind') {
            const multiplier = force.bias + windNoise(phase, force.frequency, seed, scratch).x
            speed.addScaledVector(scratch.fromArray(force.direction), force.power * 100 * STEP * STEP * multiplier)
          }
        }
        if (simple && source.simple) speed.addScaledVector(simple, STEP * sampleParticleLine(source.simple.curve, phase))
      }
      const i = (index * samples + step) * 4
      position.toArray(data, i)
    }
  })
  const texture = new THREE.DataTexture(data, samples, parents.length, THREE.RGBAFormat, THREE.FloatType)
  texture.needsUpdate = true
  return { data, texture, samples }
}

const zero = new THREE.Vector3()
export type NestedPaths = ReturnType<typeof makeParentPaths>

export function prepareNestedGeometry(p: AmbientParticles, births: NonNullable<ReturnType<typeof makeNestedBirths>>, draw: Draw) {
  const source = p.nestedSource!.source
  const paths = makeParentPaths(p, births.parents, draw)
  function parent(index: number) {
    return Math.floor(index / births.children.length)
  }
  function birth(index: number) {
    return births.children[index % births.children.length]
  }
  const childPath = new Float32Array(births.length * 3)
  for (let i = 0; i < births.length; i++) childPath.set([parent(i), births.parents[parent(i)], birth(i)], i * 3)
  function sizeMultiplier(index: number, axis: number) {
    return source.size[axis] + source.sizeVariation[axis] * draw(parent(index) + 7 / 29)
  }
  return { paths, childPath, sizeMultiplier, time: (i: number) => births.parents[parent(i)] + birth(i) }
}

export const nestedSourceGlsl = /* glsl */ `
  #if NESTED_PARTICLES
    attribute vec3 aNestedParent;
    uniform sampler2D uNestedPaths;
    uniform vec2 uNestedPathSize;
    uniform bool uNestedInheritPosition;

    vec3 nestedOrigin(float effectTime) {
      float relative = uNestedInheritPosition ? effectTime - aNestedParent.y : aNestedParent.z;
      float sampleIndex = clamp(relative * 60.0, 0.0, uNestedPathSize.x - 1.0);
      vec2 a = vec2(floor(sampleIndex), aNestedParent.x);
      vec2 b = vec2(min(a.x + 1.0, uNestedPathSize.x - 1.0), a.y);
      return mix(texture2D(uNestedPaths, (a + 0.5) / uNestedPathSize).xyz,
        texture2D(uNestedPaths, (b + 0.5) / uNestedPathSize).xyz, fract(sampleIndex));
    }
  #endif
`

export function nestedUniforms(p: AmbientParticles, paths: NestedPaths | undefined,
  curveUniform: (keys: Pair[]) => THREE.Vector2[]): Record<string, THREE.IUniform> {
  if (!paths || !p.nestedSource) return {}
  const force = p.overLifeForce
  const vector = new THREE.Vector3(...(force?.vector ?? [0, 0, 0]))
  const basis = p.nestedSource.basis ?? p.basis
  if (force && !force.world && basis) vector.applyQuaternion(new THREE.Quaternion().fromArray(basis).normalize())
  return {
    uNestedPaths: { value: paths.texture },
    uNestedPathSize: { value: new THREE.Vector2(paths.texture.image.width, paths.texture.image.height) },
    uNestedInheritPosition: { value: p.nestedSource.inheritPosition },
    uOverLifeForce: { value: vector },
    uOverLifeAcceleration: { value: curveUniform(force?.curve ?? [[0, 0]]) },
  }
}
