import { curveValue, validAlphaSegments, type AlphaSegments } from './attachmentAlphaCurve.js'
import { hash } from './attachmentParticleBirths.js'

export interface Property {
  base: number[]
  spread?: number[]
  curves?: AlphaSegments[]
}

export interface BirthTimeline {
  seed: number
  birthTick?: number
  loop?: { gap: number; finish: number; gapSpread?: number; activeSpread?: number }
  lifeSpread: number
}

export interface ParticleWindow {
  start: number
  end: number
  life: number
  duration: number
}

const hz = 60
// Multiplication is only an estimate. Compare in the same units as the
// update loop so 123 / 60 is still exactly the start, and 249 / 60
// retires a 4.15 s particle, without swallowing adjacent float values.
function after(seconds: number) {
  const tick = Math.round(seconds * hz)
  return tick / hz > seconds ? tick : tick + 1
}

function death(seconds: number) {
  const tick = Math.round(seconds * hz)
  return tick / hz >= seconds ? tick : tick + 1
}

function stillAlive(phase: number, born: number, age: number, life: number) {
  const retired = born + death(life)
  // At exact ticks compare integral tick indices. Between ticks retain
  // the continuous lifetime cutoff used for interpolation.
  return phase < retired / hz && (phase <= (retired - 1) / hz || age < life)
}
export const vector = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every(Number.isFinite)
export const curves = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every(validAlphaSegments)

export function property(p: Property, n: number) {
  return !!p && vector(p.base, n) && (p.spread === undefined || vector(p.spread, n))
    && (p.curves === undefined || curves(p.curves, n))
}

function validLoop(loop: BirthTimeline['loop'], p: ParticleWindow) {
  if (loop !== undefined && (!loop || !Number.isFinite(loop.gap) || loop.gap < 0 || loop.gap > 1e6
    || !Number.isFinite(loop.finish) || loop.finish < after(p.start) / hz || loop.finish > p.duration)) return false
  if (loop && (loop.gapSpread !== undefined || loop.activeSpread !== undefined)) {
    const shortest = after(loop.gap + (p.end - p.start))
    if (![loop.gapSpread, loop.activeSpread].every(v => v !== undefined && Number.isFinite(v) && v >= 0 && v <= 1e6)
      || loop.finish * hz / shortest >= 65536) return false
  }
  return true
}

function validWindow(p: ParticleWindow) {
  return [p.start, p.end, p.life, p.duration].every(Number.isFinite) && p.start >= 0 && p.life > 0
    && p.end <= 1e6 && p.duration <= 1e6 && after(p.start) / hz <= Math.min(p.end, p.duration)
}

export function validBirthTimeline(m: BirthTimeline, p: ParticleWindow) {
  if (!Number.isSafeInteger(m.seed) || m.seed < 0 || m.seed >= 2 ** 20
    || !Number.isFinite(m.lifeSpread) || m.lifeSpread < 0 || p.life + m.lifeSpread > 1e6
    || !validWindow(p)) return false
  if (m.birthTick !== undefined) {
    return Number.isSafeInteger(m.birthTick) && m.loop === undefined && m.birthTick >= after(p.start)
      && m.birthTick / hz <= Math.min(p.end, p.duration)
  }
  const loop = m.loop
  if (!validLoop(loop, p)) return false
  const finish = loop?.finish ?? Math.min(p.end, p.duration)
  return (!m.lifeSpread && finish <= p.end) || (finish - p.start) * hz / death(p.life) < 65536
}

// Client update order: retire dead particles, then refill an empty single
// layer strictly after start, through end inclusive. A loop resets on the
// first tick after end. Living particles survive an inactive window.
function openTick(tick: number, p: ParticleWindow, loop?: BirthTimeline['loop']) {
  const reset = after(p.end)
  if (tick < reset || !loop) return tick
  const period = after(loop.gap + (p.end - p.start))
  const first = after(loop.gap)
  if (first >= period) return Infinity
  return tick + Math.max(0, first - (tick - reset) % period)
}

function steadyIndex(at: number, first: number, stride: number) {
  const index = Math.max(0, Math.floor((at * hz - first) / stride))
  const tick = first + index * stride
  // Compare absolute instants so multiplication cannot choose the
  // preceding birth exactly at a tick boundary.
  if ((tick + stride) / hz <= at) return index + 1
  return tick / hz > at ? index - 1 : index
}

