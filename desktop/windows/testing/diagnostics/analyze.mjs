import { join } from 'node:path'
import { readJson, schedule } from '../config.mjs'
import { outcomes } from '../contracts.mjs'
import { Selection, sameOwner } from '../evidence.mjs'
import { interactionEvidence } from './interaction.mjs'
import { observations } from './records.mjs'
import { algorithm, alignClock, frameStats, resources, systemValues, windowStats } from './statistics.mjs'

const numeric = value => Number.isFinite(value) ? value : null
const code = value => typeof value === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(value) ? value : null
const sha = value => typeof value === 'string' && /^(?:sha256:)?[a-f0-9]{64}$/.test(value) ? value : null
const commit = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) ? value : null
const device = value => typeof value === 'string' && /^[\w ()[\].,®©+/-]{1,200}$/.test(value) ? value : null
const fields = (data, names, filter = numeric) => Object.fromEntries(names.split(' ').map(key => [key, filter(data?.[key])]))
const ownerKey = row => [row.rendererEpoch, row.sessionEpoch, row.selectionId, row.attempt].join(':')
const success = state => ['completed', 'completed-degraded'].includes(state)

function requestDetail(row) {
  const p = row.payload
  return {
    selectionId: row.selectionId, attempt: row.attempt, sessionEpoch: row.sessionEpoch,
    requestId: /^[\da-f-]+:\d+$/.test(p.requestId) ? p.requestId : null,
    ...fields(p, 'logicalRequestId scope assetKind transport cacheSource outcome reason', code),
    safeRelativePath: /^\/[a-zA-Z0-9_./-]{1,240}$/.test(p.safeRelativePath) ? p.safeRelativePath : null,
    ...fields(p, 'startedAt headersAt firstByteAt lastByteAt loadedBytes totalBytes httpStatus transportAttempt bodyCompleteAt endedAt'),
    phase: p.bodyCompleteAt != null ? 'complete' : p.headersAt == null ? 'headers' : 'body',
    lastProgressAt: p.lastByteAt ?? p.headersAt ?? p.startedAt,
  }
}

