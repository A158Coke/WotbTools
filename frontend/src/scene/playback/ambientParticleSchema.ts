import { completedTicks, particleHz, ticksUntil } from './particleTicks.js'
import { validEffectCues } from './mapEffectClock.js'
import type { AmbientParticles } from './ambientParticles.js'
import { validDetached } from './attachmentBurstSchema.js'
import type { FrequencyWind } from '../particleWindNoise.js'
import { isFuseBlendEdges, isParticleBlend } from './particleBlending.js'
import { isMapParticleLoop } from './mapParticleLoops.js'
import { isNestedSource, isOverLifeForce } from './mapNestedParticles.js'
import { validAlphaSegments } from './attachmentAlphaCurve.js'
import { CURVE_KEYS, MAX_WINDS } from './ambientParticleShaders.js'

export type Pair = [number, number]
export type Vec3 = [number, number, number]
export type Wind = { direction: Vec3; power: number; scale: number; window: number; step: number }

export const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
export const pair = (v: unknown): v is Pair => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite)
export const triple = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
export const MAX_EMITTER_INSTANCES = 8192
const MAX_FRAMES = 64
// The map exporter recycles sentinel-lifetime single particles at 30 s so the
// bounded force integration stays finite; allow that window in the contract.
const MAX_SIMPLE_FORCE_LIFE = 30
const SHAPES: ReadonlySet<string> = new Set(['point', 'disc', 'ring', 'rect', 'sphere'])

export function curve(keys: unknown, high = Infinity, low = 0): keys is Pair[] {
  return Array.isArray(keys) && keys.length >= 1 && keys.length <= CURVE_KEYS
    && keys.every((key, i) => pair(key) && key[0] >= 0 && key[1] >= low && key[1] <= high
      && (i === 0 || key[0] > keys[i - 1][0]))
}

export function frequencyWind(value: unknown, ordered = false): value is FrequencyWind {
  const w = value as FrequencyWind | undefined
  return !!w && triple(w.direction) && pair(w.window) && 0 <= w.window[0] && w.window[0] < w.window[1]
    && finite(w.power) && finite(w.bias) && finite(w.frequency)
    && (ordered ? orderedWind(w) : w.turbulenceSegments === undefined
      && (w.frequency > 0 || (finite(w.turbulence) && w.turbulence > 0)))
    && (w.turbulence === undefined || (finite(w.turbulence) && w.turbulence >= 0 && w.turbulence <= 100))
    && (w.turbulenceFrequency === undefined || (finite(w.turbulenceFrequency) && w.turbulenceFrequency >= 0))
    && (w.backward === undefined || (Number.isSafeInteger(w.backward) && w.backward >= 0 && w.backward <= 100))
    && (w.velocityTurbulence === undefined || typeof w.velocityTurbulence === 'boolean')
}

export function windEntry(value: unknown): value is Wind {
  if (!value || typeof value !== 'object') return false
  const w = value as Wind
  return triple(w.direction) && [w.power, w.scale, w.window, w.step].every(finite)
    && w.power >= 0 && w.scale >= 0 && w.window > 0 && w.step > 0
}

export function validParentBurst(value: NonNullable<AmbientParticles['parentBurst']>) {
  return !!value && Array.isArray(value.parents) && value.parents.length > 0 && value.parents.length <= 128
    && value.parents.every((row, i, list) => row && finite(row.at) && row.at >= 0 && row.at <= 6
      && (!i || row.at >= list[i - 1].at) && finite(row.life) && row.life > 0 && row.life <= 6
      && triple(row.position) && triple(row.velocity) && pair(row.size) && row.size.every(v => v >= 0)
      && Array.isArray(row.basis) && row.basis.length === 4 && row.basis.every(finite)
      && Math.abs(Math.hypot(...row.basis) - 1) < 1e-5)
    && (value.sameTick === undefined || (value.sameTick === true && value.parents.length === 1
      && value.parents[0].at === 0 && value.parents[0].velocity.every(n => n === 0)
      && value.scale !== undefined && Array.isArray(value.forces) && value.forces.length === 0))
    && (value.scale === undefined || (Array.isArray(value.scale) && value.scale.length === 2 && value.scale.every(validAlphaSegments)))
    && Array.isArray(value.forces) && value.forces.length <= 4 && value.forces.every(f => f
      && (f.kind === 'wind' ? frequencyWind(f) : (f.kind === 'drag' || f.kind === 'grav')
        && pair(f.window) && f.window[0] >= 0 && f.window[1] > f.window[0] && triple(f.power)))
}

