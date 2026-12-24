import type { BufferAttribute, InterleavedBufferAttribute } from 'three'
import { mapBurstBirths } from './attachmentParticleBirths.js'
import type { AmbientParticles } from './ambientParticles.js'

// These layers have identical geometry attributes at every birth. Keep the
// original birth order and shader times. No random draws are substituted.
function sameAttributes(p: AmbientParticles) {
  return p.shape === 'point' && !p.range && !p.speedVariation && !p.lifeVariation
    && !p.sizeVariation.some(Boolean) && !p.rotationVariation && !p.spin && !p.spinVariation
    && !p.randomFrameOnStart && !p.frequencyWinds && !p.birthTint
}

function upperBound(times: Float32Array, time: number) {
  let lo = 0, hi = times.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (times[mid] <= time) lo = mid + 1
    else hi = mid
  }
  return lo
}

// Count overlap in the same single precision as aState. Include the exact
// death boundary conservatively, even though the shader discards that slot.
function capacity(times: Float32Array, life: number) {
  let first = 0, peak = 0
  for (let i = 0; i < times.length; ++i) {
    while (Math.fround(times[i] - times[first]) > Math.fround(life)) first++
    peak = Math.max(peak, i - first + 1)
  }
  return peak
}

export function fixedBirthWindow(p: AmbientParticles, limit: number) {
  if (!p.mapSingleCycle || p.destructibleId !== undefined || !p.birthWindow || p.singleParticle
    || p.countVariation || p.parentBurst || p.parentPath || p.nestedSource || !sameAttributes(p)) return
  const births = mapBurstBirths(p, limit)
  if (!births?.length) return
  const times = Float32Array.from(births)
  const slots = capacity(times, p.life)
  if (slots >= times.length) return
  return {
    initial: times.subarray(0, slots),
    bind(state: BufferAttribute | InterleavedBufferAttribute) {
      let first = 0
      const offset = Math.fround(p.offset), warmup = Math.fround(p.prewarm ?? 0)
      return (time: number) => {
        const elapsed = Math.fround(Math.max(0, Math.fround(Math.fround(time) - offset)) + warmup)
        const start = Math.max(0, upperBound(times, elapsed) - slots)
        if (start === first) return
        first = start
        for (let i = 0; i < slots; i++) state.setX(i, times[first + i])
        state.needsUpdate = true
      }
    },
  }
}