function buildScene(row, task, target, caseId) {
  const proof = new Selection(target, row, task, caseId)
  const state = {
    selectionId: row.selectionId, inputId: row.inputId, attempt: row.attempt, sourceId: row.sourceId,
    rendererEpoch: row.rendererEpoch, sessionEpoch: row.sessionEpoch, expectedReplaySha256: target.expectedReplaySha256,
    observedReplaySha256: null, naturalRequired: target.natural, round: target.round,
    selectedAt: row.producerMonoMs, committedMs: null, firstSubmittedMs: null, firstVisualMs: null,
    outcome: null, lastStage: 'selecting', stages: [], spans: [], issues: [], lastProgress: null,
    clockSource: null, scene: null, natural: false, visualSamples: 0, visualChanged: false,
    pauseCount: 0, seekCount: 0, invalid: null, pending: [], profile: null,
  }
  const frames = [], progress = [], profile = [], visuals = []
  let endMs, releasedAt, lastMs = state.selectedAt, visualMisses = 0
  let firstSubmissionAt = null, firstProbeMs = null, missingCaptureTimes = 0
  function accept(record) {
    if (!sameOwner(record, row)) return
    const { event, payload: p, producerMonoMs: at } = record
    if (record.producer !== 'renderer') return
    if (event === 'session.released') releasedAt = at
    if (endMs != null) return
    proof.accept(record)
    lastMs = at
    const ms = at - state.selectedAt
    switch (event) {
      case 'selection.committed': state.committedMs = ms; break
      case 'identity.verified': state.observedReplaySha256 = sha(p.observedReplaySha256); break
      case 'load.stage':
        if (p.stage === 'cancelled' || p.stage === 'failed') {
          if (task.scenario === 'manual' && p.stage === 'failed') state.outcome = 'failed'
          state.failureStage = code(p.stageAtFailure)
          state.failureCode = code(p.code)
        } else state.lastStage = code(p.stage)
        state.stages.push({ stage: code(p.stage), atMs: ms })
        break
      case 'load.span':
        state.spans.push({ stage: code(p.stage), status: code(p.status), durationMs: numeric(p.durationMs), atMs: ms })
        break
      case 'frame.firstSubmitted':
        if (Number.isFinite(p.lastRenderAt) && p.lastRenderAt >= state.selectedAt && p.lastRenderAt <= at) {
          firstSubmissionAt ??= p.lastRenderAt
          state.firstSubmittedMs ??= p.lastRenderAt - state.selectedAt
        }
        break
      case 'scene.environment':
        state.scene = {
          ...fields(p, 'width height dpr pixelRatio bufferWidth bufferHeight sceneEpoch'),
          ...fields(p, 'quality camera mapKey', code), renderer: device(p.renderer), vendor: device(p.vendor),
          hardware: typeof p.hardware === 'boolean' ? p.hardware : null, position: p.position?.slice(0, 3).map(numeric) ?? null,
        }
        break
      case 'scene.assetWarning':
      case 'scene.degraded':
        state.issues = p.issues.map(item => fields(item, 'key status', code))
        if (event === 'scene.degraded') state.degradedCount = numeric(p.count)
        break
      case 'frame.observed': {
        if (!p.valid) { visualMisses++; break }
        // The digest completes asynchronously. Never substitute its delivery time
        // (or a later sample) for the first valid canvas capture.
        const captured = Number.isFinite(p.capturedAt) && firstSubmissionAt !== null &&
          p.capturedAt >= firstSubmissionAt && p.capturedAt <= at
        const probe = Number.isFinite(p.probeMs) && p.probeMs >= 0 ? p.probeMs : null
        if (state.visualSamples === 0) {
          firstProbeMs = probe
          if (captured) state.firstVisualMs = p.capturedAt - state.selectedAt
          else state.invalid = 'missing-capture-time'
        }
        state.visualSamples++
        state.visualChanged ||= p.changed === true
        if (captured) visuals.push({ at: p.capturedAt, ms: probe })
        else missingCaptureTimes++
        break
      }
      case 'render.samples': for (const sample of p.samples) frames.push(sample); break
      case 'profile.samples': for (const sample of p.samples) profile.push(sample); break
      case 'profile.finished':
        state.profile = { ...fields(p, 'frames elapsed'), reason: code(p.reason), truncated: !!(p.interrupted || p.truncated) }
        break
      case 'playback.paused': state.pauseCount++; break
      case 'playback.seek': state.seekCount++; break
      case 'playback.reset': state.clockSource = code(p.clock); break
      case 'playback.started':
      case 'playback.ended':
      case 'playback.progress':
        if (!state.natural) state.lastStage = event
        state.lastProgress = { ...fields(p, 'startRawSec endRawSec rawTimeSec elapsedReplaySec renderSequence lastRenderAt speed'),
          playing: !!p.playing, sceneActive: !!p.sceneActive, visibility: code(p.visibility) }
        if (event === 'playback.ended') {
          // The scene may keep drawing after the clock stops. Check the final *playing*
          // frame in the raw stream, not the later selection-finished observation.
          const tail = frames.at(-1)
          state.natural = !!proof.ended && tail?.[0] === p.renderSequence && tail[2] === p.elapsedReplaySec
        }
        if (state.scene && (p.speed !== task.speed || p.quality !== state.scene.quality ||
          p.camera !== state.scene.camera)) state.invalid = 'settings-changed'
        progress.push({ at, elapsed: p.elapsedReplaySec, ...fields(p, 'jsHeapUsedBytes textures geometries') })
        break
      case 'selection.cancelled':
        if (task.scenario === 'manual') state.outcome ??= 'cancelled'
        break
      case 'selection.finished':
        if (!state.natural) state.lastStage = event
        if (proof.problem() || (target.natural && !state.natural)) state.outcome = 'incomplete-evidence'
        else state.outcome = state.degradedCount ? 'completed-degraded' : 'completed'
        Object.assign(state, fields(p, 'durationSec wallMs pausedMs'))
        endMs = at
        break
      case 'heartbeat':
        if (p.loop) state.loop = {
          ...fields(p.loop, 'ticks lastTickMs errors'), stage: code(p.loop.stage),
          active: p.sceneActive ?? p.loop.active ?? null, visibility: code(p.visibility),
        }
        state.work = {
          ...fields(p.workspace, 'scenePending canonicalPending canonicalWorkerRequests heavyEntries'),
          map: fields(p.map, 'active waiting draining'), vehicles: fields(p.vehicles, 'active waiting draining templates'),
        }
        break
    }
  }

  function finish(samples, terminal, gap, nextSamples) {
    const problem = proof.problem()
    if (state.committedMs == null || problem || !state.scene) state.invalid ??= problem ?? 'missing-stage'
    if (task.scenario === 'manual') {
      // Manual timing is not comparable. Never let that label hide a broken identity or clock.
      if (proof.invalid || proof.switchRange) {
        state.invalid = problem
        state.outcome = 'incomplete-evidence'
      } else if (!state.outcome && !state.invalid && !gap && !problem) {
        state.outcome = state.degradedCount ? 'completed-degraded' : 'completed'
      }
      state.invalid ??= 'manual-interaction'
    }
    state.outcome ??= success(terminal) ? 'incomplete-evidence' : terminal
    if (state.pauseCount || state.seekCount) state.invalid ??= 'interrupted'
    if ((state.lastProgress?.elapsedReplaySec ?? 0) < 15) state.invalid ??= 'short-window'
    if (gap) state.invalid ??= 'diagnostic-gap'
    const invalid = state.invalid
    state.frames = frameStats(frames, invalid)
    state.metrics = resources({ samples, progress, frames, startMs: state.selectedAt, endMs: endMs ?? lastMs, task, invalid })
    state.visual = { status: state.visualSamples ? 'observed' : 'unavailable', misses: visualMisses, firstProbeMs, missingCaptureTimes,
      probes: windowStats(visuals.map(v => ({ value: v.ms, elapsed: alignClock(frames, v.at, task.speed) })), task.speed, 2, invalid) }
    if (state.profile) {
      const metric = index => windowStats(profile.map(r => ({ elapsed: r[2], value: r[index] })), 1, 3,
        state.profile.truncated ? 'profile-truncated' : invalid)
      Object.assign(state.profile, { cpuFrameMs: metric(3), mainSubmitMs: metric(6), gpuPassTotalMs: metric(11),
        pending: profile.filter(r => r[10] === 'pending').length })
    }
    state.osSamples = samples.length
    state.missingTreeTotals = samples.filter(s => !s.data.complete).length
    state.missedSamples = samples.reduce((sum, item) => sum + (item.data.missedSamples ?? 0), 0)
    // A normal switch already loads the next scene at this point. Never call it an idle baseline.
    const boundary = releasedAt ?? endMs
    const nearRelease = sample => boundary != null && sample.at >= boundary + 1500 && sample.at <= boundary + 3000
    const after = samples.find(nearRelease) ?? nextSamples?.find(nearRelease)
    state.after = after ? { atMs: after.at - boundary, selectionId: after.selectionId,
      overlapsNext: after.selectionId !== row.selectionId, ...systemValues(after.data) } : null
    state.comparable = !invalid && !state.frames.stable.reason && !state.metrics.privateCommitBytes.stable.reason &&
      !state.visual.probes.reason && success(state.outcome)
    return state
  }
  return { state, accept, finish }
}