function validDistance(p: AmbientParticles) {
  if (p.environmentFog !== undefined && p.environmentFog !== true) return false
  if (p.distanceRate !== undefined) {
    if (!p.parentPath || !finite(p.distanceRate) || p.distanceRate <= 0 || p.count !== 0 || p.countVariation !== 0
      || p.birthWindow?.[0] !== 0 || p.birthWindow[1] !== p.duration) return false
    if (p.turbulenceCurve !== undefined && (!validAlphaSegments(p.turbulenceCurve)
      || p.frequencyWinds?.length !== 1 || !p.frequencyWinds[0]?.turbulence)) return false
  } else if (p.turbulenceCurve !== undefined) return false
  return true
}

function validSocketPoses(poses: number[][], count: number) {
  return Array.isArray(poses) && count > 0 && count <= 8192 && poses.length === count
    && poses.every(pose => Array.isArray(pose) && pose.length === 7 && pose.every(Number.isFinite)
      && pose.slice(3).some(value => value !== 0))
}

function validSocketForces(p: AmbientParticles) {
  const f = p.socketForces
  if (!f || !p.socketBirthPoses || !p.spawnWindow || p.countVariation || p.prewarm || p.forceCycle
    || !p.simpleForce || p.simpleForce.world || p.simpleForce.axes.some(axis => axis.length !== 1)
    || (p.orientation ?? 1) !== 1 || !Number.isSafeInteger(p.count)
    || !Number.isSafeInteger(f.frequency) || f.frequency <= 0 || f.frequency % 60 || f.frequency % p.count) return false
  const ticks = p.socketBirthPoses.length * (f.frequency / p.count)
    + Math.ceil((p.life + p.lifeVariation) * 60) * (f.frequency / 60)
  return ticks < 2048 && Array.isArray(f.values) && f.values.length === ticks + 1 && f.values.every(triple)
}

function validSocketRate(p: AmbientParticles, [start, end]: Pair) {
  if (p.orderedWorldForces === undefined) return p.countVariation > 0
  if (start !== 0 || end < 1 / particleHz || end > 1024 || p.countVariation !== 0
      || p.forceCycle !== undefined || p.birthSpeed !== undefined || p.ignoreWorldScale !== undefined
      || (p.orientation ?? 1) !== 1) return false
  const full = Math.floor(completedTicks(end) * p.count / particleHz)
  // A fractional last step may carry a pose, but never an extra birth.
  return full > 0 && full <= MAX_EMITTER_INSTANCES && (full + 1) / p.count > end
}

function validSocketSteps(p: AmbientParticles) {
  const window = p.birthWindow
  return p.socketStepPoses !== undefined && p.mapSingleCycle === true && p.repeatCount === 1 && pair(window)
    && !p.prewarm && !p.singleParticle && validSocketRate(p, window)
    && !p.nestedSource && !p.parentPath && !p.parentBurst && !p.socketBirthPoses
    && validSocketPoses(p.socketStepPoses, p.orderedWorldForces === 1
      ? ticksUntil(window[1]) : Math.ceil((window[1] - window[0]) * particleHz))
}

function finiteParent(p: AmbientParticles) {
  return p.mapSingleCycle === true && p.nestedSource === undefined && p.socketBirthPoses === undefined
    && p.layerLoop === undefined && !p.prewarm && p.duration > 0 && p.duration <= 6
}

function validParentPath(p: AmbientParticles) {
  if (!validDistance(p)) return false
  const { parentPath: path, parentBurst: burst } = p
  if (burst !== undefined) {
    return path === undefined && p.shape === 'point' && finiteParent(p) && p.singleReplenish === undefined
      && p.countVariation === 0 && validParentBurst(burst) && burst.parents.at(-1)!.at <= p.duration
      && (!burst.sameTick || (p.birthWindow?.[0] === 0 && p.duration === burst.parents[0].life))
  }
  if (path === undefined) return true
  return p.shape === 'sphere' && finiteParent(p) && p.singleParticle === undefined
    && Array.isArray(path) && path.length === Math.ceil(p.duration * 60) && path.every(triple)
}

