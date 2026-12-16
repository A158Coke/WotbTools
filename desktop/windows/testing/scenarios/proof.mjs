import scenarios from './registry.cjs'
import events from './events.cjs'

export function proof(task) {
  const spec = scenarios.registry[task.scenario]
  const targets = scenarios.subjects(task)
  const contract = events.scenarioEvents(task)
  const attempts = new Map(), latest = new Map()
  let invalid, ready = false, disposing = false, disposed = false, cleaned = false, finished = false
  const reject = reason => { invalid ??= reason }
  function accept(row) {
    const { event, payload, sessionEpoch: epoch, subjectId: id } = row
    const owner = epoch == null ? null : row
    try { contract.receive({ ...row, owner }) } catch { return reject('invalid-observation') }
    if (event === 'workspace.ready') {
      if (ready) reject('duplicate-ready')
      ready = true
    }
    if (event === 'task.finished') {
      if (finished || task.controlMode === 'ui') reject('unexpected-finish')
      finished = true
    }
    if (event === 'cleanup.started') disposing = true
    if (event === 'cleanup.disposed') {
      if (!disposing || disposed) reject('invalid-disposal')
      disposed = true
    }
    if (event === 'cleanup.finished') {
      if (!disposed || cleaned) reject('unconfirmed-disposal')
      cleaned = true
    }
    if (event === 'driver.failed') reject(payload.reason ?? 'driver-failed')
    if (!owner) return
    if (event === 'subject.started') {
      if (finished || disposing) return reject('late-subject')
      const entry = { target: targets[row.selectionId - 1], rows: [], terminal: null }
      attempts.set(epoch, entry)
      latest.set(id, entry)
    }
    const entry = attempts.get(epoch)
    if (!entry || entry.rows.length >= 256 || cleaned) return reject('invalid-generation')
    if (entry.terminal && !/\.(released|settled|stopped)$/.test(event)) return reject('late-observation')
    entry.rows.push(row)
    if (event !== 'subject.terminal') return
    if (!['ready', 'failed', 'cancelled'].includes(payload.terminal)) return reject('invalid-terminal')
    entry.terminal = payload.terminal
    if (entry.terminal === 'ready') {
      if (latest.get(id) !== entry) return reject('superseded-result')
      const problem = spec.problem(task, entry.target, entry.rows, latest)
      if (problem) reject(problem)
    }
  }
  function result(final = false) {
    if (!invalid && task.files) {
      const sources = new Set(), batches = new Map()
      for (const { rows } of attempts.values()) {
        const start = rows.find(row => row.event === 'input.started')
        const gen = rows.find(row => row.event === 'batch.started')?.payload.generation
        const source = start?.payload.sourceId
        const key = gen + ':' + source
        if (sources.has(key) || !source || Number(source.slice(1)) >= targets.length ||
            gen !== rows[0].attempt) reject('invalid-batch-source')
        sources.add(key)
        const result = rows.find(row => row.event === 'batch.finalized')?.payload
        if (!result) { reject('analysis-result'); continue }
        const previous = batches.get(gen)
        if (previous && (previous.phase !== result.phase || previous.failure !== result.failure)) reject('batch-mismatch')
        batches.set(gen, result)
      }
    }
    if (final && !invalid) {
      for (const entry of attempts.values()) {
        const problem = spec.cleanup?.(task, entry.target, entry.rows)
        if (problem) reject(problem)
      }
    }
    const values = [...latest.values()]
    const unresolved = targets.length !== latest.size || [...attempts.values()].some(item => !item.terminal)
    const incomplete = invalid || (!ready && 'missing-handshake') || (unresolved && 'unfinished-subjects') ||
      (task.controlMode === 'automatic' && !finished && 'missing-finish') || (final && !cleaned && 'missing-cleanup')
    if (incomplete) return { outcome: 'incomplete-evidence', reason: incomplete, code: 1 }
    if (values.some(v => v.terminal !== 'ready' ||
        (task.files && v.rows.some(r => r.event === 'batch.finalized' && !r.payload.committed)))) {
      return { outcome: 'failed', reason: 'subject-failed', code: 1 }
    }
    const degraded = values.some(v => v.rows.some(r => r.event.endsWith('.degraded') && r.payload.degraded !== false))
    return { outcome: degraded ? 'completed-degraded' : 'completed', reason: null, code: 0 }
  }
  return { accept, result, attempts, latest, get invalid() { return invalid } }
}
