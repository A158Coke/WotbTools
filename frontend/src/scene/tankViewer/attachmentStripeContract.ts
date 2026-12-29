import * as THREE from 'three'
import { validParentBurst } from '../playback/ambientParticleSchema.js'
import { flightPath, type ParentBurst } from '../playback/attachmentParticleBirths.js'
import { validAlphaSegments, type AlphaSegments } from '../playback/attachmentAlphaCurve.js'
import { softParticleDistance, softParticleFragment, softParticleOutput, softParticleUniforms, softParticleVertex } from '../playback/softParticleShader.js'
import { particleBlendState } from '../playback/particleBlending.js'

type Force = {
  window?: [number, number]
  world?: boolean
  kind: 'drag' | 'wind' | 'pointgr'
  timing: 'const' | 'ovr_prt' | 'ovr_layer' | 'seconds'
  power: AlphaSegments[]
  turbulence: AlphaSegments
  kill: boolean
  direction: number[]
  center: number[]
  radius: number
  randomTarget: boolean
  frequency: number
  turbulenceFrequency: number
  bias: number
  backward: number
  velocityTurbulence: boolean
}

export type Parent = {
  cone?: number
  rate: number
  rateVariation: number
  life: number
  lifeVariation: number
  speed: number
  speedVariation: number
  start: number
  end: number
  radius: number
  basis: number[]
  power: number
  forces: Force[]
}

export type Stripe = {
  name: string
  texture: number
  rect: [number, number, number, number]
  matrix: number[]
  blend: 'alpha' | 'additive'
  parentPath?: number[][]
  socketHead?: true
  flight?: ParentBurst
  flightIndex?: number
  widthSamples?: number[]
  scrollCurve?: AlphaSegments
  opacity?: AlphaSegments
  opacityDuration?: number
  noise?: { texture: number; strength: number }
  basis: 1 | 17 | 32 | 33 | 48
  start: number
  end: number
  duration: number
  offset: number
  repeatCount?: number
  prewarm: number
  alpha: number
  life: number
  width: number
  step: number
  tile: number
  scrollU: number
  scrollV: number
  fadeFront: number
  fadeBack: number
  perspective: boolean
  randomOffset: boolean
  softDepthSlope: number | null
  environmentFog?: true
  widthCurve: AlphaSegments
  color: AlphaSegments[]
  tint: AlphaSegments[]
  parent: Parent | null
  nodeVelocity?: number[]
  lod?: { distances: number[]; active: boolean[] }
}

const finite = Number.isFinite
const vec = (value: unknown, count: number): value is number[] =>
  Array.isArray(value) && value.length === count && value.every(finite)
const curves = (value: unknown, count: number): value is AlphaSegments[] =>
  Array.isArray(value) && value.length === count && value.every(validAlphaSegments)

function validForceSpace(force: Force) {
  const { window, world } = force
  return (window === undefined || (vec(window, 2) && window[0] >= 0 && window[1] > window[0]))
    && (world === undefined || world === false || (world === true && force.kind === 'wind'))
}

function validForce(force: Force) {
  return force && ['drag', 'wind', 'pointgr'].includes(force.kind)
    && validForceSpace(force)
    && ['const', 'ovr_prt', 'ovr_layer', 'seconds'].includes(force.timing)
    && curves(force.power, 3) && validAlphaSegments(force.turbulence)
    && vec(force.direction, 3) && vec(force.center, 3)
    && [force.radius, force.frequency, force.turbulenceFrequency,
      force.bias, force.backward].every(finite)
    && force.radius >= 0 && force.frequency >= 0 && force.turbulenceFrequency >= 0
    && typeof force.kill === 'boolean' && typeof force.randomTarget === 'boolean' && typeof force.velocityTurbulence === 'boolean'
}

function validParent(value: Parent | null) {
  return value === null || (!!value && vec(value.basis, 4)
    && [value.rate, value.rateVariation, value.life, value.lifeVariation, value.speed,
      value.speedVariation, value.start, value.end, value.radius, value.power].every(n => finite(n) && n >= 0)
    && value.life > 0 && value.life + value.lifeVariation <= 6 && value.end > value.start
    && value.rate + value.rateVariation <= 120
    && Array.isArray(value.forces) && value.forces.length <= 4 && value.forces.every(validForce))
}

