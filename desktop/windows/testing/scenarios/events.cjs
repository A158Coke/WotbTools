const { registry, subjects } = require('./registry.cjs')
const common = {
  'clock.sync': [], 'workspace.ready': ['schemaVersion', 'scenario', 'manual'], heartbeat: ['visibility'],
  'cleanup.started': [], 'cleanup.disposed': [], 'cleanup.finished': [],
  'driver.failed': ['reason'], 'task.finished': [],
}
const lifecycle = { 'subject.started': [], 'subject.terminal': ['terminal', 'reason'] }
function safe(key, value) {
  if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return true
  if (typeof value !== 'string') return false
  if (key === 'renderer') return /^[\w ()[\].,®©+/-]{1,200}$/.test(value)
  return /^(?:sha256:[a-f0-9]{64}|[A-Za-z0-9_.-]{1,200})$/.test(value)
}

// The same contract validates renderer observations on receipt and during offline recovery.
function scenarioEvents(task) {
  const targets = subjects(task)
  const owners = new Map(), attempts = new Map()
  const fields = { ...registry[task.scenario].fields, ...lifecycle, ...common }
  function receive({ event, owner, payload, producerMonoMs, producerSeq, utc }) {
    if (!Object.hasOwn(fields, event) || !Number.isSafeInteger(producerSeq) || !Number.isFinite(producerMonoMs) ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(utc) ||
        !payload || Array.isArray(payload) || typeof payload !== 'object' ||
        Object.entries(payload).some(([k, v]) => !fields[event].includes(k) || !safe(k, v))) throw new Error('scenario-contract')
    const record = { event, payload, producer: 'renderer', producerSeq, producerMonoMs, utc, owner: null }
    if (Object.hasOwn(common, event)) {
      if (owner || (event === 'workspace.ready' && (payload.scenario !== task.scenario || payload.schemaVersion !== 2 ||
          payload.manual !== (task.controlMode === 'ui')))) throw new Error('scenario-handshake')
      return record
    }
    if (!owner) throw new Error('missing-owner')
    const { selectionId, attempt, sessionEpoch, rendererEpoch, subjectId, subjectKind, side } = owner
    if (rendererEpoch !== 1 || subjectKind !== task.scenario || !Number.isSafeInteger(selectionId) ||
        typeof subjectId !== 'string' || selectionId < 1 || selectionId > targets.length ||
        targets[selectionId - 1]?.id !== subjectId || (side != null && (task.scenario !== 'version-compare' ||
        !['from', 'to'].includes(side) || Object.hasOwn(lifecycle, event)))) throw new Error('wrong-subject')
    if (event === 'subject.started') {
      if (sessionEpoch !== owners.size + 1 || sessionEpoch > 10000 ||
          attempt !== (attempts.get(subjectId) ?? 0) + 1) throw new Error('wrong-attempt')
      attempts.set(subjectId, attempt)
      owners.set(sessionEpoch, { selectionId, attempt, sessionEpoch, rendererEpoch, subjectId, subjectKind,
        ...(task.files && { inputId: subjectId }) })
    }
    const bound = owners.get(sessionEpoch)
    if (!bound || bound.selectionId !== selectionId || bound.attempt !== attempt) throw new Error('stale-owner')
    if (event === 'input.started') {
      if (payload.sha256 !== targets[selectionId - 1].sha256 || payload.size !== targets[selectionId - 1].size ||
          !/^r\d+$/.test(payload.sourceId)) throw new Error('input-identity')
      Object.assign(bound, { replaySha256: payload.sha256, sourceId: payload.sourceId })
    }
    return { ...record, owner: { ...bound, side: side ?? null } }
  }
  return { receive, owner: epoch => owners.get(epoch ?? owners.size) }
}
module.exports = { scenarioEvents }
