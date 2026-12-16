import type { Bridge } from '../bridge.js'

type Side = 'from' | 'to'
export type Handle = {
  epoch: number
  emit(event: string, payload?: object, side?: Side): void
  end(terminal: 'ready' | 'failed' | 'cancelled', reason?: string): void
}
export type Lab<T> = {
  task: T & { scenario: string; controlMode: 'ui' | 'automatic' }
  begin(subjectId: string): Handle
  bind(handle: Handle, signal: AbortSignal): void
  finish(): void
  fail(reason: string): void
  signal: AbortSignal
  read: Bridge['read']
}
type Subject = { id: string }
type Input = { inputId: string; size: number; sha256: string }
type Task = Lab<unknown>['task'] & { targets?: Subject[]; files?: Input[] }
type Owner = {
  selectionId: number; attempt: number; sessionEpoch: number; rendererEpoch: number
  subjectId: string; subjectKind: string; side?: Side
}

const adapters = {
  'batch-parse': () => import('./batch-parse.js'),
  'armor-viewer': () => import('./armor-viewer.js'),
  'map-viewer': () => import('./map-viewer.js'),
  'version-compare': () => import('./version-compare.js'),
}

export async function start(bridge: Bridge, task: Task) {
  if (!Object.hasOwn(adapters, task.scenario)) throw new Error('unsupported-scenario')
  const controller = new AbortController()
  const targets = task.targets ?? task.files!.map(f => ({ id: f.inputId }))
  const attempts = new Map<string, number>()
  const signals = new WeakMap<AbortSignal, number>()
  let seq = 0, epoch = 0, request = 0
  function emit(event: string, payload: object = {}, owner: Owner | null = null) {
    bridge.record({ event, owner, payload, producerSeq: ++seq, producerMonoMs: performance.now(), utc: new Date().toISOString() })
  }
  emit('clock.sync')
  const heartbeat = setInterval(() => emit('heartbeat', { visibility: document.visibilityState }), 1000)
  const lab: Lab<unknown> = {
    task, signal: controller.signal, read: bridge.read,
    bind(handle, signal) { signals.set(signal, handle.epoch) },
    begin(subjectId) {
      const selectionId = targets.findIndex(t => t.id === subjectId) + 1
      if (!selectionId || controller.signal.aborted) throw new Error('unknown-subject')
      const attempt = (attempts.get(subjectId) ?? 0) + 1
      attempts.set(subjectId, attempt)
      const owner = { selectionId, subjectId, subjectKind: task.scenario, attempt, sessionEpoch: ++epoch, rendererEpoch: 1 }
      emit('subject.started', {}, owner)
      return {
        epoch,
        emit(event, payload, side) { emit(event, payload, { ...owner, side }) },
        end(terminal, reason) { emit('subject.terminal', { terminal, reason: reason ?? null }, owner) },
      }
    },
    finish() { if (task.controlMode === 'automatic' && !controller.signal.aborted) emit('task.finished') },
    fail(reason) { if (!controller.signal.aborted) emit('driver.failed', { reason }) },
  }
  const module = await adapters[task.scenario as keyof typeof adapters]()
  // The supervisor validates the discriminated task before launching this package.
  const install = module.install as (context: Lab<unknown>) => () => Promise<void>
  const dispose = install(lab)
  const unsubscribe = bridge.subscribe(async command => {
    if (command.action !== 'shutdown' || controller.signal.aborted) return
    emit('cleanup.started')
    controller.abort()
    clearInterval(heartbeat)
    unsubscribe()
    try {
      await dispose()
      emit('cleanup.disposed')
      emit('cleanup.finished')
    } catch { emit('driver.failed', { reason: 'dispose-failed' }) }
  })
  emit('workspace.ready', { scenario: task.scenario, manual: task.controlMode === 'ui', schemaVersion: 2 })
  return {
    bindSignals(active: AbortSignal[], signal: AbortSignal) {
      for (const parent of active) {
        const id = signals.get(parent)
        if (id) { signals.set(signal, id); break }
      }
    },
    trace(init?: RequestInit) {
      const id = (init?.signal && signals.get(init.signal)) || epoch
      if (!id) return init
      const headers = new Headers(init?.headers)
      headers.set('x-replay-trace', id + '-' + ++request)
      return { ...init, headers }
    },
  }
}
