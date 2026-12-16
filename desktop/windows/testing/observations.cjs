// The isolated page may publish observations, never supervisor/host events or unfiltered errors.
const events = new Set([
  'clock.sync', 'workspace.ready', 'import.started', 'import.finished', 'import.denied',
  'selection.requested', 'selection.committed', 'selection.finished', 'selection.cancelled',
  'session.started', 'session.released', 'load.stage', 'load.span', 'identity.verified',
  'asset.version', 'request.queued', 'parse.started', 'parse.finished', 'scene.environment', 'scene.degraded', 'scene.assetWarning',
  'frame.firstSubmitted', 'frame.observed', 'render.samples', 'profile.started', 'profile.samples', 'profile.finished',
  'playback.started', 'playback.progress', 'playback.ended', 'playback.reset', 'playback.seek', 'timeline.changed',
  'playback.paused', 'playback.resumed', 'context.lost', 'heartbeat', 'driver.failed', 'task.finished',
  'command.applied', 'cleanup.started', 'cleanup.disposed', 'cleanup.finished',
])
const safeFields = new Set((
  'authenticated manual count datasetId digest inputs inputId sha256 size sourceId parseStatus reason ' +
  'expectedReplaySha256 observedReplaySha256 round natural logicalRequestId sceneEpoch stage stageAtFailure code ' +
  'pending durationMs status visibility hidden sceneActive workspace hasClock map vehicles canonicalState loop ticks lastTickMs errors ' +
  'canonicalWorkerRequests sharedParser workerRequests cachedJsonEntries heavyEntries scenePending canonicalPending ' +
  'active waiting draining templates startRawSec endRawSec rawTimeSec playing renderSequence lastRenderAt ' +
  'renderer vendor hardware width height dpr pixelRatio bufferWidth bufferHeight quality effectiveQuality maxDpr camera position mapKey ' +
  'issues key clock elapsedReplaySec speed pauseReason jsHeapUsedBytes textures geometries visualSamples ' +
  'visualChanged rangeRevision valid colors fingerprint changed capturedAt probeMs wallMs pausedMs durationSec ' +
  'samples progress commandId tailSubmitted elapsed renderBehaviorModified frames interrupted truncated'
).split(' '))

function project(value, depth = 0) {
  if (depth > 4) return null
  if (value == null || typeof value === 'boolean' || Number.isFinite(value)) return value
  if (typeof value === 'string') return /^(?:sha256:[a-f0-9]{64}|[\w .,+()[\]®©-]{1,200})$/.test(value) ? value : null
  if (Array.isArray(value)) {
    if (value.length > 256) throw new Error('observation-capacity')
    return value.map(item => project(item, depth + 1))
  }
  const output = {}
  for (const key in value) if (Object.hasOwn(value, key) && safeFields.has(key)) output[key] = project(value[key], depth + 1)
  return output
}

function observations(task) {
  if (task.schemaVersion === 2) return require('./scenarios/events.cjs').scenarioEvents(task)
  const inputs = new Map(task.replays.map(input => [input.inputId, input]))
  const sources = new Map()
  const owners = new Map()
  function receive(record) {
    const { event, producerSeq, producerMonoMs, utc, owner } = record
    if (!events.has(event) || !Number.isSafeInteger(producerSeq) || !Number.isFinite(producerMonoMs) ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(utc)) throw new Error('event-contract')
    const payload = project(record.payload)
    if (event === 'import.finished') {
      sources.clear()
      for (const { inputId, sourceId, sha256, size } of payload.inputs) {
        const expected = inputs.get(inputId)
        if (!expected || expected.sha256 !== sha256 || expected.size !== size || !/^r\d+$/.test(sourceId) ||
            sources.has(inputId)) throw new Error('import-contract')
        sources.set(inputId, sourceId)
      }
    }
    if (event === 'selection.requested') {
      const { sessionEpoch, selectionId, inputId, sourceId, attempt } = owner
      if (owner.rendererEpoch !== 1 || sessionEpoch !== owners.size + 1 || sessionEpoch > 10000 ||
          !inputs.has(inputId) || sources.get(inputId) !== sourceId) throw new Error('selection-contract')
      owners.set(sessionEpoch, { sessionEpoch, selectionId, inputId, sourceId, attempt, rendererEpoch: 1, replaySha256: null })
    }
    const bound = owner && owners.get(owner.sessionEpoch)
    if (owner && (!bound || bound.selectionId !== owner.selectionId || bound.inputId !== owner.inputId ||
        bound.sourceId !== owner.sourceId || bound.attempt !== owner.attempt || owner.rendererEpoch !== 1)) {
      throw new Error('stale-owner')
    }
    if (event === 'identity.verified') {
      const observed = payload.observedReplaySha256
      if (!bound || !observed || observed !== inputs.get(bound.inputId).sha256) throw new Error('wrong-digest')
      bound.replaySha256 = observed
    }
    return { producer: 'renderer', producerSeq, producerMonoMs, utc, event, payload, owner: bound ? { ...bound } : null }
  }
  return { receive, owner: epoch => owners.get(epoch) }
}
module.exports = { observations }
