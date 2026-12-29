import type { InstancedBufferGeometry } from 'three'
import { validAlphaSegments, type AlphaSegments } from './attachmentAlphaCurve.js'
import { hash } from './attachmentParticleBirths.js'
import { boundedRate, pair, particlesEntry } from './ambientParticleSchema.js'
import type { AmbientParticles } from './ambientParticles.js'
import { completedTicks, particleHz } from './particleTicks.js'

// Already-observed channel writes, in effect seconds and signed km/h.
// The manual viewer supplies a single value at t=0 for one whole preview.
// Do not reconstruct the original client's polling cadence from a seek.
export type SpeedHistory = readonly (readonly [number, number])[]

type Input = AmbientParticles & {
  countSegments: AlphaSegments
  countVariationSegments: AlphaSegments
  speedModifier: AlphaSegments
  birthWindow: [number, number]
}

function validModifier(value: unknown): value is AlphaSegments {
  if (!validAlphaSegments(value) || value.keys.length < 2 || value.keys.length > 8) return false
  const last = value.keys.at(-1)!
  if (value.keys[0][0] !== 0 || value.keys[0][1] !== 0 || last[0] > 1 || last[1] !== 1) return false
  return value.keys.every(([at, y, a, b], i, keys) => {
    const next = keys[i + 1]
    if (value.hold[i]) return false
    if (!next) return true
    const slope = (next[1] - y) / (next[0] - at)
    return next[0] > at && next[1] >= y && a === slope && b === slope && Number.isFinite(slope)
  })
}

function validRates(row: Input) {
  if (!pair(row.birthWindow) || !validModifier(row.speedModifier)) return false
  const [start, end] = row.birthWindow
  return start >= 0 && end - start >= 1 / particleHz && end <= row.duration && row.duration <= 1024
    && row.count + row.countVariation <= particleHz && row.life + row.lifeVariation <= 6
    && [row.countSegments, row.countVariationSegments].every((line, i) =>
      boundedRate(line, i ? row.countVariation : row.count) && line.keys[0][0] === 0
      && line.keys.at(-1)![0] <= end && (!start || line.keys.length === 1))
}

function normalized(row: Input): AmbientParticles | undefined {
  if (!row || !validRates(row) || row.shape !== 'rect' || row.blend !== 'additive'
      || row.offset !== 0 || row.clearOnRestart !== true || row.speed !== 0 || row.speedVariation !== 0
      || !Number.isSafeInteger(row.orientation) || !Number.isSafeInteger(row.texture) || row.texture < 0) return
  // This envelope owns the clock exclusively. Reject other particle hosts.
  const excluded = ['mapSingleCycle', 'repeatCount', 'effectCues', 'layerLoop', 'spawnWindow', 'prewarm',
    'parentPath', 'parentBurst', 'nestedSource', 'singleParticle', 'socketStepPoses', 'socketBirthPoses',
    'startEvent', 'stopAt', 'destructibleId', 'simpleForce', 'constantForces', 'frequencyWinds', 'particleGravity',
    'wind', 'winds', 'forceCycle', 'stretchVelocity', 'ignoreWorldScale', 'environmentFog', 'velocityOverLife']
  if (excluded.some(key => Object.hasOwn(row, key))) return
  const entry = { ...row, countSegments: undefined, countVariationSegments: undefined,
    clearOnRestart: undefined, mapSingleCycle: true as const }
  return particlesEntry(entry) ? entry : undefined
}

function validHistory(values: SpeedHistory | undefined): values is SpeedHistory {
  return Array.isArray(values) && values.length > 0 && values.length <= 65536
    && values.every((pair, i) => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite)
      && (i === 0 ? pair[0] === 0 : pair[0] > values[i - 1][0]))
}

function upperBound(values: number[], origin: number, t: number) {
  let left = 0, right = values.length
  while (left < right) {
    const mid = (left + right) >>> 1
    if (origin + values[mid] <= t) left = mid + 1
    else right = mid
  }
  return left
}

