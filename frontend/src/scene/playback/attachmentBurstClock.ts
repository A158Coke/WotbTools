import { type ShaderMaterial, Vector2 } from 'three'
import type { AmbientParticles } from './ambientParticles.js'
import { hash } from './attachmentParticleBirths.js'
import { bindParticleWindow } from './mapEffectClock.js'
import { completedTicks, firstTickAfter, particleHz } from './particleTicks.js'

const unit = 2 ** 32
const threshold = particleHz * unit

type BurstTiming = Pick<AmbientParticles, 'count' | 'countVariation'> & {
  detachedBurst?: Pick<NonNullable<AmbientParticles['detachedBurst']>, 'finish' | 'gap' | 'end'>
}

export function detachedBirths(p: BurstTiming, limit: number): { tick: number; initial: number }[] | null {
  const burst = p.detachedBurst
  if (!burst || !Number.isSafeInteger(limit) || limit < 0) return null
  const { finish, gap, end } = burst
  const { count, countVariation } = p
  const last = completedTicks(finish)
  if (finish <= 0 || finish > 10 || last / particleHz !== finish
    || !Number.isFinite(gap) || gap < 0 || !Number.isFinite(end) || end <= 0
    || !Number.isInteger(count) || !Number.isInteger(countVariation)
    || count < 0 || countVariation < 0 || count + countVariation > 240) return null

  const births: { tick: number; initial: number }[] = []
  let pending = 0, origin = 0, start = 0
  while (origin < last && start < (last - origin) / particleHz) {
    const stop = Math.min(last - origin, completedTicks(start + end))
    for (let local = firstTickAfter(start); local <= stop; local++) {
      const tick = origin + local
      // hash is an unsigned 32-bit draw divided by 2^32. The remainder
      // plus a full step is below (60 + 240) * 2^32, exactly representable.
      pending += count * unit + countVariation * (hash(tick * 3 + 2) * unit)
      const n = Math.floor(pending / threshold)
      if (births.length + n > limit) return null
      pending -= n * threshold
      const span = Math.min(1 / particleHz, local / particleHz - start)
      for (let i = 0; i < n; i++) births.push({ tick, initial: i * span / n })
    }
    // Only the first step strictly past the end resets local time.
    // It emits nothing and preserves fractional credit for the next window.
    origin += stop + 1
    start = gap
  }
  return births
}

export function bindDetachedClock(p: AmbientParticles, material: ShaderMaterial): void {
  const clock = new Vector2()
  material.uniforms.uBurstClock = { value: clock }
  function sample(time: number) {
    // The birth table ends at finish. Existing particles continue to age.
    if (time < p.offset || time >= p.offset + p.duration) {
      clock.set(-1, 0)
      return
    }
    const tick = completedTicks(time, p.offset)
    clock.set(tick, time - (p.offset + tick / particleHz))
  }
  sample(0)
  bindParticleWindow(material, sample)
}
