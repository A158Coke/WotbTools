import { onScopeDispose, watch, getCurrentScope, shallowReactive } from 'vue'
import type { AgentPlaybackFacet } from '../api/agent-replay-facets.js'
import type { LocalPlayback } from '../replay-local/playback/parseLocalPlayback.js'
import { createCanonicalRuntime } from '../replay-local/canonicalRuntime.js'
import { useReplay } from './useReplay.js'
import type { ReplayCapability } from '../types/workspace.js'
import type { PlaybackDiagnosticEvent, PlaybackDiagnosticObserver } from '../scene/replaySource.js'

function emitPlaybackDiagnostic(observer: PlaybackDiagnosticObserver, event: PlaybackDiagnosticEvent) {
  try { observer(event) } catch { /* diagnostic consumers cannot affect loading */ }
}

type PlaybackReadiness = 'idle' | 'loading' | 'ready' | 'error'

export interface WorkspacePlayback {
  scenePlayback: AgentPlaybackFacet | null
  sceneBytesRead: boolean
  sceneError: unknown
  sceneState: PlaybackReadiness
  canonical: LocalPlayback | null
  canonicalError: unknown
  canonicalState: PlaybackReadiness
  replayDigest: string | null
}

interface Entry {
  state: WorkspacePlayback
  scenePromise?: Promise<AgentPlaybackFacet>
  canonicalPromise?: Promise<LocalPlayback | null>
  sceneController?: AbortController
  canonicalController?: AbortController
  observers?: Set<PlaybackDiagnosticObserver>
  consumers: number
}

function idleState(): WorkspacePlayback {
  return {
    scenePlayback: null, sceneBytesRead: false, sceneError: null, sceneState: 'idle',
    canonical: null, canonicalError: null, canonicalState: 'idle', replayDigest: null,
  }
}