function validTiming(p: Stripe) {
  return [p.life, p.start, p.end, p.duration, p.offset, p.prewarm].every(finite)
    && p.life > 0 && p.life <= 6 && p.duration > 0 && p.start >= 0 && p.end > p.start
    && p.prewarm >= 0 && p.prewarm <= p.duration && p.offset >= 0
    && (p.repeatCount === undefined || (Number.isSafeInteger(p.repeatCount) && p.repeatCount > 0))
}

function validGeometry(p: Stripe) {
  return typeof p.name === 'string' && [1, 17, 32, 33, 48].includes(p.basis)
    && Number.isSafeInteger(p.texture) && p.texture >= 0 && vec(p.rect, 4) && vec(p.matrix, 16)
    && (p.nodeVelocity === undefined || vec(p.nodeVelocity, 3))
    && [p.alpha, p.width, p.step, p.tile, p.scrollU, p.scrollV, p.fadeFront, p.fadeBack].every(finite)
    && p.width > 0 && p.step > 0 && typeof p.perspective === 'boolean' && typeof p.randomOffset === 'boolean'
}

function isStripe(value: unknown, path: boolean): value is Stripe {
  if (!value || typeof value !== 'object') return false
  const p = value as Stripe
  return validTiming(p) && validGeometry(p) && validParent(p.parent) && validPath(p, path)
    && (p.environmentFog === undefined || p.environmentFog === true)
    && (p.softDepthSlope === null || (finite(p.softDepthSlope) && p.softDepthSlope > 0))
    && validAlphaSegments(p.widthCurve) && curves(p.color, 4) && curves(p.tint, 4)
    && (p.lod === undefined || (!!p.lod && vec(p.lod.distances, 4)
      && Array.isArray(p.lod.active) && p.lod.active.length === 4 && p.lod.active.every(x => typeof x === 'boolean')))
}

function validSocket(p: Stripe, parent: Parent) {
  const { cone } = parent
  return p.parentPath === undefined && !p.noise && parent.radius === 0
    && typeof cone === 'number' && cone >= 0 && cone <= Math.PI
    && typeof p.opacityDuration === 'number' && finite(p.opacityDuration)
    && p.opacityDuration >= parent.life + parent.lifeVariation
}

function validBakedPath(p: Stripe) {
  const { noise } = p
  if (noise !== undefined && (!noise || !Number.isSafeInteger(noise.texture) || noise.texture < 0
      || !finite(noise.strength) || p.perspective)) return false
  return p.start === 0 && p.prewarm === 0 && p.repeatCount === 1 && p.end <= 6 && p.duration >= p.end
    && (p.opacityDuration === undefined || (finite(p.opacityDuration) && p.opacityDuration >= p.end && p.opacityDuration <= 6))
    && Array.isArray(p.parentPath)
    && p.parentPath.length === Math.ceil(p.end * 60) && p.parentPath.every(key => vec(key, 3))
}

function standaloneHead(p: Stripe) {
  return p.parent === null && p.parentPath === undefined && !p.noise
    && p.start === 0 && p.end <= p.duration && typeof p.opacityDuration === 'number'
    && finite(p.opacityDuration) && p.opacityDuration >= p.end && p.opacityDuration <= 6
}

function validFlight(p: Stripe) {
  const { flight, flightIndex, widthSamples, scrollCurve } = p
  if (!standaloneHead(p) || p.socketHead !== undefined || p.basis !== 32 || p.prewarm !== 0 || p.repeatCount !== 1) return false
  return !!flight && validParentBurst(flight) && flight.parents.length === 1 && flight.parents[0].life === p.end
    && flight.parents[0].position.every((v, i) => v === p.matrix[12 + i])
    && typeof flightIndex === 'number' && Number.isInteger(flightIndex) && flightIndex >= 0 && flightIndex < 128
    && vec(widthSamples, Math.ceil(p.end * 60)) && widthSamples.every(width => width > 0)
    && validAlphaSegments(scrollCurve) && p.scrollV === 0
}