// Express the original binary numbers as integers with a shared denominator.
// Multiplication by two is exact. Scale each value separately so a subnormal
// speed cannot overflow the larger inputs while aligning them.
function integerUnits(values: number[]) {
  let shift = 0
  const parts = values.map(value => {
    let bits = 0
    while (!Number.isInteger(value)) {
      value *= 2
      bits++
    }
    shift = Math.max(shift, bits)
    return { value: BigInt(value), bits }
  })
  return [1n << BigInt(shift), ...parts.map(p => p.value << BigInt(shift - p.bits))]
}

function gcd(a: bigint, b: bigint) {
  while (b) [a, b] = [b, a % b]
  return a
}

const hz = BigInt(particleHz)
const randomScale = 1n << 32n

function speedGain(points: number[], speed: number) {
  const [unit, v, ...stops] = integerUnits([speed, ...points])
  let i = 0
  while (i + 4 < stops.length && v > stops[i + 2] * 50n) i += 2
  const x = stops[i] * 50n, end = stops[i + 2] * 50n
  const at = v < end ? v : end
  return {
    value: (end - at) * stops[i + 1] + (at - x) * stops[i + 3],
    divisor: (end - x) * unit,
  }
}

// Compile one polynomial per authored span. Each value is an integer in
// units of 1/divisor. A tick at the next key already belongs to that key.
function rateSegment(line: AlphaSegments, index: number) {
  const [start, from, outgoing, incoming] = line.keys[index]
  const next = line.keys[index + 1]
  const [unit, x, y, out, into, end, to] = integerUnits([start, from, outgoing, incoming, next?.[0] ?? 0, next?.[1] ?? 0])
  const until = next ? Number((end * hz + unit - 1n) / unit) : Infinity
  if (!next || line.hold[index]) return { until, divisor: unit, fixed: y, at: (_tick: number) => y }

  const width = (end - x) * hz
  const delta = to - y
  const secant = (next[1] - from) / (next[0] - start)
  // The exporter encodes linear keys using the same secant twice. Use
  // the endpoints themselves, rather than the rounded exported slope.
  if (outgoing === secant && incoming === secant) {
    const intercept = width * y - x * hz * delta
    return { until, divisor: width * unit, at: (tick: number) => intercept + BigInt(tick) * unit * delta }
  }

  // Hermite coefficients for z = (time - start) / span, evaluated with
  // the same denominator for every tick of this span.
  const span = end - x
  const a = span * (out + into) - 2n * unit * delta
  const b = (3n * unit * delta - span * (2n * out + into)) * width
  const c = span * out * width * width
  const d = y * unit * width ** 3n
  return {
    until, divisor: unit * unit * width ** 3n,
    at(tick: number) {
      const offset = BigInt(tick) * unit - x * hz
      return ((a * offset + b) * offset + c) * offset + d
    },
  }
}

function rateCursor(line: AlphaSegments) {
  let index = 0, segment = rateSegment(line, index)
  return (tick: number) => {
    while (tick >= segment.until) segment = rateSegment(line, ++index)
    return segment
  }
}

// Most long effects spend nearly the whole cycle on their final key.
// Precompute its contribution instead of rescaling it on every seek step.
function weighted(segment: ReturnType<typeof rateSegment>, scale: bigint) {
  if (!scale || segment.fixed !== undefined) {
    const value = (segment.fixed ?? 0n) * scale
    return () => value
  }
  return (tick: number) => segment.at(tick) * scale
}

