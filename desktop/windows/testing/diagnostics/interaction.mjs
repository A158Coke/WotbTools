import { identity } from './collector.mjs'
import { sameOwner, publishedAfterCancel } from '../evidence.mjs'

const anchors = new Set([
  'asset.version', 'selection.requested', 'selection.committed', 'identity.verified', 'selection.cancelled',
  'fault.hit', 'fault.released', 'load.stage', 'frame.firstSubmitted', 'scene.environment', 'playback.started',
  'parse.started', 'parse.finished', 'timeline.changed', 'playback.seek', 'driver.failed', 'renderer.gone', 'run.stopping', 'interaction.finished',
  'cleanup.disposed', 'cleanup.finished', 'sampler.finished', 'producer.disconnected', 'worker.acknowledged', 'worker.gone', 'run.finished', 'diagnostic.gap',
])
const recent = new Set(['heartbeat', 'load.span', 'frame.observed'])
const codes = 'producer logicalRequestId stage stageAtFailure source reason kind status scope transport outcome mapKey visibility code datasetId'.split(' ')
const numbers = 'exitCode renderSequence rangeRevision startRawSec endRawSec rawTimeSec elapsedReplaySec durationMs loadedBytes httpStatus transportAttempt capturedAt'.split(' ')
const flags = 'partial playing sceneActive valid changed minimized visible focused cleanup hit'.split(' ')
const hashes = 'expectedReplaySha256 observedReplaySha256 fingerprint digest'.split(' ')
const code = value => typeof value === 'string' && /^[\w.-]{1,128}$/.test(value) ? value : null
const sha = value => typeof value === 'string' && /^(?:sha256:)?[a-f0-9]{64}$/.test(value) ? value : null
const assetPath = value => typeof value === 'string' && /^\/(?:v\/[\w.-]+\/)?(?:map\/[\w.-]+\/scenery\.glb|version\.json|data\/tank_cache\.json)$/.test(value)
const byteLimit = 256 * 1024

function project(row) {
  const { producer, producerSeq, producerMonoMs, observedMonoMs, runId, event, payload: p } = row
  const payload = {}
  for (const key of codes) if (code(p[key])) payload[key] = p[key]
  for (const key of numbers) if (Number.isFinite(p[key])) payload[key] = p[key]
  for (const key of flags) if (typeof p[key] === 'boolean') payload[key] = p[key]
  for (const key of hashes) if (sha(p[key])) payload[key] = p[key]
  if (assetPath(p.safeRelativePath)) payload.safeRelativePath = p.safeRelativePath
  return { projection: 1, producer, producerSeq, producerMonoMs, observedMonoMs, runId, ...identity(row), event, payload }
}

function advances(p, previous) {
  return p.playing && p.sceneActive && Number.isFinite(p.elapsedReplaySec) && Number.isSafeInteger(p.renderSequence) &&
    (!previous || (p.rangeRevision === previous.rangeRevision && p.startRawSec === previous.startRawSec &&
      p.endRawSec === previous.endRawSec && p.elapsedReplaySec > previous.elapsedReplaySec &&
      p.rawTimeSec > previous.rawTimeSec && p.renderSequence > previous.renderSequence))
}

