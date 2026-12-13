import { summarize } from '../../../../frontend/src/scene/playback/perf.ts'

export const algorithm = {
  version: 1, quantile: 'nearest-rank', windowSec: [5, 15], minCoverage: 0.8, minOsSamples: 3,
  longFrameMs: [50, 100], interval: 'successful render submissions only',
}
const [start, end] = algorithm.windowSec
const inside = value => Number.isFinite(value) && value >= start && value < end

// A stalled or absent counter must not gain coverage just because the first and last samples exist.
export function windowStats(points, step, minimum, invalid = null) {
  const expected = Math.max(1, Math.ceil((end - start) / step))
  const valid = points.filter(p => inside(p.elapsed) && Number.isFinite(p.value) && p.value >= 0)
  const buckets = new Set(valid.map(p => Math.floor((p.elapsed - start) / step)))
  const coverage = buckets.size / expected
  const reason = invalid ?? (valid.length < minimum ? 'few-samples' :
    coverage < algorithm.minCoverage ? 'insufficient-coverage' : null)
  const stats = reason ? {} : summarize(valid.map(p => p.value))
  return { count: valid.length, buckets: buckets.size, expected, coverage, reason,
    p50: stats.p50 ?? null, p95: stats.p95 ?? null, p99: stats.p99 ?? null }
}

export function frameStats(frames, invalid) {
  const points = frames.map(([, , elapsed, value]) => ({ elapsed, value }))
  const stable = windowStats(points, 1, 3, invalid)
  const intervals = points.filter(p => inside(p.elapsed) && Number.isFinite(p.value) && p.value >= 0).map(p => p.value)
  const sum = intervals.reduce((total, value) => total + value, 0)
  const longFrames = algorithm.longFrameMs.map(thresholdMs => {
    const count = intervals.filter(ms => ms >= thresholdMs).length
    return { thresholdMs, count, denominator: intervals.length, ratio: intervals.length ? count / intervals.length : null }
  })
  return { unit: 'ms', stable, total: frames.length, longFrames,
    fps: !stable.reason && sum > 0 ? 1000 * intervals.length / sum : null }
}

// Use the last actual submitted frame at the sample time. No interpolation through a freeze.
export function alignClock(frames, at, speed) {
  let lo = 0, hi = frames.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (frames[mid][1] <= at) lo = mid + 1
    else hi = mid
  }
  const frame = frames[lo - 1]
  return frame && at - frame[1] <= 1000 / speed ? frame[2] : null
}

function gpuAt(sample) {
  const processes = sample.processes.filter(p => p.role === 'gpu-process')
  if (processes.length !== 1 || !processes[0].gpu?.length) return null
  return processes[0].gpu
}

export function systemValues(sample) {
  const gpu = gpuAt(sample)
  const total = field => gpu && gpu.every(item => Number.isFinite(item[field]))
    ? gpu.reduce((n, item) => n + item[field], 0) : null
  function treeTotal(field) {
    if (!sample.complete || !sample.processes.length) return null
    let sum = 0
    for (const process of sample.processes) {
      if (!process.creationTime || !Number.isSafeInteger(process[field]) || process[field] < 0) return null
      sum += process[field]
    }
    return sum
  }
  return {
    privateCommitBytes: treeTotal('privateCommitBytes'),
    workingSetBytes: treeTotal('workingSetBytes'),
    gpuDedicatedBytes: total('dedicatedBytes'), gpuSharedBytes: total('sharedBytes'),
  }
}

export const sources = {
  privateCommitBytes: 'Windows tree PrivateMemorySize64',
  workingSetBytes: 'Windows tree WorkingSet64',
  gpuDedicatedBytes: 'GPU Process Memory / GPU process / DedicatedUsage',
  gpuSharedBytes: 'GPU Process Memory / GPU process / SharedUsage',
  jsHeapUsedBytes: 'renderer performance.memory.usedJSHeapSize',
  textures: 'renderer.info.memory.textures', geometries: 'renderer.info.memory.geometries',
}

export function resources({ samples, progress, frames, startMs, endMs, task, invalid }) {
  const rows = samples.map(({ at, data }) => ({ at, elapsed: alignClock(frames, at, task.speed), ...systemValues(data) }))
  const metrics = {}
  for (const [key, source] of Object.entries(sources)) {
    const os = !source.startsWith('renderer')
    const period = os ? task.sampleMs : 1000
    const series = (os ? rows : progress).filter(row => row.at >= startMs && row.at <= endMs)
      .map(row => ({ at: row.at, elapsed: row.elapsed, value: row[key] }))
    const valid = series.filter(row => Number.isFinite(row.value))
    const peak = valid.reduce((best, point) => !best || point.value > best.value ? point : best, null)
    const last = valid.at(-1)
    const ageMs = last ? endMs - last.at : null
    metrics[key] = {
      unit: key.endsWith('Bytes') ? 'bytes' : 'count', source, missing: series.length - valid.length,
      stable: windowStats(series, period * task.speed / 1000, os ? algorithm.minOsSamples : 3, invalid),
      peak: peak ? { value: peak.value, atMs: peak.at - startMs } : null,
      end: { value: ageMs !== null && ageMs <= period * 2 ? last.value : null, ageMs },
    }
  }
  return metrics
}