// The rate cap permits at most one birth per tick. Only rebase the
// fractional carry on a speed or segment change, never round it away.
function birthClock(row: Input) {
  const points = row.speedModifier.keys.flatMap(([speed, gain]) => [speed, gain])
  const base = rateCursor(row.countSegments)
  const variation = row.countVariation ? rateCursor(row.countVariationSegments) : undefined
  let previous = -1
  let credit = 0n, limit = 1n
  let fixed: (tick: number) => bigint
  let jitter: ((tick: number) => bigint) | undefined
  let rate: ReturnType<typeof rateSegment> | undefined
  let spread: ReturnType<typeof rateSegment> | undefined
  return (speed: number, tick: number) => {
    const kmh = Math.min(speed, 50)
    const next = base(tick), change = variation?.(tick)
    if (kmh !== previous || next !== rate || change !== spread) {
      rate = next
      spread = change
      previous = kmh
      const gain = speedGain(points, kmh)
      const amplitude = spread ? spread.divisor * randomScale : 1n
      const divisor = gain.divisor * hz * rate.divisor * amplitude
      const common = gcd(limit, divisor)
      const scale = gain.value * (limit / common)
      fixed = weighted(rate, scale * amplitude)
      jitter = spread && scale ? weighted(spread, scale * rate.divisor) : undefined
      credit *= divisor / common
      limit *= divisor / common
    }
    credit += fixed(tick)
    if (jitter) {
      // hash is an unsigned 32-bit draw divided by 2^32. Keep its ordinal
      // even on a zero-variation segment or while the vehicle is stopped.
      const draw = BigInt(hash(tick - 1) * 2 ** 32)
      credit += jitter(tick) * draw
    }
    if (credit < limit && credit > -limit) return false
    const born = credit >= limit
    credit %= limit
    return born
  }
}

function speedWindow(row: Input, history: SpeedHistory) {
  const [start, end] = row.birthWindow
  const last = completedTicks(end)
  const life = row.life + row.lifeVariation
  // At most one birth per step. Include the exact death boundary and
  // guard against single precision rounding of the shader's local time.
  const initial = new Float32Array(Math.ceil(life * particleHz) + 2)
  const births: number[] = []
  let epoch = -1, tick = 0, cursor = 0, first = -1, size = -1

  let emit: ReturnType<typeof birthClock>

  function advance(origin: number, until: number) {
    if (origin !== epoch) {
      epoch = origin
      births.length = 0
      cursor = 0
      emit = birthClock(row)
      tick = completedTicks(start)
      first = -1
    }
    // WGC 0x70e37c..0x70e687: start is exclusive, end inclusive.
    // A non-grid window still samples on the component's original grid.
    while (tick < last && origin + (tick + 1) / particleHz <= until) {
      const t = ++tick / particleHz
      while (cursor + 1 < history.length && history[cursor + 1][0] <= origin + t) cursor++
      const kmh = Math.abs(history[cursor][1])
      if (emit(kmh, tick)) births.push(t)
    }
  }
  return {
    initial,
    bind(geometry: InstancedBufferGeometry, refill: (first: number) => void) {
      geometry.instanceCount = 0
      return (seconds: number) => {
        if (!Number.isFinite(seconds) || seconds < 0) {
          size = -1
          geometry.instanceCount = 0
          return -1
        }
        // Only crossing the effect deadline clears the previous generation.
        let cycle = Math.floor(seconds / row.duration)
        if (cycle > 0 && cycle * row.duration >= seconds) cycle--
        const origin = cycle * row.duration
        const phase = seconds - origin
        advance(origin, seconds)
        const stop = upperBound(births, origin, seconds)
        const from = Math.max(0, stop - initial.length)
        if (first !== from || size !== stop - from) {
          first = from
          size = stop - from
          for (let i = 0; i < size; i++) initial[i] = births[first + i]
          geometry.instanceCount = size
          if (size) refill(first)
        }
        return phase
      }
    },
  }
}

export function speedWindows(data: unknown, input?: SpeedHistory) {
  const windows = new Map<AmbientParticles, ReturnType<typeof speedWindow>>()
  if (!data || typeof data !== 'object' || !('schema' in data) || data.schema !== 1
    || !('layers' in data) || !Array.isArray(data.layers) || !data.layers.length
    || data.layers.length > 16 || !validHistory(input)) return windows
  const history: SpeedHistory = input.map(([t, kmh]) => [t, kmh])
  for (const row of data.layers) {
    const entry = normalized(row)
    if (entry) windows.set(entry, speedWindow(row, history))
  }
  return windows
}
