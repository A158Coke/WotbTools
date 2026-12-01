import type { CanonicalMessage, CanonicalRequest } from './canonicalWorkerProtocol.js'
import type { LocalPlayback } from './playback/index.js'
import type { AgentPlaybackFacet } from '../api/agent-replay-facets.js'
import { createReplayWorker } from './replayWorker.js'

export function createCanonicalRuntime(create = () =>
  new Worker(new URL('./canonical.worker.ts', import.meta.url), { type: 'module' }),
) {
  const worker = createReplayWorker<CanonicalRequest, CanonicalMessage>(create, 'Canonical')
  async function parse(bytes: ArrayBuffer, playback?: AgentPlaybackFacet, signal?: AbortSignal): Promise<LocalPlayback> {
    const result = await worker.request({ bytes, playback }, signal)
    signal?.throwIfAborted()
    if (result) {
      if (result.type === 'error') throw new Error(result.error)
      return result.playback
    }
    const { parseLocalPlayback } = await import('./playback/index.js')
    signal?.throwIfAborted()
    const canonical = await parseLocalPlayback(new Uint8Array(bytes), { playback })
    signal?.throwIfAborted()
    return canonical
  }
  return { parse, pendingCount: worker.pendingCount, dispose: worker.dispose }
}
