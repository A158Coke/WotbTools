import * as THREE from 'three'
import { hash } from '../../src/scene/playback/attachmentParticleBirths.ts'
import { comparePixels } from './particle-submission.js'

// Every nonnegative binary64 input is an integer multiple of 2^-1074.
// Read the stored significand directly, independently of the runtime's
// remainder accumulator. These values have already passed package checks.
const unit = 1n << 1074n
function units(value) {
  const bits = new BigUint64Array(new Float64Array([value]).buffer)[0] & ((1n << 63n) - 1n)
  const exponent = bits >> 52n
  if (!exponent) return bits
  const leading = 1n << 52n
  return (leading + (bits & (leading - 1n))) << (exponent - 1n)
}

function gcd(a, b) {
  while (b) [a, b] = [b, a % b]
  return a
}

function lcm(a, b) {
  return a / gcd(a, b) * b
}

function speedGain(row, speed) {
  const keys = row.speedModifier.keys.map(([x, y]) => [units(x) * 50n, units(y)])
  const v = units(Math.abs(speed))
  const right = keys.findIndex(([x]) => x > v)
  if (right < 0) return [1n, 1n]
  const [x, y] = keys[right - 1], [next, gain] = keys[right]
  const numerator = (next - x) * y + (v - x) * (gain - y)
  const denominator = (next - x) * unit
  const common = gcd(numerator, denominator)
  return [numerator / common, denominator / common]
}

function constantTimes(row, speed) {
  const [start, end] = row.birthWindow
  const [gain, divisor] = speedGain(row, speed)
  const numerator = units(row.countSegments.keys[0][1]) * gain
  const denominator = 60n * unit * divisor
  if (numerator === 0n) return []
  // Solve the first eligible tick of birth n directly. Keep the original
  // component grid and compare seconds so a neighboring endpoint stays out.
  let skipped = Math.floor(start * 60)
  if (skipped / 60 > start) skipped--
  if ((skipped + 1) / 60 <= start) skipped++
  const times = []
  const maxBirths = BigInt(Math.ceil(end * 60))
  for (let n = 1n; n <= maxBirths; n++) {
    const tick = (n * denominator + numerator - 1n) / numerator
    const time = (skipped + Number(tick)) / 60
    if (time > end) break
    times.push(time)
  }
  return times
}

// Decode once, then sample the original Bernstein controls directly on the
// rational tick grid. All of a curve's segments share one denominator, so
// neither the cursor nor the size of the balance depends on the tick count.
function rateTable({ keys, hold }) {
  const raw = keys.map(key => key.map(x => x < 0 ? -units(x) : units(x)))
  const common = raw.flat().reduce((a, b) => gcd(a, b < 0n ? -b : b), unit)
  const scale = unit / common
  const points = raw.map(key => key.map(x => x / common))
  const parts = points.map(([x, y, out, incoming], i) => {
    const start = x * 60n
    if (hold[i] || !points[i + 1]) return { start, divisor: scale, at: () => y }
    const [end, z] = points[i + 1]
    const span = end - x, width = span * 60n
    const [a, from, m, n] = keys[i]
    const [b, to] = keys[i + 1]
    // Linear segments carry the same rounded secant twice on the left key.
    if (m === n && m === (to - from) / (b - a)) {
      return { start, divisor: width * scale, at: u => (width - u) * y + u * z }
    }
    // Keep the factor of three from the two inner Bernstein weights in
    // the controls, avoiding any rounding of the exported tangent / 3.
    const p0 = y * scale, p3 = z * scale
    const p1 = 3n * p0 + span * out, p2 = 3n * p3 - span * incoming
    return {
      start, divisor: width ** 3n * scale ** 2n,
      at(u) {
        const v = width - u
        return v * v * (v * p0 + u * p1) + u * u * (v * p2 + u * p3)
      },
    }
  })
  const divisor = parts.reduce((d, part) => lcm(d, part.divisor), 1n)
  const factors = parts.map(part => divisor / part.divisor)
  let index = 0
  return {
    divisor,
    sample(tick) {
      const t = BigInt(tick) * scale
      while (index + 1 < parts.length && parts[index + 1].start <= t) index++
      return parts[index].at(t - parts[index].start) * factors[index]
    },
  }
}

