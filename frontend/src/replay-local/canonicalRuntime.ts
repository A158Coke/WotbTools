import type { CanonicalMessage, CanonicalRequest } from './canonicalWorkerProtocol.js'
import type { LocalPlayback } from './playback/index.js'
import type { AgentPlaybackFacet } from '../api/agent-replay-facets.js'
import { createReplayWorker } from './replayWorker.js'

export interface CanonicalParseOptions {
  transfer?: boolean
  reloadBytes?: () => Promise<ArrayBuffer>
}

export function createCanonicalRuntime(create = () =>
  new Worker(new URL('./canonical.worker.ts', import.meta.url), { type: 'module' }),
) {
  const worker = createReplayWorker<CanonicalRequest, CanonicalMessage>(create, 'Canonical')
  async function parse(
    bytes: ArrayBuffer,
    playback?: AgentPlaybackFacet,
    signal?: AbortSignal,
    options?: CanonicalParseOptions,
  ): Promise<LocalPlayback> {
    const originalLength = bytes.byteLength
    const transfer = options?.transfer ? [bytes] : undefined
    const result = await worker.request({ bytes, playback }, signal, transfer)
    signal?.throwIfAborted()
    if (result) {
      if (result.type === 'error') throw new Error(result.error)
      return result.playback
    }
    const fallbackBytes = bytes.byteLength === 0 && originalLength > 0 && options?.reloadBytes
      ? await options.reloadBytes()
      : bytes
    signal?.throwIfAborted()
    const { parseLocalPlayback } = await import('./playback/index.js')
    signal?.throwIfAborted()
    const canonical = await parseLocalPlayback(new Uint8Array(fallbackBytes), { playback })
    signal?.throwIfAborted()
    return canonical
  }
  return { parse, pendingCount: worker.pendingCount, dispose: worker.dispose }
}
