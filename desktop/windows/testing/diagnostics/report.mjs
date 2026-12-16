import { existsSync, readFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs, isDeepStrictEqual } from 'node:util'
import { analyze } from './analyze.mjs'
import { renderReport } from './html.mjs'
import { sources } from './statistics.mjs'
import { atomicJson, atomicText } from '../isolation.mjs'

export function csv(value) {
  let text = value == null ? '' : String(value)
  if (typeof value === 'string' && /^\s*[=+\-@\t\r]/.test(text)) text = "'" + text
  return '"' + text.replaceAll('"', '""') + '"'
}

function table(rows, fallback) {
  const header = Object.keys(rows[0] ?? fallback)
  return [header, ...rows.map(row => header.map(key => row[key]))].map(row => row.map(csv).join(',')).join('\r\n') + '\r\n'
}

function sceneRow(run, s) {
  const { settings: c } = run
  const row = {
    runId: run.runId, scenario: run.scenario, mode: c.mode, policy: c.activityPolicy, quality: c.quality,
    selectionId: s.selectionId, attempt: s.attempt, sourceId: s.sourceId, sessionEpoch: s.sessionEpoch,
    expectedSha256: s.expectedReplaySha256, observedSha256: s.observedReplaySha256, outcome: s.outcome, invalid: s.invalid,
    selectedToCommitMs: s.committedMs, firstSubmittedMs: s.firstSubmittedMs, firstVisualMs: s.firstVisualMs,
    firstProbeMs: s.visual.firstProbeMs, missingCaptureTimes: s.visual.missingCaptureTimes,
    visualSamples: s.visualSamples, changed: s.visualChanged, naturalEnd: s.natural,
    startSec: s.lastProgress?.startRawSec, endSec: s.lastProgress?.endRawSec,
    finalSec: s.lastProgress?.rawTimeSec, durationSec: s.durationSec, elapsedSec: s.lastProgress?.elapsedReplaySec,
    speed: c.speed, pauses: s.pauseCount, seeks: s.seekCount, frames: s.frames.total,
    p50Ms: s.frames.stable.p50, p95Ms: s.frames.stable.p95, p99Ms: s.frames.stable.p99,
    over50: s.frames.longFrames[0].count, over100: s.frames.longFrames[1].count, fps: s.frames.fps,
    pending: s.pending.length, issues: s.degradedCount ?? 0, osSamples: s.osSamples,
  }
  for (const key of Object.keys(sources)) {
    const m = s.metrics[key]
    for (const field of ['count', 'coverage', 'p50', 'p95', 'reason']) row[key + '_' + field] = m.stable[field]
    row[key + '_peak'] = m.peak?.value
    row[key + '_peakMs'] = m.peak?.atMs
    row[key + '_end'] = m.end.value
    row[key + '_ageMs'] = m.end.ageMs
  }
  return row
}

function comparisonKey(run, scene) {
  const { build, settings, machine } = run
  if (run.gapCount || run.synthetic || run.assetDrift || !run.assets?.digest || !build.packageSha256 ||
      !scene.comparable || !scene.scene?.renderer || !scene.scene?.hardware) return null
  return JSON.stringify([
    machine, build.packageSha256, build.runtimeHash, build.wasmSha256, run.assets.digest,
    settings.mode, settings.activityPolicy, settings.cachePolicy, settings.speed, settings.quality,
    settings.instrumentationProfile, settings.sampleMs, settings.dpr, settings.width, settings.height,
    settings.cameraPreset, scene.scene.renderer, scene.scene.camera, scene.scene.position, scene.scene.pixelRatio,
    scene.scene.width, scene.scene.height, scene.scene.dpr, scene.scene.bufferWidth, scene.scene.bufferHeight,
  ])
}