// Invalid orientations can have zero low bits. Count invalid records
// separately so they cannot disappear beside successfully built siblings.
export function nestedRateCounts(data: unknown) {
  if (data === undefined) return { expected: 0, invalid: 0 }
  if (!data || typeof data !== 'object' || !('schema' in data) || data.schema !== 1
      || !('layers' in data) || !Array.isArray(data.layers) || !data.layers.length) {
    return { expected: 0, invalid: 1 }
  }
  let expected = 0, invalid = 0
  for (const row of data.layers) {
    if (!particlesEntry(row) || (!row.parentPath && !row.parentBurst)) {
      invalid++
      continue
    }
    expected += [1, 2, 4, 8].filter(bit => (row.orientation ?? 1) & bit).length
  }
  return { expected, invalid }
}

// Counts on a curved layer bound its control points. They must never
// silently replace the authored curves as constant emission rates.
export function boundedRate(curve: unknown, limit: number, minValue = 0, minControl = -limit) {
  if (!validAlphaSegments(curve)) return false
  return curve.keys.every(([time, value, outgoing, incoming], i, keys) => {
    if (value < minValue || value > limit) return false
    const next = keys[i + 1]
    if (!next) return true
    const span = next[0] - time
    const a = value + span * outgoing / 3, b = next[1] - span * incoming / 3
    return span > 0 && a >= minControl && a <= limit && b >= minControl && b <= limit
  })
}

function validRateWindow(p: AmbientParticles) {
  if (p.countSegments === undefined && p.countVariationSegments === undefined) return true
  const window = p.birthWindow
  return pair(window) && window[0] === 0 && window[1] >= 1 / 60 && window[1] <= 1024
    && window[1] * (p.count + p.countVariation) <= MAX_EMITTER_INSTANCES
    && (p.repeatCount === 1 || p.clearOnRestart === true)
    && !p.prewarm && !p.spawnWindow && !p.layerLoop && !p.mapSingleCycle
    && !p.socketStepPoses && !p.singleParticle && !p.parentBurst && !p.parentPath && !p.nestedSource
    && boundedRate(p.countSegments, p.count) && boundedRate(p.countVariationSegments, p.countVariation)
}

function validSteadyStretch(p: AmbientParticles) {
  // Full-window sockets reuse a bounded ring of births. The
  // effect clock clears it on each restart, without recycling the tail.
  return pair(p.birthWindow) && p.birthWindow[0] === 0 && p.birthWindow[1] === p.duration
    && !!p.stretchVelocity && (p.orientation ?? 1) === 1 && !p.constantForces
    && !p.mapSingleCycle && !p.layerLoop && !p.prewarm && !p.countVariation && !p.speedVariation
    && p.duration * p.count >= 1 && p.count * (p.life + p.lifeVariation) <= MAX_EMITTER_INSTANCES
}

function validSocketStretch(p: AmbientParticles) {
  if (p.socketStretch === undefined) return true
  // A non-degenerate local direction and integral tick spacing let a live
  // socket use the existing ring, including its explicit clearing deadline.
  const [base, factor] = p.stretchVelocity ?? [0, 0]
  return p.socketStretch === true && p.ignoreWorldScale === true && p.clearOnRestart === true
    && base > 0 && factor >= 0 && finite(Math.fround(base + factor * p.speed))
    && finite(Math.fround(p.speed)) && p.startEvent === undefined && p.stopAt === undefined
    && p.shape === 'rect' && p.speed >= 2 ** -23 && 60 % p.count === 0 && p.offset === 0
    && !p.velocityOverLife && !p.emitterOffset && !p.spawnWindow && !p.countSegments
    && validSteadyStretch(p)
}

function fullStrip(frames: number[][]) {
  return frames.every((frame, i) =>
    frame.every((v, j) => v === [i / frames.length, 0, 1 / frames.length, 1, 0, 0, 1, 1][j]))
}

