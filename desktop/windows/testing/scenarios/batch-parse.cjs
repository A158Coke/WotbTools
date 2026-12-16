const properties = {
  files: { type: 'array', minItems: 1, maxItems: 100, items: {
    type: 'object', additionalProperties: false, required: ['inputId', 'size', 'sha256', 'path'],
    properties: {
      inputId: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$' },
      size: { type: 'integer', minimum: 1, maximum: 20971520 },
      sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
      path: { type: 'string', minLength: 1, maxLength: 1024 },
    },
  } },
  holdWorker: { type: 'boolean', default: false },
}
const fields = {
  'batch.started': ['generation', 'count'], 'input.started': ['sourceId', 'sha256', 'size', 'source', 'digestMs'],
  'worker.started': ['generation', 'readMs'], 'worker.ready': ['initMs', 'held'],
  'worker.terminated': ['generation', 'reason'], 'input.terminal': ['terminal', 'parseMs'],
  'batch.finalized': ['phase', 'failure', 'participation', 'committed', 'dependencyMs'],
  'batch.finished': ['generation', 'pending'],
}
function cleanup(task, target, rows) {
  const one = event => {
    const list = rows.filter(row => row.event === event)
    return list.length === 1 ? list[0].payload : null
  }
  const start = one('batch.started'), input = one('input.started'), terminal = one('input.terminal')
  const end = one('batch.finished'), worker = one('worker.started'), stopped = one('worker.terminated')
  if (start?.count !== task.files.length || !Number.isInteger(start.generation) ||
      input?.sha256 !== target.sha256 || input.size !== target.size || !terminal ||
      terminal.terminal !== one('subject.terminal')?.terminal || end?.pending !== 0 ||
      start.generation !== end.generation) return 'batch-ledger'
  const result = one('batch.finalized')
  const committed = result?.phase === 'ready'
  const parsed = terminal.terminal === 'ready'
  if (!result || !['ready', 'failed', 'cancelled'].includes(result.phase) ||
      result.committed !== committed || (committed && result.failure) ||
      (result.phase === 'failed' && (typeof result.failure !== 'string' || !result.failure)) ||
      !['accepted', 'duplicate', 'excluded'].includes(result.participation) ||
      ((!parsed || !committed) && result.participation !== 'excluded')) return 'analysis-result'

  // The worker publishes each file before the shared dependency and batch commit settle.
  if (input.source === 'worker') {
    if (worker?.generation !== end.generation || stopped?.generation !== end.generation ||
        (parsed && !one('worker.ready')) || (committed && stopped.reason !== 'done') ||
        !['done', 'aborted', 'worker-error', 'worker-message-error', 'wasm-init', 'worker-protocol'].includes(stopped.reason)) {
      return 'worker-unconfirmed'
    }
  } else if (input.source !== 'cache' || worker || stopped) return 'wrong-parser'
}
module.exports = { properties, required: ['files'], fields, problem: cleanup, cleanup,
  validate(task) {
    if (task.holdWorker && task.controlMode !== 'ui') throw new Error('ui-gate-only')
  },
}
