import { readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { soakCanvasCheck, soakForegroundCheck } from './capture-policy.mjs'

// 采样器仅输出数值、UTC、进程角色和状态码。字段不含需转义的逗号。
function processSnapshots(csv, rootPid) {
  const [header, ...lines] = csv.trim().split(/\r?\n/)
  const fields = header.split(',')
  for (const key of ['sample', 'utc', 'rootPid', 'pid', 'privateCommittedBytes', 'privateWorkingSetBytes', 'observerCpuMs']) {
    if (!fields.includes(key)) throw new Error('Missing process counter column: ' + key)
  }
  const groups = new Map()
  for (const line of lines) {
    const cells = line.split(',')
    if (cells.length !== fields.length) throw new Error('Truncated process sample row')
    const row = Object.fromEntries(fields.map((field, index) => [field, cells[index]]))
    const ms = Date.parse(row.utc)
    if (!Number.isFinite(ms) || +row.rootPid !== rootPid || !/^\d+$/.test(row.sample) ||
        !/^\d+$/.test(row.pid) || !/^\d+$/.test(row.privateCommittedBytes) ||
        !row.observerCpuMs || !Number.isFinite(+row.observerCpuMs) || +row.observerCpuMs < 0) {
      throw new Error('Invalid process timestamp, PID or counter')
    }
    let group = groups.get(row.sample)
    if (!group) {
      group = { ms, ids: new Set(), bytes: 0, missingPrivateWorkingSets: 0, observerCpuMs: +row.observerCpuMs }
      groups.set(row.sample, group)
    }
    if (group.ms !== ms || group.ids.has(+row.pid)) throw new Error('Duplicate or inconsistent process snapshot')
    group.ids.add(+row.pid)
    group.bytes += Number(row.privateCommittedBytes)
    if (row.privateWorkingSetBytes === '') group.missingPrivateWorkingSets++
  }
  const samples = [...groups.values()]
  if (!samples.length || samples.some((s, i) => !s.ids.has(rootPid) || (i && s.ms <= samples[i-1].ms))) {
    throw new Error('Missing root process or non-monotonic snapshot time')
  }
  return samples
}

function windowMetrics(samples, startMs, endMs) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null
  const timed = samples.filter(s => s.ms >= startMs && s.ms <= endMs)
  if (!timed.length) return null
  const bytes = timed.map(s => s.bytes).sort((a, b) => a - b)
  const mid = Math.floor(bytes.length / 2)
  const gaps = [timed[0].ms - startMs, endMs - timed.at(-1).ms,
    ...timed.slice(1).map((s, i) => s.ms - timed[i].ms)]
  return {
    startUtc: new Date(startMs).toISOString(), endUtc: new Date(endMs).toISOString(), samples: timed.length,
    maxGapMs: Math.max(...gaps), firstSampleDelayMs: gaps[0], finalSampleGapMs: gaps[1],
    medianPrivateCommittedBytes: bytes.length % 2 ? bytes[mid] : (bytes[mid-1] + bytes[mid]) / 2,
    peakPrivateCommittedBytes: bytes.at(-1), missingPrivateWorkingSetRows: timed.reduce((n, s) => n + s.missingPrivateWorkingSets, 0),
    observerCpuMsBetweenSamples: timed.length > 1 ? Number((timed.at(-1).observerCpuMs - timed[0].observerCpuMs).toFixed(1)) : null,
  }
}

export function summarizeProcessMemory(run, csv, maxGapMs) {
  if (!Number.isSafeInteger(run.rootProcessId) || !(Number.isFinite(maxGapMs) && maxGapMs > 0)) {
    throw new Error('Supply the measured root PID and a positive preregistered maximum sample gap (ms)')
  }
  const samples = processSnapshots(csv, run.rootProcessId)
  const score = windowMetrics(samples, Date.parse(run.scoreStartedAt), Date.parse(run.scoreEndedAt))
  const soak = run.soak
  const soakStartMs = Date.parse(soak?.soakStartedAt)
  const soakEndMs = Date.parse(soak?.soakEndedAt)
  const soakCoverage = windowMetrics(samples, soakStartMs, soakEndMs)
  let finalFiveMinutes = null
  let steadyStateUnavailable = 'No completed 30-minute soak'
  if (run.stopReason === 'completed' && !run.memorySamplerError && soak?.stopReason === 'completed' && soak.seconds >= 1800 &&
      soak.elapsedMs >= 1800000 && soakEndMs - soakStartMs >= 1800000) {
    finalFiveMinutes = windowMetrics(samples, soakEndMs - 300000, soakEndMs)
    steadyStateUnavailable = finalFiveMinutes && finalFiveMinutes.maxGapMs <= maxGapMs && soakCoverage.firstSampleDelayMs <= maxGapMs
      ? null : 'Missing soak boundary or incomplete final-five-minute process coverage'
    if (!steadyStateUnavailable && soak.canvasCheck !== soakCanvasCheck) {
      steadyStateUnavailable = 'No verified temporal replay canvas samples within the soak loops'
    }
    if (!steadyStateUnavailable && soak.presentation !== 'offscreen' &&
        (soak.foregroundCheck?.version !== soakForegroundCheck || soak.foregroundCheck.passed !== true)) {
      steadyStateUnavailable = 'No verified continuous foreground coverage'
    }
  }
  return { rootProcessId: run.rootProcessId, score, soakCoverage, finalFiveMinutes, maxAllowedGapMs: maxGapMs,
    steadyStatePrivateCommittedBytes: steadyStateUnavailable ? null : finalFiveMinutes.medianPrivateCommittedBytes, steadyStateUnavailable }
}

if (import.meta.main) {
  const [path, gap] = process.argv.slice(2)
  if (!path || !gap) throw new Error('Usage: node windows-memory.mjs RUN.json MAX_ALLOWED_GAP_MS')
  const run = JSON.parse(readFileSync(path, 'utf8'))
  if (!run.memorySamples || basename(run.memorySamples) !== run.memorySamples) throw new Error('Missing adjacent per-process CSV')
  console.log(JSON.stringify(summarizeProcessMemory(run, readFileSync(join(dirname(path), run.memorySamples), 'utf8'), Number(gap)), null, 2))
}