function validNoise(p: AmbientParticles) {
  const noise = p.noise, drag = p.constantForces?.[0]
  return !!noise && p.flow === undefined && p.blend === 'alpha' && p.randomFrameOnStart === true
    && !p.blendFrames && !p.frameFPS && !p.loopFrames && !p.colorOverLife && !p.alphaSegments
    && p.alpha === 1 && p.alphaOverLife.length === 1 && p.alphaOverLife[0][0] === 0 && p.alphaOverLife[0][1] === 1
    && p.shape === 'disc' && p.radius === 0 && p.innerRadius === 0 && p.speed === 0
    && (!p.spinOverLife || (p.spinOverLife.length === 1 && p.spinOverLife[0][0] === 0))
    && drag?.mode === 1 && drag.power.every(v => v >= 0) && drag.power.some(v => v > 0)
    && Number.isInteger(p.prewarm) && Number.isInteger(p.duration) && p.count <= 30
    && pair(noise.scroll) && [...noise.scroll, noise.scale].every(v => finite(v) && Math.abs(v) <= 3.4028234663852886e38 / 8)
    && validAlphaSegments(noise.erosion) && noise.erosion.keys[0][0] === 0 && noise.erosion.keys.at(-1)![0] <= 1
    && noise.erosion.keys.every(key => key.every(v => finite(Math.fround(v))))
}

function validFlow(p: AmbientParticles) {
  const flow = p.flow, gravity = p.constantForces?.[0]
  return !!flow && p.noise === undefined && p.frames.length === 1
    && [flow.speed, flow.strength].every(v => finite(v) && finite(Math.fround(v * 6)))
    && (p.blend === 'alpha' || p.blend === 'additive') && (p.shape === 'rect' || p.shape === 'point')
    && 30 % p.count === 0 && gravity?.mode === 2 && gravity.power[0] !== 0
    && gravity.power[1] === 0 && gravity.power[2] === 0
    && [p.frameFPS, p.randomFrameOnStart, p.blendFrames].every(v => v === undefined)
}

function validPrewarmedMap(p: AmbientParticles) {
  const map = p.flow ?? p.noise, warm = p.prewarm
  const force = p.constantForces?.[0]
  return !!map && Number.isSafeInteger(p.texture) && p.texture >= 0
    && Number.isSafeInteger(map.texture) && map.texture >= 0 && map.texture !== p.texture
    && fullStrip(p.frames) && (p.orientation ?? 1) === 1 && p.clearOnRestart === true
    && p.birthWindow?.[0] === 0 && p.birthWindow[1] === p.duration && p.duration <= 10000
    && finite(warm) && warm >= p.life + p.lifeVariation && warm < p.duration
    && Number.isInteger(warm * 30) && Number.isInteger(p.duration * 60)
    && Number.isInteger(p.count) && Number.isInteger(warm * p.count)
    && !p.countVariation && !p.speedVariation && p.constantForces?.length === 1
    && force?.window[0] === 0 && force.window[1] === p.duration
    && [p.mapSingleCycle, p.layerLoop, p.spawnWindow, p.countSegments, p.distanceRate, p.velocityOverLife,
      p.spinSegments, p.stretchVelocity, p.socketStretch, p.fresnel, p.startEvent, p.ignoreWorldScale,
      p.animSpeedOverLife].every(v => v === undefined)
    && (p.noise === undefined ? validFlow(p) : validNoise(p))
}