function validPath(p: Stripe, path: boolean) {
  const flight = [p.flight, p.widthSamples, p.scrollCurve, p.flightIndex].some(x => x !== undefined)
  if (!path) return !flight && p.socketHead === undefined && p.basis !== 33 && p.blend === 'alpha'
    && p.parentPath === undefined && !p.noise && !p.opacity && p.parent?.cone === undefined
  if (!validAlphaSegments(p.opacity) || !['alpha', 'additive'].includes(p.blend)) return false
  if (flight) return validFlight(p)
  if (p.socketHead !== undefined) {
    return p.socketHead === true && standaloneHead(p) && [32, 33].includes(p.basis)
      && !p.nodeVelocity?.some(speed => speed !== 0)
  }
  if (p.basis === 33) return false
  return p.parent ? validSocket(p, p.parent) : validBakedPath(p)
}

export function stripePlan(data: Record<string, unknown>) {
  const legacy = Array.isArray(data.attachmentStripes) ? data.attachmentStripes : []
  const rows = legacy.filter((entry): entry is Stripe => isStripe(entry, false))
  const invalid = data.attachmentStripes !== undefined && !Array.isArray(data.attachmentStripes)
    ? 1 : legacy.length - rows.length
  const envelope = data.wotbPathStripes as { schema?: number; layers?: unknown[] } | undefined
  if (envelope === undefined) return { rows, invalid }
  if (envelope?.schema !== 1 || !Array.isArray(envelope.layers) || !envelope.layers.length) return { rows, invalid: invalid + 1 }
  const accepted = envelope.layers.filter((entry): entry is Stripe => isStripe(entry, true))
  for (const row of accepted) {
    if (!row.flight) {
      rows.push(row)
      continue
    }
    const { parents, forces } = row.flight
    const origin = new THREE.Vector3(...parents[0].position)
    const parentPath = flightPath(parents[0], forces, row.flightIndex!).map(v => v.sub(origin).toArray())
    rows.push({ ...row, parentPath })
  }
  return { rows, invalid: invalid + envelope.layers.length - accepted.length }
}

export function makeMaterial(p: Stripe, texture: THREE.Texture, noise: THREE.Texture | null) {
  return new THREE.ShaderMaterial({
    name: 'AttachmentParticleStripe',
    userData: { environmentFog: p.environmentFog },
    uniforms: { uSprite: { value: texture }, uNoise: { value: noise }, uNoiseScale: { value: p.noise?.strength ?? 0 },
      uTime: { value: 0 }, ...softParticleUniforms(p.softDepthSlope ?? undefined) },
    defines: { STRIPE_NOISE: noise ? 1 : 0, SOFT_PARTICLES: p.softDepthSlope === null ? 0 : 1 },
    vertexShader: [
      'attribute vec3 ribbonUv; attribute vec4 ribbonColor;',
      'varying vec3 vStripeUv; varying vec4 vStripeColor;',
      '#include <common>', '#include <logdepthbuf_pars_vertex>', softParticleDistance,
      'void main() {',
      '  vec4 center = viewMatrix * vec4(position, 1.0);',
      '  vStripeColor = ribbonColor; vStripeUv = ribbonUv;',
      '// @garageFogView', softParticleVertex, '  gl_Position = projectionMatrix * center;',
      '#include <logdepthbuf_vertex>', '}',
    ].join('\n'),
    fragmentShader: [
      'uniform sampler2D uSprite;', 'uniform sampler2D uNoise;', 'uniform float uNoiseScale;',
      'varying vec3 vStripeUv; varying vec4 vStripeColor;',
      '#include <logdepthbuf_pars_fragment>', softParticleFragment,
      'void main() {', '#include <logdepthbuf_fragment>',
      '  vec2 uv = vStripeUv.xy / max(vStripeUv.z, 0.000001);',
      '#if STRIPE_NOISE',
      '  uv += vec2((texture2D(uNoise, uv).r * 2.0 - 1.0) * uNoiseScale);',
      '#endif',
      '  gl_FragColor = texture2D(uSprite, uv) * vStripeColor;',
      '// @garageFogColor gl_FragColor ' + p.blend, softParticleOutput(p.blend), '}',
    ].join('\n'),
    ...particleBlendState(p.blend), side: THREE.DoubleSide, transparent: true, depthWrite: false, depthFunc: THREE.LessDepth,
  })
}