function latestTick(ticks: number[], at: number) {
  let high = ticks.length, index = 0
  while (index + 1 < high) {
    const mid = (high + index) >>> 1
    if (ticks[mid] / hz <= at) index = mid
    else high = mid
  }
  return index
}

export function createParticleBirthClock(p: ParticleWindow, m: BirthTimeline) {
  const first = m.birthTick ?? after(p.start)
  const finish = m.loop?.finish ?? Math.min(p.end, p.duration)
  const direct = !m.lifeSpread && finish <= p.end
  const ticks = [first]
  const loop = m.loop
  let reset = after(p.end), windowStart = first, windowIndex = 0
  function nextOpen(tick: number) {
    if (!loop || (!loop.gapSpread && !loop.activeSpread)) return openTick(tick, p, loop)
    // Only advance the window cursor when appending a new birth. Rewinds
    // use the prefix of ticks already observed, independent of draw order.
    while (tick / hz <= finish && tick >= reset) {
      const key = m.seed + windowIndex++ * 2
      const gap = loop.gap + (loop.gapSpread ?? 0) * hash(key + .1)
      const length = gap + (p.end - p.start) + (loop.activeSpread ?? 0) * hash(key + .2)
      windowStart = reset + after(gap)
      reset += after(length)
      tick = Math.max(tick, windowStart)
    }
    return Math.max(tick, windowStart)
  }
  const lifeAt = (index: number) => p.life + m.lifeSpread * hash(m.seed + index * 19)
  const result = { age: 0, life: 0, index: 0 }
  return (phase: number) => {
    if (!Number.isFinite(phase) || phase < first / hz) return null
    const at = Math.min(phase, finish)
    let index = 0
    let tick = first
    if (m.birthTick === undefined && direct) {
      const stride = death(p.life)
      index = steadyIndex(at, first, stride)
      tick = first + index * stride
    } else if (m.birthTick === undefined) {
      // Cache integer timestamps only, never frame deltas or camera state.
      // Validation bounds the number of births, independent of frame rate.
      while (ticks[ticks.length - 1] / hz <= at) {
        const last = ticks.length - 1
        const next = nextOpen(ticks[last] + death(lifeAt(last)))
        if (next / hz > at) break
        ticks.push(next)
      }
      index = latestTick(ticks, at)
      tick = ticks[index]
    }
    result.index = index
    result.age = phase - tick / hz
    result.life = lifeAt(index)
    return result.age >= 0 && stillAlive(phase, tick, result.age, result.life) ? result : null
  }
}

// Sum the 60 Hz samples in each Hermite span in constant time. A cubic's
// discrete mean on n consecutive integers equals its mean at the midpoint
// plus/minus sqrt((n²-1)/12) by symmetry. Split at jumps and held keys.
export function integratedParticleTime(curve: AlphaSegments, age: number, life: number) {
  const scale = life * hz
  const frame = age * hz
  const full = Math.floor(frame)
  let first = 1
  let sum = 0
  for (let i = 0; first <= full; i++) {
    const last = i < curve.keys.length ? Math.min(full, Math.ceil(curve.keys[i][0] * scale) - 1) : full
    const n = last - first + 1
    if (n <= 0) continue
    const mid = (first + last) / 2
    const spread = Math.sqrt((n * n - 1) / 12)
    sum += n * (curveValue(curve, (mid - spread) / scale) + curveValue(curve, (mid + spread) / scale)) / 2
    first = last + 1
  }
  if (frame > full) sum += (frame - full) * curveValue(curve, Math.min(1, (full + 1) / scale))
  return sum / hz
}

export type Birth = { age: number; life: number; index: number }

export function propertyValue(p: Property, axis: number, draw: number, birth: Birth, scroll = false, initial = 0) {
  const curve = p.curves?.[axis]
  const base = p.base[axis] + draw * (p.spread?.[axis] ?? 0)
  if (scroll) return base * (initial + (curve ? integratedParticleTime(curve, birth.age, birth.life) : birth.age))
  return base * (curve ? curveValue(curve, birth.age / birth.life) : 1)
}