function validPointGravity(p: AmbientParticles) {
  const force = p.pointGravity
  if (!force || !pair(p.birthWindow) || p.birthWindow[0] !== 0 || p.birthWindow[1] !== p.duration
      || p.clearOnRestart !== true || p.repeatCount !== undefined || !Number.isInteger(p.duration)
      || p.duration > 10000 || !Number.isInteger(p.prewarm ?? 0) || (p.prewarm ?? 0) >= p.duration
      || !Number.isInteger(p.count) || p.count > 120 || p.countVariation || p.life + p.lifeVariation > 3
      || !Number.isSafeInteger(p.texture) || p.texture < 0 || p.shape !== 'rect' || p.speed || p.speedVariation
      || p.spin || p.spinVariation || p.randomFrameOnStart || (p.orientation ?? 1) !== 1
      || !['alpha', 'additive'].includes(p.blend) || !finite(p.frameFPS) || p.frameFPS <= 0 || p.frameFPS > 60
      || !p.frames.every(([u, v, w, h, x, y, a, b]) =>
        u >= 0 && v >= 0 && w > 0 && h > 0 && u + w <= 1 && v + h <= 1 && !x && !y && a === 1 && b === 1)) return false
  if ([p.flow, p.noise, p.mapSingleCycle, p.layerLoop, p.spawnWindow, p.countSegments, p.distanceRate,
    p.velocityOverLife, p.spinOverLife, p.spinSegments, p.stretchVelocity, p.fresnel, p.startEvent, p.ignoreWorldScale,
    p.animSpeedOverLife, p.sizeXSegments, p.sizeYSegments, p.constantForces, p.effectCues, p.forceCycle,
    p.wind, p.winds, p.frequencyWinds, p.simpleForce, p.particleGravity, p.rotationVariationJitter]
    .some(value => value !== undefined)) return false
  return [force.center, force.power, force.powerVariation, force.spin, force.spinVariation]
    .every(v => triple(v) && v.every(x => Math.abs(x) <= 1e6))
    && finite(force.radius) && force.radius > 0 && force.radius <= 1e6
    && force.powerVariation.every(x => x >= 0) && force.spinVariation.every(x => x >= 0)
    && (force.animation === undefined || (boundedRate(force.animation, 1e6, 0, 0)
      && force.animation.keys.length <= CURVE_KEYS && force.animation.keys[0][0] === 0 && force.animation.keys.at(-1)![0] <= 1))
}

function validClear(p: AmbientParticles) {
  if (p.pointGravity !== undefined) return validPointGravity(p)
  const textured = p.flow !== undefined || p.noise !== undefined
  if (p.clearOnRestart === undefined) return !textured
  if (p.clearOnRestart !== true || p.repeatCount !== undefined) return false
  if (p.spawnWindow !== undefined) return !textured && p.birthWindow === undefined
  const drag = p.constantForces?.[0]
  if ([p.effectCues, p.forceCycle, p.wind, p.winds, p.frequencyWinds, p.simpleForce, p.particleGravity]
    .some(v => v !== undefined)) return false
  if (textured) return validPrewarmedMap(p)
  if (!p.countSegments) return validSteadyStretch(p)
  return !!p.birthWindow
    && p.duration <= 1024 && p.constantForces?.length === 1 && drag?.mode === 1 && drag.window[0] === 0
    && p.birthWindow[1] + p.life + p.lifeVariation <= Math.min(p.duration, drag.window[1])
}

function validWindCycle(p: AmbientParticles) {
  if (!p.frequencyWinds?.length || p.forceCycle !== p.duration || p.spawnWindow || p.repeatCount || p.countVariation) return false
  if (!p.birthWindow) return !p.layerLoop
  const loop = p.layerLoop
  const [start, end] = p.birthWindow
  return !!loop && !p.prewarm && start === 0 && end === loop.finish && end >= 1 / 60
    && loop.gap === 0 && loop.gapVariation === 0 && loop.activeVariation === 0 && !loop.startJitter
    && end * p.count <= MAX_EMITTER_INSTANCES && end + p.life + p.lifeVariation <= p.duration
}

function orderedWind(w: FrequencyWind) {
  const amplitude = w.turbulenceSegments
  if (w.frequency < 0 || !finite(w.turbulenceFrequency) || !finite(w.turbulence)
      || !Number.isInteger(w.backward) || typeof w.velocityTurbulence !== 'boolean') return false
  return amplitude === undefined || (w.turbulence === 0 && boundedRate(amplitude, 100, 0, 0)
    && amplitude.keys.length <= 16 && amplitude.keys.every(k => k[0] <= 1))
}

function signedLifeCurve(value: unknown) {
  return validAlphaSegments(value) && value.keys.length <= CURVE_KEYS && value.keys.at(-1)![0] <= 1
    && boundedRate(value, 1e6, -1e6)
}

