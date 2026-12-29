import { InstancedBufferAttribute, type InstancedBufferGeometry, type ShaderMaterial, Vector2 } from 'three'
import type { AmbientParticles } from './ambientParticles.js'
import { bindParticleWindow } from './mapEffectClock.js'
import { completedCycles, completedTicks, particleHz, ticksUntil } from './particleTicks.js'

const warmHz = particleHz / 2

// Negative ticks count back from the start of display. A prewarm step
// completes only on an even tick of the 60 Hz grid.
function births(tick: number, warm: number, count: number) {
  const end = tick < 0 ? 2 * Math.floor(tick / 2) : tick
  return Math.max(0, Math.floor((warm * particleHz + end) * count / particleHz))
}

export function pointSlots(p: AmbientParticles): number {
  const warm = p.prewarm ?? 0
  const life = ticksUntil(p.life + p.lifeVariation)
  // Once no prewarmed particles can remain, the count repeats every
  // second. Scan the transition and one full phase, even for long clips.
  const last = Math.min((p.duration - warm) * particleHz, life + particleHz - 1)
  let slots = 0
  for (let tick = 0; tick <= last; tick++) {
    slots = Math.max(slots, births(tick, warm, p.count) - births(tick - life, warm, p.count))
  }
  return slots
}

export function bindPointClock(
  p: AmbientParticles, geometry: InstancedBufferGeometry, material: ShaderMaterial,
  refill: (first: number, step?: number) => void,
): void {
  const warm = p.prewarm ?? 0, period = p.duration - warm
  const warmBirths = warm * p.count, life = ticksUntil(p.life + p.lifeVariation)
  const clock = new Vector2()
  const steps = new InstancedBufferAttribute(new Float32Array(pointSlots(p) * 4), 4)
  material.uniforms.uPointClock = { value: clock }
  geometry.setAttribute('aPointStep', steps)
  let lastTime = NaN, lastTotal = -1, filled = 0

  function sample(time: number) {
    if (time === lastTime) return
    lastTime = time
    if (time < p.offset) {
      geometry.instanceCount = 0
      clock.set(0, 0)
      return
    }
    const cycle = completedCycles(time, p.offset, period)
    const start = p.offset + cycle * period
    // At equality the old cycle still owns its final step. Compare the
    // absolute boundary directly, without adding period to a rounded start.
    const final = cycle > 0 && time === start
    const tick = final ? period * particleHz : Math.min(period * particleHz - 1, completedTicks(time, start))
    clock.set(tick, final ? 0 : time - (start + tick / particleHz))
    const total = births(tick, warm, p.count)
    // Keep the whole oldest batch. Initial age, individual lifespan and
    // death inside the attraction sphere are evaluated by the shader.
    const active = total - births(tick - life, warm, p.count)
    geometry.instanceCount = active
    if (!active || (lastTotal === total && filled >= active)) return
    for (let slot = 0; slot < active; slot++) {
      const ordinal = total - 1 - slot
      const prewarmed = ordinal < warmBirths
      const hz = prewarmed ? warmHz : particleHz
      const local = prewarmed ? ordinal : ordinal - warmBirths
      const step = Math.ceil((local + 1) * hz / p.count)
      const before = Math.floor((step - 1) * p.count / hz)
      const batch = Math.floor(step * p.count / hz) - before
      const initial = (local - before) / (batch * hz)
      steps.setXYZW(slot, initial, prewarmed ? warm * warmHz - step : 0, prewarmed ? 0 : step, ordinal)
    }
    steps.needsUpdate = true
    refill(total - 1, -1)
    lastTotal = total
    filled = active
  }
  sample(0)
  bindParticleWindow(material, sample)
}