export async function analyze(dir, lines) {
  const manifest = readJson(join(dir, 'manifest.json'), 8 * 1048576)
  if (manifest.schemaVersion === 2) {
    const { analyzeScenario } = await import('./scenario.mjs')
    return analyzeScenario(dir, manifest, requestDetail)
  }
  if (manifest.schemaVersion !== 1) throw new Error('unsupported-schema')
  const { task, build, environment } = manifest
  const targets = schedule(task)
  const result = {
    schemaVersion: 1, algorithm, runId: code(manifest.runId), scenario: code(task.scenario),
    synthetic: !!task.fault, fault: code(task.fault?.kind), faultHit: false,
    build: { ...fields(build, 'packageSha256 frontendSha256 hostSha256 runtimeHash wasmSha256', sha),
      ...fields(build, 'source wasmCommit', commit),
      ...fields(build, 'version electronVersion wasmRelease', code), modified: !!build.modified },
    settings: { ...fields(task, 'quality mode activityPolicy instrumentationProfile cachePolicy cameraPreset authMode', code),
      ...fields(task, 'speed sampleMs telemetryMiB cacheMiB rounds quickObserveReplaySeconds'),
      ...fields(task.viewport, 'width height dpr'), renderBehaviorModified: task.instrumentationProfile === 'detailed' },
    machine: { os: code(environment.os), cpu: device(environment.cpu), ramBytes: numeric(environment.ramBytes), power: 'unknown' },
    assets: null, assetDrift: false, clocks: {}, windows: { samples: 0, focused: 0, minimized: 0, visible: 0 },
    execution: 'incomplete-evidence', outcome: 'incomplete-evidence', reason: null, runExitCode: null,
    evidenceQuality: 'partial', resourceTrend: 'inconclusive', cleanup: false,
    total: targets.length, completed: 0, gapCount: 0, gaps: [], scenes: [], requests: [], pending: [], parsePending: [],
  }
  const meta = manifest.interactionDiagnostics
  const evidence = meta?.version === 1 ? interactionEvidence(manifest) : null
  if (evidence) {
    Object.assign(result.machine, fields(meta, 'image imageVersion', code), fields(meta, 'availableProcessors'))
    result.timeouts = fields(task.timeouts, 'startupMs loadHardMs progressIdleMs hostHeartbeatMs shutdownMs')
  }
  const scenes = new Map(), requests = new Map(), parsing = new Map(), queued = new Map(), samples = new Map()
  let maxSampleMs = null, samplerPriority
  let terminal, stopping, environmentChecked = false, firstVersion = true
  const gap = detail => { result.gapCount++; if (result.gaps.length < 32) result.gaps.push(detail) }
  const pending = () => [...requests.values()].filter(r => r.outcome === 'pending').map(r => ({ ...r }))
  for await (const row of observations(dir, manifest, gap)) {
    const { event, payload: p, producer } = row
    evidence?.accept(row)
    const key = ownerKey(row)
    if (task.scenario === 'manual' && event === 'interaction.finished' && producer === 'supervisor') {
      result.interaction = { name: code(manifest.caseId), ...fields(p, 'phase outcome category', code) }
    }
    if (event === 'clock.mapping') result.clocks[p.producer] = fields(p, 'offsetMs uncertaintyMs')
    if (event === 'diagnostic.gap') gap({ reason: code(p.reason), producer })
    if (event === 'asset.version') {
      const version = { datasetId: code(p.datasetId), digest: sha(p.digest) }
      if (!firstVersion && result.assets?.digest !== version.digest) result.assetDrift = true
      result.assets = version
      firstVersion = false
    }
    if (event === 'host.environment') {
      Object.assign(result.machine, fields(p, 'electron chromium node', code), {
        keepOccludedActive: p.keepOccludedActive ?? null,
        sandbox: p.sandbox === true, isolated: p.isolated === true, offscreen: !!p.offscreen, frameRateCap: numeric(p.frameRateCap),
      })
      environmentChecked = !!p.sandbox && !!p.isolated && p.electron === build.electronVersion
    }
    if (event === 'windows.environment') {
      result.machine.drivers = p.drivers.map(d => ({ name: device(d.name), driver: code(d.driver) }))
      samplerPriority = code(p.samplerPriority)
    }
    if (event === 'heartbeat' && producer === 'host') {
      result.windows.samples++
      for (const name of ['visible', 'minimized', 'focused']) if (p[name]) result.windows[name]++
    }
    if (event === 'fault.hit') result.faultHit = true
    if (event === 'selection.requested') {
      const target = task.scenario === 'manual' ? targets.find(item => item.inputId === row.inputId) : targets[row.selectionId - 1]
      if (!target || scenes.has(key) || target.inputId !== row.inputId) {
        gap({ reason: 'invalid-selection' })
        continue
      }
      scenes.set(key, buildScene(row, task, target, evidence ? manifest.caseId : undefined))
    }
    const scene = scenes.get(key)
    if (scene && (!stopping || event === 'session.released')) scene.accept(row)
    if (event === 'selection.finished' && scene) scene.state.pending = pending()
    if (event === 'process.sample') {
      if (Number.isFinite(p.durationMs) && p.durationMs >= 0) maxSampleMs = Math.max(maxSampleMs ?? 0, p.durationMs)
      const { privateCommitBytes, workingSetBytes } = systemValues(p)
      if (p.complete && (privateCommitBytes === null || workingSetBytes === null ||
          privateCommitBytes !== p.treeTotal?.privateCommitBytes || workingSetBytes !== p.treeTotal?.workingSetBytes)) {
        gap({ reason: 'tree-total-mismatch', sampleId: numeric(p.sampleId) })
      }
      if (!samples.has(key)) samples.set(key, [])
      const offset = result.clocks.windows?.offsetMs - result.clocks.renderer?.offsetMs
      if (Number.isFinite(offset)) samples.get(key).push({ at: row.producerMonoMs + offset, data: p, selectionId: row.selectionId })
      else gap({ reason: 'missing-clock' })
    }
    if (event === 'request.queued') queued.set(p.logicalRequestId, row.producerMonoMs)
    else if (event.startsWith('request.')) {
      const detail = requestDetail(row)
      const { requestId, logicalRequestId } = detail
      if (!requestId || (requests.has(requestId) && requests.get(requestId).outcome !== 'pending')) {
        gap({ reason: 'invalid-attempt' })
        continue
      }
      if (event !== 'request.start' && !requests.has(requestId)) gap({ reason: 'request-start-missing' })
      requests.set(requestId, { ...detail, queuedAt: queued.get(logicalRequestId) ?? null })
    }
    if (event === 'parse.started') parsing.set(p.logicalRequestId, { stage: code(p.stage), at: row.producerMonoMs })
    if (event === 'parse.finished') {
      const parse = parsing.get(p.logicalRequestId)
      const attempt = requests.get(p.logicalRequestId + ':2') ?? requests.get(p.logicalRequestId + ':1')
      if (parse && attempt) Object.assign(attempt, { parseStartAt: parse.at, parseEndAt: row.producerMonoMs, parseStatus: code(p.status) })
      parsing.delete(p.logicalRequestId)
      if (scene) scene.state.spans.push({ stage: code(p.stage), durationMs: numeric(p.durationMs), status: code(p.status),
        atMs: row.producerMonoMs - scene.state.selectedAt })
    }
    if (event === 'run.stopping') {
      stopping = true
      result.pending = pending()
      result.parsePending = [...parsing.values()]
    }
    if (event === 'cleanup.disposed') result.disposed = fields(p.pending, 'canonicalWorkerRequests heavyEntries scenePending canonicalPending')
    if (event === 'host.gone') result.hostExitCode = numeric(p.exitCode)
    if (event === 'worker.gone') result.workerExitCode = numeric(p.exitCode)
    if (event === 'run.finished') terminal = p
  }
  if (!stopping) { result.pending = pending(); result.parsePending = [...parsing.values()] }
  const dataGap = result.gapCount > 0
  if (!terminal) gap({ reason: 'missing-terminal' })
  if (!environmentChecked) gap({ reason: 'environment-unverified' })
  result.requests = [...requests.values()]
  if (terminal && outcomes.includes(terminal.outcome)) {
    result.execution = terminal.outcome
    result.reason = code(terminal.reason)
    result.runExitCode = numeric(terminal.code)
    result.cleanup = terminal.cleanup === true
    // Old runs have no sampling receipt. Keep their offline summaries identical.
    if (terminal.sampling) {
      result.sampling = {
        stopReason: code(terminal.sampling.stopReason),
        sampleAgeAtStopMs: numeric(terminal.sampling.sampleAgeAtStopMs),
        maxSampleMs,
      }
      if ('maxTickGapMs' in terminal.sampling) {
        Object.assign(result.sampling, fields(terminal.sampling, 'hostAgeAtStopMs maxTickGapMs'), {
          samplerPriority: samplerPriority ?? null,
        })
      }
    }
  }
  result.scenes = [...scenes].map(([key, scene], i, all) => scene.finish(
    samples.get(key) ?? [], result.execution, dataGap, samples.get(all[i + 1]?.[0]),
  ))
  result.completed = result.scenes.filter(s => success(s.outcome)).length
  if (result.interaction) {
    result.total = 1
    result.completed = Number(result.interaction.outcome === 'passed' && success(result.execution))
    if (success(result.execution) && (!result.completed || !result.cleanup || result.workerExitCode !== 0 ||
       result.scenes.some(s => s.outcome === 'incomplete-evidence') ||
       (result.interaction.name !== 'startup' && !result.scenes.some(s => success(s.outcome))))) {
      result.completed = 0
      gap({ reason: 'unproven-interaction' })
    }
  } else if (success(result.execution) && (result.completed !== result.total || !result.cleanup ||
      !result.scenes.every((s, i) => s.selectionId === i + 1 && s.expectedReplaySha256 === s.observedReplaySha256 &&
      s.firstSubmittedMs != null && s.firstVisualMs != null))) gap({ reason: 'unproven-completion' })
  if (evidence) {
    evidence.finish(result, lines)
    if (result.evidenceCoverage.essentialAnchorMissing) gap({ reason: 'missing-interaction-anchor' })
  }
  if (result.synthetic && !result.faultHit) gap({ reason: 'fault-not-hit' })
  result.outcome = result.gapCount && success(result.execution) ? 'incomplete-evidence' : result.execution
  if (!result.gapCount && result.outcome !== 'incomplete-evidence') result.evidenceQuality = 'complete'
  result.comparable = !result.gapCount && !result.synthetic && !result.assetDrift && !!result.assets?.digest
    && result.scenes.length > 0 && result.scenes.every(s => !!s.scene?.renderer && s.comparable)
  const values = result.scenes.map(scene => scene.metrics.privateCommitBytes.stable.p50)
  if (result.comparable && values.length >= 3) result.resourceTrend = values.at(-1) > values[0] ? 'growth-observed' : 'no-obvious-growth'
  return result
}
