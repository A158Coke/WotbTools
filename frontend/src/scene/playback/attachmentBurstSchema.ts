import type { AmbientParticles } from './ambientParticles.js'
import { validAlphaSegments, type AlphaSegments } from './attachmentAlphaCurve.js'
import { completedTicks, particleHz } from './particleTicks.js'
import type { DetachedBurst } from './attachmentBurstGeometry.js'

function directionAxis(axis: AlphaSegments) {
  if (!validAlphaSegments(axis) || axis.keys.length > 8 || axis.keys[0][0] !== 0) return false
  return axis.keys.every(([t, value, out, incoming], i, keys) => {
    if (keys[i].some(n => Math.abs(n) > 1e6)) return false
    const next = keys[i + 1]
    if (!next) return !axis.hold[i] && out === 0 && incoming === 0
    if (next[0] <= t) return false
    // Both tangents belong to the left key. Only holds and straight
    // lines preserve the nonzero-axis proof across the whole segment.
    const slope = axis.hold[i] ? 0 : (next[1] - value) / (next[0] - t)
    return out === slope && incoming === slope
  })
}

function stableDirection({ direction, variation }: DetachedBurst) {
  return Array.isArray(variation) && variation.length === 3
    && variation.every(v => Number.isFinite(v) && v >= 0 && v <= 1e6)
    && Array.isArray(direction) && direction.length === 3 && direction.every(directionAxis)
    && direction.some(({ keys, hold }, axis) => keys.every(([, v], i) =>
      Math.abs(v) > variation[axis] + 1e-6 && (i === 0 || hold[i - 1] || keys[i - 1][1] * v > 0)))
}

export function guaranteedBirth({ gap, end, finish }: Pick<DetachedBurst, 'gap' | 'end' | 'finish'>, count: number) {
  let active = 0, origin = 0
  for (let t = 1; t <= completedTicks(finish); t++) {
    const local = (t - origin) / particleHz
    const start = origin === 0 ? 0 : gap
    if (local > start + end) origin = t
    else if (local > start && ++active * count >= particleHz) return true
  }
  return false
}

function atlasFrame([x, y, w, h, dx, dy, dw, dh]: number[]) {
  return x >= 0 && y >= 0 && x + w > x && x + w <= 1 && y + h > y && y + h <= 1
    && dx === 0 && dy === 0 && dw === 1 && dh === 1
}

export function validDetached(p: AmbientParticles) {
  const plan = p.detachedBurst
  if (!plan || plan.schema !== 1 || !Number.isFinite(plan.finish) || plan.finish <= 0 || plan.finish > 10
      || !Number.isFinite(plan.gap) || plan.gap < 0 || plan.gap > 1e6
      || !Number.isFinite(plan.end) || plan.end < 1 / particleHz || plan.end >= plan.finish
      || completedTicks(plan.finish) / particleHz !== plan.finish
      || !Array.isArray(plan.poses) || plan.poses.length !== completedTicks(plan.finish)
      || !plan.poses.every(pose => Array.isArray(pose) && pose.length === 7
        && pose.every(n => Number.isFinite(n) && Math.abs(n) <= 1e6)
        && Math.abs(Math.hypot(...pose.slice(3)) - 1) < 1e-5)
      || !stableDirection(plan) || !guaranteedBirth(plan, p.count)) return false
  const gravity = p.constantForces?.[0]
  return p.shape === 'point' && p.position.every(v => v === 0) && p.range <= Math.PI
    && p.radius === 0 && p.innerRadius === 0 && p.speed <= 1e6 && p.speedVariation <= 1e6
    && p.blend === 'additive' && (p.orientation ?? 1) === 1 && !!p.stretchVelocity
    && p.stretchVelocity[0] > 0 && p.stretchVelocity[1] >= 0 && p.stretchVelocity.every(v => v <= 1e6)
    && !p.rotation && !p.rotationVariation && !p.spin && !p.spinVariation && !p.randomSpinDirection
    && !p.randomFrameOnStart && !p.frameFPS && !p.blendFrames && !p.loopFrames
    && p.frames.length === 1 && atlasFrame(p.frames[0])
    && Number.isSafeInteger(p.texture) && p.texture >= 0 && p.repeatCount === 1
    && Number.isInteger(p.count) && Number.isInteger(p.countVariation) && p.count + p.countVariation <= 240
    && p.birthWindow?.[0] === 0 && p.birthWindow[1] === plan.finish
    && p.life + p.lifeVariation <= 3 && p.duration === plan.finish + p.life + p.lifeVariation
    && !!p.alphaSegments && p.alphaSegments.keys[0][0] === 0 && p.alphaSegments.keys.at(-1)![0] <= 1
    && Array.isArray(p.velocityOverLife) && p.velocityOverLife[0]?.[0] === 0
    && p.velocityOverLife.every(key => Array.isArray(key) && key[0] <= 1 && key[1] >= 0)
    && p.constantForces?.length === 1 && gravity?.mode === 2 && gravity.power[0] > 0 && gravity.power[0] <= 1e6
    && gravity.power[1] === 0 && gravity.power[2] === 0 && gravity.window[0] === 0 && gravity.window[1] === p.duration
    && !('mdVariant' in p) && !('speedModifier' in p)
    && [p.basis, p.emissionBasis, p.effectCues, p.fresnel, p.environmentFog, p.softDepthSlope, p.startEvent,
      p.simpleForce, p.frequencyWinds, p.forceCycle, p.winds, p.wind, p.particleGravity, p.animSpeedOverLife,
      p.mapSingleCycle, p.layerLoop, p.spawnWindow, p.countSegments, p.spinOverLife, p.spinSegments, p.orderedWorldForces,
      p.parentBurst, p.parentPath, p.distanceRate, p.socketStretch, p.birthSpeed, p.pivot, p.prewarm, p.mapFog,
      gravity.gravitySegments, p.velocitySegments, p.turbulenceCurve, p.countVariationSegments,
      p.ignoreWorldScale, p.pointGravity, p.flow, p.noise, p.rotationVariationJitter].every(v => v === undefined)
}