export function interactionEvidence(manifest) {
  const essential = [], samples = [], visuals = new Set()
  const { task, caseId } = manifest
  const coverage = { sourceGap: false, projectionOmitted: 0, budgetDropped: 0, essentialAnchorMissing: false }
  let bytes = 0, failure, diagnosis, afterFailure, checkpoints, cancelled, stopping, stale = false
  function accept(row) {
    const { event, payload: p } = row
    if (event === 'selection.cancelled' && row.selectionId === 1) cancelled ??= row
    if (publishedAfterCancel(row, cancelled)) stale = true
    if (event === 'run.stopping' && row.producer === 'supervisor' && p.code && p.reason) {
      stopping = { assertionId: 'supervisor', code: code(p.reason), cutoff: row.observedMonoMs, owner: identity(row) }
    }
    if (event === 'interaction.finished' && row.producer === 'supervisor') {
      failure = p.primaryFailure
      diagnosis = code(p.diagnosis)
      checkpoints = p.assetCheck
    }
    const firstVisual = event === 'frame.observed' && p.valid && !visuals.has(row.sessionEpoch)
    if (firstVisual) visuals.add(row.sessionEpoch)
    const transfer = ['request.start', 'request.headers', 'request.end'].includes(event) && assetPath(p.safeRelativePath)
    // Preserve all clock points in the short cases even across a long watchdog wait.
    const anchor = anchors.has(event) || event === 'playback.progress' || firstVisual || (transfer && p.safeRelativePath.endsWith('/scenery.glb'))
    if (!anchor && !recent.has(event) && !transfer) { coverage.projectionOmitted++; return }
    const safe = project(row)
    const size = Buffer.byteLength(JSON.stringify(safe)) + 1
    if (anchor) {
      if (bytes + size > byteLimit) { coverage.essentialAnchorMissing = true; return }
      essential.push(safe)
      bytes += size
    } else {
      samples.push({ safe, size })
      if (samples.length > 128) { samples.shift(); coverage.budgetDropped++ }
    }
  }

  function finish(result, lines) {
    const hits = essential.filter(r => r.event === 'fault.hit')
    const [hit] = hits
    const releases = essential.filter(r => r.event === 'fault.released' && sameOwner(r, hit) &&
      r.payload.logicalRequestId === hit.payload.logicalRequestId)
    const missed = task.fault ? 'not-reached-or-unknown' : 'not-applicable'
    result.faultStatus = { configured: !!task.fault, hit: !!hit, released: releases.length === 1,
      logicalRequestId: hit?.payload.logicalRequestId, source: releases[0]?.payload.source,
      reach: hit ? 'hit' : missed }
    failure ??= stopping
    const last = failure?.lastValidProgress
    let lastAdvance, loadFailure
    if (failure) {
      result.primaryFailure = { assertionId: code(failure.assertionId), code: code(failure.code),
        stage: code(failure.stage), observed: code(failure.observed), cutoff: Number.isFinite(failure.cutoff) ? failure.cutoff : null }
      if (Number.isSafeInteger(failure.rendererCutoffSeq)) result.primaryFailure.rendererCutoffSeq = failure.rendererCutoffSeq
      if (failure === stopping) result.primaryFailure.owner = stopping.owner
      result.diagnosis = diagnosis ?? 'undetermined'
    }
    for (const safe of essential) {
      if (!sameOwner(safe, failure?.owner) || safe.producer !== 'renderer') continue
      // Even equal receive timestamps can straddle the first failure in a single read.
      const later = Number.isSafeInteger(failure.rendererCutoffSeq)
        ? safe.producerSeq > failure.rendererCutoffSeq : safe.observedMonoMs > failure.cutoff
      if (later && safe.event === 'load.stage' && safe.payload.stage === 'failed') {
        loadFailure ??= { stage: safe.payload.stageAtFailure, code: safe.payload.code, producerSeq: safe.producerSeq }
      }
      if (safe.event === 'playback.progress') {
        if (later) afterFailure = safe.payload.elapsedReplaySec
        else if (safe.producerSeq === last?.producerSeq || (failure === stopping && advances(safe.payload, lastAdvance))) {
          lastAdvance = safe.payload
          result.primaryFailure.lastValidProgress = { ...safe.payload, producerSeq: safe.producerSeq, producerMonoMs: safe.producerMonoMs }
        }
      }
    }
    for (const { safe, size } of samples.reverse()) {
      if (bytes + size > byteLimit) { coverage.budgetDropped++; continue }
      essential.push(safe)
      bytes += size
    }
    if (failure) result.afterFailure = { elapsedReplaySec: afterFailure ?? null, cleanup: result.cleanup, loadFailure }
    const has = event => essential.some(r => r.event === event)
    if (!has('run.finished') || (task.fault && (hits.length !== 1 || releases.length !== 1 || !releases[0].payload.source))) {
      coverage.essentialAnchorMissing = true
    }
    if (caseId === 'select-while-loading' || caseId === 'select-after-ready') {
      const [a, b] = result.scenes
      const { start, end } = checkpoints ?? {}
      const matches = v => !!v?.datasetId && !!v.digest && v.datasetId === result.assets?.datasetId &&
        v.digest === result.assets.digest
      const known = Boolean(start?.digest && end?.digest && result.assets?.digest)
      result.assetDrift ||= (known && (!matches(start) || !matches(end))) || result.requests.some(r => {
        const version = /^\/v\/([^/]+)\//.exec(r.safeRelativePath)?.[1]
        return version && version !== start?.datasetId
      })
      if (!known || result.assetDrift) coverage.essentialAnchorMissing = true
      const pendingOld = result.pending.some(r => r.selectionId === a?.selectionId && r.scope === 'selection' &&
        r.outcome === 'pending')
      const transfer = result.requests.find(r => r.selectionId === b?.selectionId && r.sessionEpoch === b?.sessionEpoch &&
        r.safeRelativePath === '/map/plant/scenery.glb' && r.outcome === 'completed' && r.loadedBytes > 0 &&
        r.parseStatus === 'complete')
      if (result.scenes.length !== 2 || !sameOwner(cancelled, a) || stale || pendingOld || !transfer ||
          !a?.observedReplaySha256 || a.observedReplaySha256 !== a.expectedReplaySha256 ||
          !Number.isFinite(b?.firstSubmittedMs) || !visuals.has(b.sessionEpoch) ||
          b.scene?.mapKey !== 'plant' || !b.observedReplaySha256 || b.observedReplaySha256 !== b.expectedReplaySha256 ||
          (task.fault && (!sameOwner(hit, a) || hit.payload.safeRelativePath !== task.fault.assetPath))) {
        coverage.essentialAnchorMissing = true
      }
    }
    coverage.sourceGap = result.gapCount > 0
    result.evidenceCoverage = coverage
    if (lines) for (const row of essential.sort((a, b) => a.observedMonoMs - b.observedMonoMs)) lines.push(JSON.stringify(row))
  }
  return { accept, finish }
}
