import type { ParseMessage, ParsedReplayFile } from './parseWorkerProtocol.js'
import { tryCollect } from './battle-data/collector.js'

export type { ParsedReplayFile }

export interface ParseReplaysOptions {
  onProgress?: (done: number, total: number) => void
  onFile?: (index: number, file: ParsedReplayFile) => void
  signal?: AbortSignal
  observer?: { hold: boolean; stage(event: string, data: object): void }
}

export class ReplayEngineUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReplayEngineUnavailableError'
  }
}

type WorkerFactory = () => Worker

const defaultWorkerFactory: WorkerFactory = () =>
  new Worker(new URL('./parse.worker.ts', import.meta.url), { type: 'module' })

let workerFactory: WorkerFactory = defaultWorkerFactory

export function __setParseWorkerFactoryForTest(factory: WorkerFactory | null): void {
  workerFactory = factory ?? defaultWorkerFactory
}

export async function parseReplayFiles(files: File[], options: ParseReplaysOptions = {}): Promise<ParsedReplayFile[]> {
  const { onProgress, onFile, signal } = options
  const observer = import.meta.env.MODE === 'windows-testing' ? options.observer : undefined
  const start = observer ? performance.now() : 0
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
  const payload = await Promise.all(files.map(async (f) => ({ name: f.name, bytes: await f.arrayBuffer() })))
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')

  const worker = workerFactory()
  let reason = 'aborted'
  observer?.stage('worker.started', { readMs: performance.now() - start })
  const results: ParsedReplayFile[] = new Array(files.length)
  let done = 0
  let detachAbort: (() => void) | undefined
  try {
    return await new Promise<ParsedReplayFile[]>((resolve, reject) => {
      const cleanup = () => {
        detachAbort?.()
        detachAbort = undefined
      }
      const abort = () => {
        cleanup()
        reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
      }
      if (signal) {
        signal.addEventListener('abort', abort, { once: true })
        detachAbort = () => signal.removeEventListener('abort', abort)
      }
      let initialized = false, finished = false
      const fail = (code: string, message = code) => {
        reason = code
        cleanup()
        reject(new ReplayEngineUnavailableError(message))
      }
      worker.onmessage = (event: MessageEvent<ParseMessage>) => {
        const message = event.data
        if (signal?.aborted) return
        if (finished || !message) return fail('worker-protocol')
        if (message.type === 'ready' && observer && !initialized && done === 0) {
          initialized = true
          observer.stage('worker.ready', { initMs: message.initMs, held: observer.hold })
        } else if (message.type === 'file') {
          if (!Number.isSafeInteger(message.index) || message.index < 0 || message.index >= files.length ||
              results[message.index] || !message.file || message.file.name !== files[message.index].name ||
              (observer && !initialized)) return fail('worker-protocol')
          results[message.index] = message.file
          onFile?.(message.index, message.file)
          done++
          onProgress?.(done, files.length)
          if (message.file.result && !message.file.error) tryCollect(files[message.index], message.file.result)
        } else if (message.type === 'fatal') {
          fail('wasm-init', message.error)
        } else if (message.type === 'done' && done === files.length) {
          finished = true
          reason = 'done'
          cleanup()
          queueMicrotask(() => resolve(results))
        } else fail('worker-protocol')
      }
      worker.onerror = event => fail('worker-error', event.message || 'parse worker crashed')
      worker.onmessageerror = () => fail('worker-message-error')
      worker.postMessage({ files: payload, ...(observer && { observe: true, hold: observer.hold }) }, payload.map(f => f.bytes))
    })
  } finally {
    detachAbort?.()
    detachAbort = undefined
    worker.onmessage = worker.onerror = worker.onmessageerror = null
    worker.terminate()
    observer?.stage('worker.terminated', { reason })
  }
}