export function compare(runs) {
  const groups = new Map()
  for (const run of runs) {
    for (const scene of run.scenes) {
      const sha = scene.observedReplaySha256
      if (!sha || sha !== scene.expectedReplaySha256) continue
      if (!groups.has(sha)) groups.set(sha, [])
      groups.get(sha).push({
        runId: run.runId, selectionId: scene.selectionId, attempt: scene.attempt, scenario: run.scenario,
        mode: run.settings.mode, fault: run.fault, firstSubmittedMs: scene.firstSubmittedMs, firstVisualMs: scene.firstVisualMs,
        privateCommitBytes: scene.metrics.privateCommitBytes.stable.p50, frameP95Ms: scene.frames.stable.p95,
        key: comparisonKey(run, scene),
      })
    }
  }
  return [...groups.entries()].filter(([, group]) => new Set(group.map(row => row.runId)).size > 1)
    .map(([sha256, entries]) => ({
      sha256, comparable: !!entries[0].key && entries.every(entry => entry.key === entries[0].key),
      entries: entries.map(({ key, ...row }) => ({ ...row, eligible: Boolean(key) })),
    })).sort((a, b) => b.entries.length - a.entries.length)
}

export async function reportCommand(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    input: { type: 'string' }, compare: { type: 'boolean' }, out: { type: 'string' }, verify: { type: 'boolean' },
  } })
  if (values.compare ? (!values.out || positionals.length < 2 || values.input) : (!values.input || positionals.length)) {
    throw new Error('Expected --input <run> [--out <dir>] [--verify] or --compare <runs...> --out <dir>')
  }
  const dirs = values.compare ? positionals : [values.input]
  const out = resolve(values.out ?? values.input)
  if (values.out && existsSync(join(out, 'manifest.json')) && (values.compare || out !== resolve(values.input))) {
    throw new Error('refusing-to-overwrite-another-run')
  }
  const runs = []
  const projection = []
  for (const dir of dirs) runs.push(await analyze(resolve(dir), values.compare ? null : projection))
  if (new Set(runs.map(r => r.runId)).size !== runs.length) throw new Error('duplicate-run')
  if (values.compare && runs.some(run => run.schemaVersion === 2)) throw new Error('unsupported-scenario-comparison')
  const comparisons = values.compare ? compare(runs) : []
  const summary = values.compare ? { schemaVersion: 1, comparisons } : runs[0]
  const file = join(out, values.compare ? 'comparison.json' : 'summary.json')
  if (values.verify) {
    const existing = JSON.parse(readFileSync(file, 'utf8'))
    if (!isDeepStrictEqual(existing, JSON.parse(JSON.stringify(summary)))) throw new Error('summary-drift')
    console.log('Verified from raw records:', runs.length)
  } else if (summary.schemaVersion === 2) {
    mkdirSync(out, { recursive: true })
    const { scenarioRows, scenarioHtml } = await import('./scenario.mjs')
    const name = summary.scenario === 'batch-parse' ? 'per-input' : summary.from ? 'comparison-cases' : 'per-target'
    atomicText(join(out, name + '.csv'), table(scenarioRows(summary), {}))
    atomicText(join(out, 'requests.csv'), table(summary.requests, { requestId: '', outcome: '' }))
    atomicText(join(out, 'report.html'), scenarioHtml(summary))
    atomicJson(file, summary)
  } else {
    mkdirSync(out, { recursive: true })
    const sceneRows = runs.flatMap(run => run.scenes.map(scene => sceneRow(run, scene)))
    const requests = runs.flatMap(run => run.requests.map(r => ({ runId: run.runId, ...r,
      parseStartAt: r.parseStartAt, parseEndAt: r.parseEndAt, parseStatus: r.parseStatus })))
    atomicText(join(out, 'per-scene.csv'), table(sceneRows, { runId: '', selectionId: '', outcome: '' }))
    atomicText(join(out, 'requests.csv'), table(requests, { runId: '', requestId: '', outcome: '' }))
    if (projection.length) atomicText(join(out, 'interaction.ndjson'), projection.join('\n') + '\n')
    atomicText(join(out, 'report.html'), renderReport(runs, comparisons))
    atomicJson(file, summary)
    console.log(JSON.stringify({ runs: runs.map(r => ({ runId: r.runId, outcome: r.outcome, gaps: r.gapCount })) }))
  }
  return runs.some(run => run.gapCount) ? 1 : 0
}

if (import.meta.main) {
  try { process.exitCode = await reportCommand(process.argv.slice(2)) }
  catch (error) { console.error(error.code ?? error.message); process.exitCode = 2 }
}
