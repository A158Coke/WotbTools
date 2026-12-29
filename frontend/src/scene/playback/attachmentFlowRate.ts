import { type ShaderMaterial, Vector4 } from 'three'
import type { AmbientParticles } from './ambientParticles.js'
import { bindParticleWindow } from './mapEffectClock.js'
import { completedCycles, completedTicks, particleHz, ticksUntil } from './particleTicks.js'

// The tightest gap can straddle the switch from 30 to 60 Hz. For each
// phase in one second, compare the latest possible old birth (warmup)
// with the earliest possible reuse (normal). The discrepancy is at most
// one 60 Hz tick, smaller than a full inter-birth interval.
export function rateSlots(p: AmbientParticles) {
  const life = p.life + p.lifeVariation
  if (!p.noise) return Math.ceil(life * p.count)
  const ticks = ticksUntil(life)
  const slots = Math.ceil(ticks * p.count / particleHz)
  for (let i = 1; i <= p.count; i++) {
    const old = 2 * Math.ceil(i * 30 / p.count)
    if (Math.ceil((i + slots) * particleHz / p.count) - old < ticks) return slots + 1
  }
  return slots
}

// Fixed-rate windows use the same bounded ring when every birth falls on
// a full simulation step. Explicit schedules and moving layers own other clocks.
export function usesRateClock(p: AmbientParticles) {
  if (p.flow || p.noise) return true
  return p.repeatCount === 1 && p.birthWindow?.[0] === 0 && !p.prewarm
    && !p.countVariation && Number.isInteger(p.count) && particleHz % p.count === 0
    && p.duration <= 10000 && !p.mapSingleCycle && !p.countSegments && !p.layerLoop
    && !p.effectCues && !p.startEvent && !p.spawnWindow && !p.distanceRate
    && p.shape === 'point' && !p.speed && !p.speedVariation && !p.constantForces
    && !p.simpleForce && !p.particleGravity && !p.frequencyWinds && !p.wind && !p.winds
}

// Muzzle instances clone the preset material, but neither the binding
// nor its mutable uniform belongs to the shared geometry or to the preset.
const rateSources = new WeakMap<ShaderMaterial, AmbientParticles>()

export function instanceRateClock(source: ShaderMaterial, target: ShaderMaterial) {
  const row = rateSources.get(source)
  return row && createRateClock(target, row)
}

export function bindRateClock(material: ShaderMaterial, p: AmbientParticles) {
  rateSources.set(material, p)
  bindParticleWindow(material, createRateClock(material, p))
}

// A prewarmed effect reaches its authored end before the next update clears
// it and runs the warmup again. Keep the last birth and fractional age apart
// so the shader never has to subtract two times near 10,000 seconds.
function createRateClock(material: ShaderMaterial, p: AmbientParticles) {
  const warm = p.prewarm ?? 0, period = p.duration - warm
  const once = p.repeatCount === 1
  const stop = once ? completedTicks(p.birthWindow![1]) : Infinity
  const clock = new Vector4(0, 0, p.count, rateSlots(p))
  material.uniforms.uRateClock = { value: clock }
  function sample(time: number, origin = 0) {
    const offset = origin + p.offset
    if (time < offset || (once && time >= offset + p.duration)) {
      clock.x = -1
      return
    }
    let cycle = completedCycles(time, offset, period)
    if (cycle > 0 && time === offset + cycle * period) cycle--
    const start = offset + cycle * period
    const births = Math.floor(Math.min(stop, completedTicks(time, start)) * p.count / particleHz)
    clock.x = warm * p.count + births
    clock.y = time - (start + Math.ceil(births * particleHz / p.count) / particleHz)
  }
  sample(0)
  return sample
}

// The CPU supplies a bounded ring. Each occupied slot represents the
// most recent birth of that index. The newest particle starts at age zero.
export const rateAge = /* glsl */ `
  int slots = int(uRateClock.w);
  int previous = (int(uRateClock.x) + slots - 1 - gl_InstanceID) % slots;
  if (int(uRateClock.x) <= previous) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  #if RATE_NOISE
    // A new particle is born at the end of the first update reaching
    // its integral threshold. The last warmup birth still uses 30 Hz.
    int count = int(uRateClock.z);
    int last = int(uRateClock.x);
    int born = last - previous;
    bool warm = born <= int(uPrewarm) * count;
    int lastTick = (last * 60 + count - 1) / count;
    int tick = warm ? 2 * ((born * 30 + count - 1) / count) : (born * 60 + count - 1) / count;
    float age = float(lastTick - tick) / 60.0 + uRateClock.y;
    float effectTime = float(lastTick) / 60.0 + uRateClock.y;
    vNoiseTime = 1.0 + (warm ? 1.0 / 30.0 : 1.0 / 60.0) + age;
  #else
    float age = float(previous) / uRateClock.z + uRateClock.y;
    float warmAge = max(0.0, round(uPrewarm * uRateClock.z) - uRateClock.x + float(previous)) / uRateClock.z;
    float effectTime = uRateClock.x / uRateClock.z + uRateClock.y;
  #endif
`

export const rateMapVaryings = /* glsl */ `
  #if RATE_CLOCK
    uniform vec4 uRateClock;
  #endif
  #if RATE_FLOW
    uniform vec2 uFlowRateAndStrength;
    varying vec3 vFlowData;
  #elif RATE_NOISE
    varying float vNoiseTime;
  #endif
`

// Position advances before each acceleration. The sum of n impulses at dt,
// 2dt, ..., n*dt is n*dt*(age-(n+1)*dt/2). Warmup is 30 Hz. From the
// first displayed frame onwards the preview advances on its 60 Hz grid.
export const flowGravity = /* glsl */ `
  float liveAge = max(age - warmAge, 0.0);
  float liveSteps = floor(liveAge * 60.0) / 60.0;
  float fall = warmAge * (age - 0.5 * (warmAge + 1.0/30.0))
             + liveSteps * (liveAge - 0.5 * (liveSteps + 1.0/60.0));
  worldDisplacement = worldSpeed * age;
  worldDisplacement.y -= uNativeForces[0].x * fall;
`