export function referenceSpeedBirths(row, kmh) {
  if (!row.countVariation && row.countSegments.keys.length === 1) return constantTimes(row, kmh)
  const [start, end] = row.birthWindow
  const [gain, divisor] = speedGain(row, kmh)
  if (!gain) return []
  const base = rateTable(row.countSegments)
  const spread = row.countVariation ? rateTable(row.countVariationSegments) : undefined
  const draws = 2 ** 32
  const randomDivisor = spread ? spread.divisor * BigInt(draws) : 1n
  const scale = lcm(base.divisor, randomDivisor)
  const fixed = gain * (scale / base.divisor), random = gain * (scale / randomDivisor)
  const cost = 60n * divisor * scale
  const times = []
  let balance = 0n
  for (let tick = 1; tick / 60 <= end; tick++) {
    const t = tick / 60
    if (t <= start) continue
    balance += fixed * base.sample(tick)
    if (spread) balance += random * spread.sample(tick) * BigInt(hash(tick - 1) * draws)
    const count = balance / cost
    balance %= cost
    for (let i = 0n; i < count; i++) times.push(t)
  }
  return times
}

function inspectLayer(mesh, times, duration, view, label) {
  const state = mesh.geometry.getAttribute('aState')
  const selected = [[0, 0], [duration, 0], [duration + 1 / 120, duration]]
  if (times.length) {
    // Supply the cycle origin explicitly. Do not infer it from the viewer's
    // rounded phase or reuse the runtime's search over birth ordinals.
    for (const origin of [0, duration, 2 * duration]) {
      for (const at of [times[0], times.at(-1)]) selected.push([origin + at, origin])
    }
  }
  selected.sort(([a], [b]) => a - b)
  for (const [t, origin] of [...selected, ...selected.toReversed()]) {
    view.host.show(t)
    const expected = times.filter(at => origin + at <= t).slice(-state.count)
    if (mesh.geometry.instanceCount !== expected.length ||
        expected.some((at, i) => state.getX(i) !== Math.fround(at))) {
      throw new Error('车速发射窗口不符 ' + JSON.stringify({ label, t }))
    }
  }
  return selected.length * 2
}

function meshesIn(scene) {
  const meshes = []
  scene.traverse(n => { if (n.material?.userData.speedRate) meshes.push(n) })
  return meshes
}

export async function verifySpeedPreview(sample, model, view, renderer, camera, label) {
  const rows = model.userData.wotbSpeedRates?.layers
  if (!rows || sample.assembly) return
  if (meshesIn(view.scene).length) throw new Error('未提供车速却生成了动态层 ' + label)
  const results = []
  for (const kmh of [0, 25, 50]) {
    const selection = await view.select(kmh)
    if (selection.attachment === 'error') throw new Error('带车速的挂件加载失败 ' + label)
    view.host.show(0)
    const meshes = meshesIn(view.scene)
    let index = 0, checks = 0, births = 0, slots = 0
    const pixels = []
    for (const row of rows) {
      const times = referenceSpeedBirths(row, kmh)
      births += times.length
      const layers = []
      for (const flag of [1, 2, 4, 8]) {
        if (!(row.orientation & flag)) continue
        const mesh = meshes[index++]
        if (!mesh) throw new Error('未构建声明的车速层 ' + label)
        layers.push(mesh)
        slots += mesh.geometry.getAttribute('aState').count
        checks += inspectLayer(mesh, times, row.duration, view, label)
      }
      if (times.length) {
        const focus = () => layers[0].getWorldPosition(new THREE.Vector3())
        const stamps = new Map([times[0], times.at(-1)].map(t => [Math.min(row.duration, t + row.life / 3), focus]))
        const result = comparePixels(renderer, view, camera, label, layers, stamps)
        if (result.changed !== result.samples) {
          // A stepped opacity can be zero at the default sample. Retain
          // those readings and also probe each authored positive interval.
          const intervals = new Map()
          const keys = row.alphaSegments?.keys ?? []
          const life = row.life + row.lifeVariation * hash(0)
          for (let k = 0; k < keys.length; k++) {
            if (keys[k][1] <= 0) continue
            const t = times[0] + life * (keys[k][0] + (keys[k + 1]?.[0] ?? 1)) / 2
            if (t <= row.duration) intervals.set(t, focus)
          }
          if (intervals.size) result.visibleIntervals = comparePixels(renderer, view, camera, label, layers, intervals)
        }
        pixels.push(result)
      }
    }
    if (index !== meshes.length) throw new Error('多余的车速层 ' + label)
    results.push({ kmh, checks, births, slots, pixels })
  }
  await view.select()
  view.host.show(0)
  if (meshesIn(view.scene).length) throw new Error('车速预览残留 ' + label)
  return { label, results }
}
