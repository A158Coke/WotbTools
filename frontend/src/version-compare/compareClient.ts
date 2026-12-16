import type { CompareIdentity, CompareMessage, CompareRequest, CompareResponse } from './protocol'
import { comparisonLab, type ComparisonStage } from '../testing/scenarios/compareObserver.js'

type Resolver = { resolve(value: unknown): void; reject(error: Error): void }
interface Comparison {
  key: string
  worker: Worker
  pending: Map<number, Resolver>
  summary: Promise<unknown>
}

let active: Comparison | undefined
let nextId = 0

function stop(comparison: Comparison, error: Error) {
  if (active === comparison) active = undefined
  comparison.worker.terminate()
  for (const { reject } of comparison.pending.values()) reject(error)
  comparison.pending.clear()
  if (import.meta.env.MODE === 'windows-testing') comparisonLab?.stopped(comparison.worker, comparison.pending.size)
}

export function cancelVersionComparison() {
  if (active) stop(active, new DOMException('Version comparison cancelled', 'AbortError'))
}

function request(comparison: Comparison, payload: CompareRequest) {
  return new Promise<unknown>((resolve, reject) => {
    const id = ++nextId
    const message: CompareMessage = { id, request: payload }
    comparison.pending.set(id, { resolve, reject })
    if (import.meta.env.MODE === 'windows-testing') comparisonLab?.request(comparison.worker, id, payload)
    comparison.worker.postMessage(message)
  })
}

function comparisonKey(origin: string, sides: [CompareIdentity, CompareIdentity]) {
  return JSON.stringify([origin, ...sides.map(({ dataset, release, manifestSha256, contentDigest }) =>
    [dataset, release, manifestSha256, contentDigest])])
}

export function computeVersionSummary(origin: string, sides: [CompareIdentity, CompareIdentity]) {
  const key = comparisonKey(origin, sides)
  if (active?.key === key) return active.summary
  cancelVersionComparison()
  const worker = new Worker(new URL('./compare.worker.ts', import.meta.url), { type: 'module' })
  const comparison: Comparison = { key, worker, pending: new Map(), summary: Promise.resolve() }
  worker.addEventListener('message', ({ data }: MessageEvent<CompareResponse>) => {
    if (import.meta.env.MODE === 'windows-testing' && 'stage' in data && typeof data.stage === 'string') {
      if (comparison.pending.has(data.id)) comparisonLab?.stage(worker, data as ComparisonStage)
      return
    }
    const callbacks = comparison.pending.get(data.id)
    if (!callbacks) return
    comparison.pending.delete(data.id)
    if ('error' in data) callbacks.reject(new Error(data.error))
    else callbacks.resolve(data.value)
  })
  worker.addEventListener('error', event => stop(comparison, new Error(event.message || 'Comparison worker failed')))
  active = comparison
  comparison.summary = request(comparison, { kind: 'summary', origin, sides }).catch((error: Error) => {
    if (active === comparison) stop(comparison, error)
    throw error
  })
  return comparison.summary
}

export async function readVersionDetail(
  origin: string, sides: [CompareIdentity, CompareIdentity], kind: 'tank' | 'map', resourceId: number,
) {
  const comparison = active
  if (!comparison || comparison.key !== comparisonKey(origin, sides)) {
    throw new DOMException('Version comparison is no longer active', 'AbortError')
  }
  await comparison.summary
  if (active !== comparison) throw new DOMException('Version comparison cancelled', 'AbortError')
  return request(comparison, { kind, resourceId })
}