function validGravity(p: AmbientParticles) {
  const stack = p.constantForces ?? []
  const curves = stack.filter(f => f.gravitySegments !== undefined)
  if (!curves.length) return true
  const [gravity] = curves
  return p.orderedWorldForces === 1 && curves.length === 1 && gravity.mode === 2
    && stack.filter(f => f.mode === 2).length === 1 && gravity.power.every(v => v === 0)
    && signedLifeCurve(gravity.gravitySegments)
}

function validOrderedClock(p: AmbientParticles) {
  if ([p.wind, p.winds, p.simpleForce, p.particleGravity, p.overLifeForce, p.turbulenceCurve,
    p.socketBirthPoses, p.effectCues].some(v => v !== undefined) || p.prewarm) return false
  if (p.countSegments || p.socketStepPoses) return p.forceCycle === undefined
  return !!p.layerLoop && validWindCycle(p) && p.duration <= 1024
    && p.count * (p.life + p.lifeVariation) <= MAX_EMITTER_INSTANCES
}

function validSpeed(p: AmbientParticles, end: number) {
  const birth = p.birthSpeed, velocity = p.velocitySegments
  if (birth !== undefined && (!p.countSegments || !curve(birth) || birth[0][0] !== 0
      || birth[0][1] !== p.speed || birth.at(-1)![0] > end)) return false
  return velocity === undefined || (p.velocityOverLife === undefined && signedLifeCurve(velocity))
}

function validForceStack(p: AmbientParticles) {
  if (!validGravity(p)) return false
  if (p.orderedWorldForces === undefined) return p.birthSpeed === undefined && p.velocitySegments === undefined
  if (p.orderedWorldForces !== 1 || !p.frequencyWinds?.length
      || !pair(p.birthWindow) || !validOrderedClock(p)
      || p.frequencyWinds.filter(w => w.turbulenceSegments).length > 1) return false
  const [start, end] = p.birthWindow
  const until = end + p.life + p.lifeVariation
  if (!p.constantForces) {
    const [wind] = p.frequencyWinds
    if ((!p.socketStepPoses && !p.countSegments) || p.frequencyWinds.length !== 1
        || !wind.velocityTurbulence || !(wind.turbulence || wind.turbulenceSegments)) return false
  }
  return start === 0 && until <= p.duration && validSpeed(p, end)
    && [...(p.constantForces ?? []), ...p.frequencyWinds].every(f => f.window[0] === 0 && f.window[1] >= until)
}