// File reads and the no-Worker fallback may still be finishing after their owner leaves.
function untilAbort<T>(task: Promise<T>, signal: AbortSignal, withdraw?: () => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => { withdraw?.(); reject(signal.reason) }
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    task.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

function clearScene(entry: Entry) {
  entry.sceneController?.abort()
  entry.sceneController = undefined
  entry.scenePromise = undefined
  entry.observers = undefined
  entry.consumers = 0
  Object.assign(entry.state, { scenePlayback: null, sceneBytesRead: false, sceneState: 'idle', sceneError: null, replayDigest: null })
}

function clearCanonical(entry: Entry) {
  entry.canonicalController?.abort()
  entry.canonicalController = undefined
  entry.canonicalPromise = undefined
  Object.assign(entry.state, { canonical: null, canonicalState: 'idle', canonicalError: null })
}

const missedParseStages = [
  'file.arrayBuffer', 'replay.digest', 'json.cache',
  'first.worker.roundtrip', 'first.wasm.ready', 'first.parse', 'first.json.parse', 'first.worker.unattributed',
  'pitchLimits.wait', 'second.worker.roundtrip', 'second.wasm.ready',
  'second.parse', 'second.worker.unattributed', 'json.parse', 'validation', 'enrichment',
]

export function useReplayWorkspace(initialCapability: ReplayCapability = 'data') {
  const replay = useReplay(initialCapability)
  const { session } = replay
  const entries = new WeakMap<File, Entry>()
  const canonicalRuntime = createCanonicalRuntime()
  let replaySource: typeof import('../scene/replaySource.js') | undefined
  let active: Entry | undefined
  let disposed = false

  function entryFor(file: File) {
    let entry = entries.get(file)
    if (!entry) {
      entry = { state: shallowReactive(idleState()), consumers: 0 }
      entries.set(file, entry)
    }
    return entry
  }

  function release() {
    if (active) {
      clearScene(active)
      clearCanonical(active)
      active = undefined
    }
  }
  function acquire(file: File) {
    const entry = entryFor(file)
    if (active !== entry) release()
    active = entry
    return entry
  }
  const unavailable = (file: File) =>
    disposed || (session.currentTargetFile.value !== null && session.currentTargetFile.value !== file)
  watch(session.currentTargetFile, release, { flush: 'sync' })
  if (getCurrentScope()) onScopeDispose(() => {
    disposed = true
    release()
    canonicalRuntime.dispose()
  })
  const playbackSession = {
    getState(file: File) { return entryFor(file).state },
    diagnostics() {
      return {
        canonicalWorkerRequests: canonicalRuntime.pendingCount(),
        sharedParser: replaySource?.playbackParserDiagnostics() ?? null,
        heavyEntries: Number(Boolean(active?.state.scenePlayback || active?.state.canonical)),
        scenePending: Number(active?.state.sceneState === 'loading'),
        canonicalPending: Number(active?.state.canonicalState === 'loading'),
      }
    },
    invalidateCanonical(file: File) { clearCanonical(entryFor(file)) },
    invalidateScene(file: File) { clearScene(entryFor(file)) },
    invalidate(file: File) {
      const entry = entryFor(file)
      clearScene(entry)
      clearCanonical(entry)
    },
    loadScene(file: File, options: PlaybackDiagnosticObserver | {
      observer?: PlaybackDiagnosticObserver; signal?: AbortSignal
    } = {}): Promise<AgentPlaybackFacet> {
      const { observer, signal } = typeof options === 'function' ? { observer: options, signal: undefined } : options
      if (unavailable(file) || signal?.aborted) return Promise.reject(new DOMException('Scene withdrawn', 'AbortError'))
      const entry = acquire(file)
      if (entry.scenePromise) {
        if (observer) {
          emitPlaybackDiagnostic(observer, { stage: 'workspace.cache', status: entry.state.sceneState === 'ready' ? 'hit' : 'shared-inflight' })
          if (entry.state.sceneState === 'ready') {
            for (const stage of missedParseStages) emitPlaybackDiagnostic(observer, { stage, status: 'skipped' })
            if (entry.state.replayDigest) emitPlaybackDiagnostic(observer, { stage: 'replay.identity', digest: entry.state.replayDigest })
          } else if (entry.state.sceneState === 'loading' && !entry.observers) {
            emitPlaybackDiagnostic(observer, { stage: 'workspace.inflightTiming', status: 'unavailable' })
          }
        }
        if (entry.state.sceneState === 'ready' && entry.state.canonicalState === 'idle') {
          void playbackSession.loadCanonical(file).catch(() => {})
        }
        if (entry.state.sceneState !== 'loading') return entry.scenePromise
      } else {
        if (observer) {
          emitPlaybackDiagnostic(observer, { stage: 'workspace.cache', status: 'miss' })
          entry.observers = new Set()
        }
        const controller = new AbortController()
        entry.sceneController = controller
        entry.state.sceneState = 'loading'
        const parse = async () => {
          replaySource = await import('../scene/replaySource.js')
          controller.signal.throwIfAborted()
          const playback = await replaySource.loadFromLocalFile(file, controller.signal, observer ? event => {
            if (!controller.signal.aborted) {
              for (const current of entry.observers ?? []) emitPlaybackDiagnostic(current, event)
            }
          } : undefined, digest => {
            if (!controller.signal.aborted) entry.state.replayDigest = digest
          }, () => {
            if (!controller.signal.aborted) entry.state.sceneBytesRead = true
          })
          controller.signal.throwIfAborted()
          Object.assign(entry.state, { scenePlayback: playback, sceneError: null, sceneState: 'ready' })
          return playback
        }
        const task = untilAbort(parse(), controller.signal).catch(error => {
          if (!controller.signal.aborted) Object.assign(entry.state, { sceneError: error, sceneState: 'error' })
          throw error
        }).finally(() => {
          if (!controller.signal.aborted) {
            entry.observers = undefined
            entry.consumers = 0
          }
        })
        entry.scenePromise = task
        task.then(() => {
          if (!controller.signal.aborted) void playbackSession.loadCanonical(file).catch(() => {})
        }, () => {})
      }
      if (observer) entry.observers?.add(observer)
      entry.consumers++
      const task = entry.scenePromise
      if (!signal) return task
      return untilAbort(task, signal, () => {
        if (entry.scenePromise !== task || entry.state.sceneState !== 'loading') return
        if (observer) entry.observers?.delete(observer)
        if (--entry.consumers === 0) clearScene(entry)
      })
    },
    loadCanonical(file: File): Promise<LocalPlayback | null> {
      if (unavailable(file)) return Promise.reject(new DOMException('Canonical withdrawn', 'AbortError'))
      const entry = acquire(file)
      if (entry.canonicalPromise) return entry.canonicalPromise
      const controller = new AbortController()
      const { signal } = controller
      entry.canonicalController = controller
      entry.state.canonicalState = 'loading'
      const parse = async () => {
        const bytes = await file.arrayBuffer()
        signal.throwIfAborted()
        const canonical = await canonicalRuntime.parse(bytes, entry.state.scenePlayback ?? undefined, signal)
        signal.throwIfAborted()
        Object.assign(entry.state, { canonical, canonicalError: null, canonicalState: 'ready' })
        return canonical
      }
      entry.canonicalPromise = untilAbort(parse(), signal).catch(error => {
        if (signal.aborted) throw error
        Object.assign(entry.state, { canonicalError: error, canonicalState: 'error' })
        return null
      })
      return entry.canonicalPromise
    },
  }

  return {
    replay,
    playbackSession,
    replayBatch: session.replayBatch,
    parsedBattles: session.parsedBattles,
    currentBattleId: session.currentBattleId,
    dataViewMode: session.dataViewMode,
    activeWorkspaceTab: session.activeWorkspaceTab,
    currentBattle: session.currentBattle,
    currentBattleIndex: session.currentBattleIndex,
    currentTargetBattleId: session.currentTargetBattleId,
    currentSourceId: session.currentSourceId,
    currentTargetFile: session.currentTargetFile,
    singleReplay: session.singleReplay,
    setWorkspaceTab: session.setWorkspaceTab,
    setDataViewMode: session.setDataViewMode,
    selectBattle: session.selectBattle,
  }
}
