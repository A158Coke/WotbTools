import type { Lab } from './lab.js'
import type { ParsedReplayFile } from '../../replay-local/parseWorkerProtocol.js'
import type { ProcessedDataset } from '../../replay-local/compute/index.js'
import { hex } from '../frameProbe.js'

type Task = { files: { inputId: string; size: number; sha256: string; name: string; lastModified: number }[]
  holdWorker: boolean }
type Page = { ingest(files: File[]): void; clear(): void }
type Phase = { phase: string; failure: string | null }
type Start = (files: File[], parsed: WeakMap<File, ParsedReplayFile>) => Promise<ReturnType<typeof observe>>
export let batch: { mount(page: Page): void; leave(): void; start: Start } | undefined

function observe(lab: Lab<Task>, inputs: Awaited<ReturnType<typeof identify>>, generation: number,
  parsed: WeakMap<File, ParsedReplayFile>, settled: () => void) {
  const items = inputs.map(({ file, inputId, ...info }) => {
    const handle = lab.begin(inputId)
    const cached = parsed.has(file)
    handle.emit('batch.started', { generation, count: inputs.length })
    handle.emit('input.started', { ...info, source: cached ? 'cache' : 'worker' })
    return { file, handle, cached }
  })
  const worker = items.filter(i => !i.cached)
  let dependencyMs: number | null = null
  return {
    hold: lab.task.holdWorker && generation === 1,
    stage(event: string, data: object) {
      for (const item of worker) item.handle.emit(event, { ...data, ...(event === 'worker.ready' ? {} : { generation }) })
    },
    dependency(ms: number) { dependencyMs = ms },
    complete(state: Phase, dataset: ProcessedDataset | null, cancelled: boolean) {
      const duplicates = new Map<string, number>()
      for (const [name] of dataset?.duplicates ?? []) duplicates.set(name, (duplicates.get(name) ?? 0) + 1)
      items.forEach(({ file, handle }, index) => {
        const result = parsed.get(file)
        const terminal = result?.result ? 'ready' : !result && cancelled ? 'cancelled' : 'failed'
        const duplicate = duplicates.get(file.name) ?? 0
        const participation = dataset?.battleSourceIds.includes('r' + index) ? 'accepted'
          : terminal === 'ready' && duplicate ? 'duplicate' : 'excluded'
        if (participation === 'duplicate') duplicates.set(file.name, duplicate - 1)
        handle.emit('input.terminal', { terminal, parseMs: result?.parseMs ?? null })
        handle.emit('batch.finalized', { phase: cancelled ? 'cancelled' : state.phase, failure: state.failure,
          committed: !!dataset, participation, dependencyMs })
        handle.emit('batch.finished', { generation, pending: 0 })
        handle.end(terminal, terminal === 'failed' ? state.failure ?? 'parse-failed' : undefined)
      })
      settled()
      lab.finish()
    },
  }
}

async function identify(files: File[], task: Task) {
  const available = task.files.slice()
  const inputs = []
  for (const file of files) {
    const at = performance.now()
    const sha256 = hex(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))
    const index = available.findIndex(f => f.sha256 === sha256 && f.size === file.size &&
      f.name === file.name && Math.abs(f.lastModified - file.lastModified) <= 1)
    if (index < 0) throw new Error('unknown-input')
    const [input] = available.splice(index, 1)
    inputs.push({ inputId: input.inputId, size: file.size, sha256, file,
      sourceId: 'r' + inputs.length, digestMs: performance.now() - at })
  }
  if (available.length) throw new Error('rejected-input')
  return inputs
}

export function install(lab: Lab<Task>) {
  let page: Page | undefined, generation = 0, imported = false
  const pending = new Set<Promise<void>>()
  async function ingest(current: Page) {
    const files: File[] = []
    for (const { inputId } of lab.task.files) {
      const { bytes, name, lastModified } = await lab.read(inputId)
      files.push(new File([bytes], name, { lastModified }))
    }
    if (page === current && !lab.signal.aborted) current.ingest(files)
  }
  batch = {
    mount(current) {
      // KeepAlive calls mounted and activated on first entry, before bridge.read resolves.
      if (page) return
      page = current
      if (lab.task.controlMode === 'automatic' && !imported) {
        imported = true
        void ingest(current).catch(() => lab.fail('read-failed'))
      }
    },
    leave() { page?.clear(); page = undefined },
    async start(files, parsed) {
      let resolve!: () => void
      const promise = new Promise<void>(done => { resolve = done })
      pending.add(promise)
      const settled = () => { pending.delete(promise); resolve() }
      try { return observe(lab, await identify(files, lab.task), ++generation, parsed, settled) }
      catch (error) { settled(); lab.fail('input-mismatch'); throw error }
    },
  }
  return async () => { batch?.leave(); await Promise.all(pending); batch = undefined }
}
