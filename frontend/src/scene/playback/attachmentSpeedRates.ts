import type { InstancedBufferGeometry } from 'three'
import { curveValue, validAlphaSegments, type AlphaSegments } from './attachmentAlphaCurve.js'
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

// A constant base rate still varies at speed writes. Keep the credit in
// integer units of a birth. Rebase only on a change, never round a partial
// segment before adding the next one. The rate cap allows one birth per tick.
function constantBirth(keys: AlphaSegments['keys'], rate: number) {
  const points = keys.flatMap(([speed, gain]) => [speed, gain])
  let previous = -1
  let credit = 0n, step = 0n, limit = 1n
  return (speed: number) => {
    const kmh = Math.min(speed, 50)
    if (previous !== kmh) {
      // Compare in exact km/h, including the normalization of the authored
      // stops. Rounding a breakpoint first can move a birth by one step.
      const [unit, v, base, ...stops] = integerUnits([kmh, rate, ...points])
      let i = 0
      while (i + 4 < stops.length && v > stops[i + 2] * 50n) i += 2
      const x = stops[i] * 50n, end = stops[i + 2] * 50n
      const at = v < end ? v : end
      const numerator = base * ((end - at) * stops[i + 1] + (at - x) * stops[i + 3])
      const denominator = (end - x) * unit * unit * BigInt(particleHz)
      const common = gcd(limit, denominator)
      step = numerator * (limit / common)
      credit *= denominator / common
      limit *= denominator / common
      previous = kmh
    }
    credit += step
    if (credit < limit) return false
    credit -= limit
    return true
  }
}

function scaledRate(keys: AlphaSegments['keys'], kmh: number, rate: number) {
  const next = keys.findIndex(key => key[0] * 50 > kmh)
  if (next < 0) return rate
  const [x, y] = keys[next - 1]
  const [end, value] = keys[next]
  return rate * y + rate * (value - y) * (kmh - x * 50) / ((end - x) * 50)
}

function speedWindow(row: Input, history: SpeedHistory) {
  const [start, end] = row.birthWindow
  const last = completedTicks(end)
  const life = row.life + row.lifeVariation
  // At most one birth per step. Include the exact death boundary and
  // guard against single precision rounding of the shader's local time.
  const initial = new Float32Array(Math.ceil(life * particleHz) + 2)
  const births: number[] = []
  let epoch = -1, tick = 0, remainder = 0, cursor = 0, first = -1, size = -1

  const constant = row.countSegments.keys.length === 1 && !row.countVariation
  let emit: ReturnType<typeof constantBirth> | undefined

  function advance(origin: number, until: number) {
    if (origin !== epoch) {
      epoch = origin
      births.length = 0
      remainder = cursor = 0
      emit = constant ? constantBirth(row.speedModifier.keys, row.countSegments.keys[0][1]) : undefined
      tick = completedTicks(start)
      first = -1
    }
    // WGC 0x70e37c..0x70e687: start is exclusive, end inclusive.
    // A non-grid window still samples on the component's original grid.
    while (tick < last && origin + (tick + 1) / particleHz <= until) {
      const t = ++tick / particleHz
      while (cursor + 1 < history.length && history[cursor + 1][0] <= origin + t) cursor++
      const kmh = Math.abs(history[cursor][1])
      if (emit) {
        if (emit(kmh)) births.push(t)
      } else {
        const rate = curveValue(row.countSegments, t) + hash(tick - 1) * curveValue(row.countVariationSegments, t)
        remainder += scaledRate(row.speedModifier.keys, kmh, rate)
        const count = Math.trunc(remainder / particleHz)
        remainder -= count * particleHz
        if (count > 0) births.push(t)
      }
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