export function particlesEntry(value: unknown): value is AmbientParticles {
  if (!value || typeof value !== 'object') return false
  const p = value as AmbientParticles
  const winds = p.winds === undefined ? (p.wind ? [p.wind] : []) : p.winds
  return SHAPES.has(p.shape) && validParentPath(p) && validRateWindow(p)
    && triple(p.position)
    && Array.isArray(p.frames) && p.frames.length >= 1 && p.frames.length <= MAX_FRAMES
    && p.frames.every(f => Array.isArray(f) && f.length === 8 && f.every(Number.isFinite))
    && (p.shape !== 'rect' || (triple(p.rectSize) && p.rectSize.every(v => v >= 0)))
    && (p.emissionBasis === undefined || (Array.isArray(p.emissionBasis) && p.emissionBasis.length === 4
      && p.emissionBasis.every(Number.isFinite) && p.emissionBasis.some(v => v !== 0)))
    && (p.destructibleId === undefined || (Number.isSafeInteger(p.destructibleId) && p.destructibleId > 0
      && p.mapSingleCycle === true && p.startEvent === undefined))
    && (p.velocityDirection === undefined || (p.velocityDirection === 'radial' && ['disc', 'ring', 'sphere'].includes(p.shape))
      || (p.velocityDirection === 'horizontal' && p.shape === 'sphere'))
    && (p.shape !== 'sphere' || (typeof p.sphereSurface === 'boolean' || p.sphereSurface === undefined))
    && [p.count, p.life, p.radius, p.innerRadius, p.angleBase, p.angleVariation, p.range,
      p.speed, p.speedVariation, p.rotation, p.rotationVariation, p.spin,
      p.alpha, p.duration, p.offset].every(finite)
    && (p.rotationVariationJitter === undefined || (finite(p.rotationVariationJitter) && p.rotationVariationJitter >= 0
      && finite(Math.fround(Math.abs(p.rotation) + Math.abs(p.rotationVariation) + p.rotationVariationJitter))))
    && (p.count > 0 || p.distanceRate !== undefined) && p.life > 0 && p.radius >= 0 && p.innerRadius >= 0 && p.innerRadius <= p.radius
    && p.angleVariation >= 0 && p.range >= 0 && p.speed >= 0 && p.speedVariation >= 0
    && validEffectCues(p)
    && p.duration > 0 && p.offset >= 0 && p.alpha >= 0 && p.alpha <= 1
    && [p.countVariation, p.lifeVariation].every(finite) && p.countVariation >= 0 && p.lifeVariation >= 0
    && (p.spinVariation === undefined || finite(p.spinVariation))
    && pair(p.size) && p.size.every(v => v >= 0) && pair(p.sizeVariation) && p.sizeVariation.every(v => v >= 0)
    && isParticleBlend(p.blend) && triple(p.color)
    && curve(p.alphaOverLife, 1) && curve(p.sizeOverLife, 1e6)
    && (p.sizeOverLifeY === undefined || curve(p.sizeOverLifeY, 1e6))
    && (p.spinOverLife === undefined || curve(p.spinOverLife, 1e6, -1e6))
    && [p.alphaSegments, p.sizeXSegments, p.sizeYSegments, p.spinSegments]
      .every(value => value === undefined || validAlphaSegments(value))
    && (p.fresnel === undefined || (pair(p.fresnel) && p.fresnel[0] >= 0 && p.fresnel[0] <= 1 && p.fresnel[1] > 0))
    && (p.simpleForce === undefined || (p.simpleForce && typeof p.simpleForce.world === 'boolean'
      && p.life + p.lifeVariation <= MAX_SIMPLE_FORCE_LIFE && Array.isArray(p.simpleForce.axes) && p.simpleForce.axes.length === 3
      && p.simpleForce.axes.every(keys => curve(keys, Infinity, -Infinity))
      && (p.simpleForce.overLife === undefined || curve(p.simpleForce.overLife, Infinity, -Infinity))))
    && (p.orientation === undefined || (Number.isSafeInteger(p.orientation) && p.orientation >= 1 && p.orientation <= 15))
    && (p.constantForces === undefined || (Array.isArray(p.constantForces) && p.constantForces.length > 0
      && p.constantForces.length <= 4 && p.life + p.lifeVariation <= 6 && p.constantForces.every(f =>
        f && [1, 2].includes(f.mode) && triple(f.power) && pair(f.window) && f.window[0] >= 0 && f.window[1] >= f.window[0])))
    && (p.prewarm === undefined || (Number.isFinite(p.prewarm) && p.prewarm >= 0))
    && (p.forceCycle === undefined || (finite(p.forceCycle) && p.forceCycle > 0))
    && (p.repeatCount === undefined || (Number.isSafeInteger(p.repeatCount) && p.repeatCount > 0))
    && (p.mapSingleCycle === undefined || (p.mapSingleCycle === true && p.birthWindow !== undefined
      && (p.repeatCount === undefined || p.socketStepPoses !== undefined) && p.spawnWindow === undefined))
    && (p.socketStepPoses === undefined || validSocketSteps(p))
    && (p.singleParticle === undefined || (p.singleParticle === true && p.mapSingleCycle === true && p.nestedSource === undefined))
    && (p.singleReplenish === undefined || (p.singleReplenish === true && p.singleParticle === true && p.lifeVariation === 0))
    && (p.layerLoop === undefined || (p.birthWindow !== undefined && p.mapSingleCycle === undefined
      && p.spawnWindow === undefined && p.repeatCount === undefined && isMapParticleLoop(p.layerLoop, p.duration)))
    && (p.pivot === undefined || pair(p.pivot))
    && (p.nestedSource === undefined || (p.mapSingleCycle === true && isNestedSource(p.nestedSource)))
    && (p.overLifeForce === undefined || (p.nestedSource !== undefined && isOverLifeForce(p.overLifeForce)))
    && (p.frequencyWinds === undefined || (p.life + p.lifeVariation <= 6
      && Array.isArray(p.frequencyWinds) && p.frequencyWinds.length > 0 && p.frequencyWinds.length <= MAX_WINDS
      && p.frequencyWinds.every(w => frequencyWind(w, p.orderedWorldForces === 1))))
    && validForceStack(p)
    && (p.birthTint === undefined || ((p.mapSingleCycle || p.countSegments || validWindCycle(p)) && Array.isArray(p.birthTint)
      && p.birthTint.length === 4 && p.birthTint.every(keys => curve(keys, 1) && keys[keys.length - 1][0] <= 1)))
    && (p.particleGravity === undefined || (p.life + p.lifeVariation <= 6
      && curve(p.particleGravity, Infinity, -Infinity)))
    && (p.stretchVelocity === undefined || pair(p.stretchVelocity))
    && (p.birthWindow === undefined || (pair(p.birthWindow) && p.birthWindow[0] >= 0
      && p.birthWindow[1] > p.birthWindow[0] && p.birthWindow[1] <= p.duration))
    && validClear(p) && validSocketStretch(p)
    && (p.detachedBurst === undefined || validDetached(p))
    && (p.spawnWindow === undefined || (pair(p.spawnWindow) && p.spawnWindow[0] >= 0
      && p.spawnWindow[1] > p.spawnWindow[0] && p.spawnWindow[1] <= p.duration
      && (p.socketBirthPoses !== undefined || p.spawnWindow[1] - p.spawnWindow[0] <= p.life + p.lifeVariation)))
    && (p.socketBirthPoses === undefined || (Array.isArray(p.socketBirthPoses) && p.spawnWindow !== undefined
      && p.birthWindow === undefined && (p.repeatCount === 1 || (p.clearOnRestart === true && !p.countVariation
        && !p.prewarm && p.spawnWindow[1] + p.life + p.lifeVariation <= p.duration))
      && validSocketPoses(p.socketBirthPoses, Math.floor(p.count * (p.spawnWindow[1] - p.spawnWindow[0])))))
    && (p.socketForces === undefined || validSocketForces(p))
    && (p.velocityOverLife === undefined || curve(p.velocityOverLife, 1e6, -1e6))
    && (p.animSpeedOverLife === undefined || curve(p.animSpeedOverLife, 1e6))
    && (p.colorOverLife === undefined
      || (Array.isArray(p.colorOverLife) && p.colorOverLife.length === 3
        && p.colorOverLife.every(c => curve(c, 16))))
    && (p.frameFPS === undefined || (finite(p.frameFPS) && p.frameFPS >= 0))
    && (p.loopFrames === undefined || typeof p.loopFrames === 'boolean')
    && (p.blendFrames === undefined || typeof p.blendFrames === 'boolean')
    && (p.randomFrameOnStart === undefined || typeof p.randomFrameOnStart === 'boolean')
    && Array.isArray(winds) && winds.length <= MAX_WINDS && winds.every(windEntry)
    && (p.emitterOffset === undefined || (p.ignoreWorldScale === true && triple(p.emitterOffset)))
    && (p.ignoreWorldScale === undefined || typeof p.ignoreWorldScale === 'boolean')
    && (p.fuseBlendEdges === undefined || (p.blend === 'fuse-add' && isFuseBlendEdges(p.fuseBlendEdges)))
    && (p.mapFog === undefined || typeof p.mapFog === 'boolean')
    && (p.stopAt === undefined || (p.startEvent === "battleStart" && finite(p.stopAt) && p.stopAt > (p.offset ?? 0)))
    && (p.startEvent === undefined || p.startEvent === "battleStart")
    && (p.softDepthSlope === undefined || (finite(p.softDepthSlope) && p.softDepthSlope > 0))
    && (p.basis === undefined || (Array.isArray(p.basis) && p.basis.length === 4 && p.basis.every(Number.isFinite)))
    && (p.lod === undefined || (!!p.lod && Array.isArray(p.lod.distances) && p.lod.distances.length === 4
      && p.lod.distances.every(Number.isFinite)
      && Array.isArray(p.lod.active) && p.lod.active.length === 4
      && p.lod.active.every(active => typeof active === 'boolean')))
}
