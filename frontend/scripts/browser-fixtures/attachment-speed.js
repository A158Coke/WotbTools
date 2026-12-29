import * as THREE from 'three'
import { hash } from '../../src/scene/playback/attachmentParticleBirths.ts'
import { comparePixels } from './particle-submission.js'
import { rateAt } from './particle-birth-audit.js'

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

function constantTimes(row, speed) {
  const [start, end] = row.birthWindow
  const keys = row.speedModifier.keys.map(([x, y]) => [units(x) * 50n, units(y)])
  const v = units(Math.abs(speed))
  const right = keys.findIndex(([x]) => x > v)
  const rate = units(row.countSegments.keys[0][1])
  let numerator = rate, denominator = 60n * unit
  if (right > 0) {
    const [x, y] = keys[right - 1], [next, gain] = keys[right]
    numerator *= (next - x) * y + (v - x) * (gain - y)
    denominator *= (next - x) * unit
  }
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

export function referenceSpeedBirths(row, kmh) {
  if (!row.countVariation && row.countSegments.keys.length === 1) return constantTimes(row, kmh)
  const [start, end] = row.birthWindow
  const gain = rateAt(row.speedModifier, Math.abs(kmh) / 50)
  const times = []
  let balance = 0
  for (let tick = 1; tick / 60 <= end; tick++) {
    const t = tick / 60
    if (t <= start) continue
    const rate = rateAt(row.countSegments, t) + rateAt(row.countVariationSegments, t) * hash(tick - 1)
    balance += gain * rate
    const count = Math.trunc(balance / 60)
    balance -= 60 * count
    for (let i = 0; i < count; i++) times.push(t)
  }
  return times
}

function inspectLayer(mesh, times, duration, view, label) {
  const state = mesh.geometry.getAttribute('aState')
  const samples = [0, times[0], times.at(-1), duration, duration + 1 / 120]
  const selected = samples.filter(Number.isFinite)
  for (const t of [...selected, ...selected.toReversed()]) {
    view.host.show(t)
    const expected = t > duration ? [] : times.filter(at => at <= t).slice(-state.count)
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
