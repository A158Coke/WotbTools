import { nextTick, shallowRef, toRaw, watch } from 'vue'
import type { useReplayWorkspace } from '../composables/useReplayWorkspace.js'
import type { PlaybackHost } from '../scene/playback/sceneHost.js'
import type { createPerf } from '../scene/playback/perf.js'
import { assetProvider } from '../scene/assetProvider.js'
import type { Bridge, Command, Emit, Owner, Target, Task } from './bridge.js'
import { frameProbe, hex } from './frameProbe.js'

type Workspace = ReturnType<typeof useReplayWorkspace>
type Binding = {
  workspace: Workspace
  ingest(files: File[]): void
  select(sourceId: string): void
  open(): Promise<void>
  clear(): void
  authenticated(): boolean
}
type Imported = { file: File; inputId: string; sourceId: string; sha256: string; size: number }
type Occurrence = {
  owner: Owner; file: File; target: Target; probe: ReturnType<typeof frameProbe>
  loop: { ticks: number; lastTickMs: number | null; stage: string | null; active: boolean | null; errors: number }
  host?: PlaybackHost; sceneEpoch?: number; signal?: AbortSignal
  started: boolean; finished: boolean; natural: boolean; advancements: number; previous: number
  rangeRevision: number; startedAt: number; pausedMs: number; lastProgressAt: number
}

function acceptsFrame(c: Occurrence, host: PlaybackHost) {
  return !c.finished && c.signal && !c.signal.aborted && c.sceneEpoch === host.session.sessionEpoch() &&
    host.session.isReadySession() && host.store.hasData && host.renderer && !host.renderer.getContext().isContextLost()
}

function effectiveRange(s: PlaybackHost) {
  const session = s.store.playbackSession
  // Older replays may finish parsing without a canonical clock. Respect the transport's own fallback.
  if (session?.canonicalState !== 'ready' || (session.canonical?.clock && !s.canonicalClock)) return null
  const [startRawSec, endRawSec] = s.battleRange()
  if (startRawSec !== s.START || endRawSec !== s.END) return null
  let clock = 'stream'
  if (s.canonicalClock) clock = 'canonical'
  else if (s.sceneClock) clock = 'scene'
  return { startRawSec, endRawSec, clock }
}

export function createReplayAutomation(bridge: Bridge, task: Task, targets: Target[]) {
  const manual = task.scenario === 'manual'
  const approved = shallowRef<Imported[]>([])
  const bySignal = new WeakMap<AbortSignal, Owner>()
  const requests = new WeakMap<Response, { owner: Owner; logicalRequestId: string }>()
  let workspace: Binding | undefined, current: Occurrence | undefined
  let epoch = 0, cursor = 0, sequence = 0, requestSeq = 0, mappingRevision = 0
  let stopping = false, pausedAt: number | null = null, failed = false
  let reload: (() => Promise<void>) | undefined
  let stopWatching: (() => void) | undefined
  const emit: Emit = (event, payload = {}, owner = current?.owner ?? null) => {
    bridge.record({ event, payload, owner: owner ? { ...owner } : null,
      producerSeq: ++sequence, producerMonoMs: performance.now(), utc: new Date().toISOString() })
  }
  function fail(reason: string) {
    if (!failed && !stopping) emit('driver.failed', { reason })
    failed = true
  }
  emit('clock.sync', {}, null)
  localStorage.setItem('pb_quality', task.quality)
  const countError = () => { if (current) current.loop.errors++ }
  window.addEventListener('error', countError)
  window.addEventListener('unhandledrejection', countError)

  async function assetVersion() {
    const version = await assetProvider.json('/version.json', { signal: AbortSignal.timeout(6000) }).catch(() => null)
    const valid = typeof version?.dataset_id === 'string' && /^[a-zA-Z0-9_.-]+$/.test(version.dataset_id) &&
      typeof version.content_digest === 'string' && /^sha256:[0-9a-f]{64}$/.test(version.content_digest)
    emit('asset.version', valid && version ? { datasetId: version.dataset_id, digest: version.content_digest }
      : { datasetId: null, digest: null }, null)
  }

  async function identify(binding: Binding) {
    const revision = ++mappingRevision
    const w = binding.workspace
    approved.value = []
    if (w.replay.analysis.value.phase !== 'ready') {
      if (w.replay.analysis.value.phase === 'failed') fail('import-failed')
      return
    }
    const files = w.replayBatch.value
    const imported: Imported[] = []
    const seen = new Set<string>()
    for (const battle of w.parsedBattles.value) {
      const match = /^r(\d+)$/.exec(battle.sourceId)
      const file = match && toRaw(files[Number(match[1])])
      if (!file || file.size === 0) continue
      const digest = hex(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))
      if (revision !== mappingRevision || stopping) return
      const input = task.replays.find(entry => entry.sha256 === digest && entry.size === file.size)
      if (!input || seen.has(input.inputId)) {
        emit('import.denied', { sourceId: battle.sourceId }, null)
        continue
      }
      seen.add(input.inputId)
      imported.push({ ...input, file, sourceId: battle.sourceId })
    }
    if (!manual && (imported.length !== task.replays.length || files.length !== task.replays.length)) return fail('ambiguous-import')
    approved.value = imported
    emit('import.finished', {
      authenticated: binding.authenticated(),
      inputs: imported.map(({ inputId, sha256, size, sourceId }) => ({ inputId, sha256, size, sourceId, parseStatus: 'ready' })),
    }, null)
    if (binding.authenticated()) return fail('unexpected-login')
    if (!manual) await advance()
  }

  function select(input: Imported, target: Target, attempt: number) {
    const owner: Owner = { selectionId: target.selectionId, inputId: input.inputId, sourceId: input.sourceId,
      attempt, replaySha256: null, rendererEpoch: 1, sessionEpoch: ++epoch }
    current?.probe.flush()
    current = { owner, file: input.file, target, probe: frameProbe(owner, emit), started: false,
      loop: { ticks: 0, lastTickMs: null, stage: null, active: null, errors: 0 },
      finished: false, natural: false, advancements: 0, previous: 0, rangeRevision: 0, startedAt: 0, pausedMs: 0, lastProgressAt: 0 }
    emit('selection.requested', { expectedReplaySha256: input.sha256, round: target.round, natural: target.natural })
  }

  async function advance() {
    if (manual || !workspace || stopping || failed || pausedAt !== null) return
    if (!approved.value.length || (current && !current.finished)) return
    const target = targets[cursor++]
    if (!target) { await assetVersion(); emit('task.finished'); return }
    const input = approved.value.find(item => item.inputId === target.inputId)
    if (!input) return fail('input-missing')
    const same = current?.file === input.file
    select(input, target, 1)
    workspace.select(input.sourceId)
    if (workspace.workspace.currentBattleId.value !== input.sourceId || workspace.workspace.currentTargetFile.value !== input.file) {
      return fail('source-mismatch')
    }
    emit('selection.committed', { sourceId: input.sourceId })
    await workspace.open()
    if (same) await reload?.()
  }

  async function prepare(binding: Binding) {
    if (workspace) return fail('workspace-reloaded')
    workspace = binding
    stopWatching = watch(() => [binding.workspace.replay.analysis.value.phase, binding.workspace.replayBatch.value],
      () => { void identify(binding).catch(() => fail('import-identity')) }, { flush: 'post' })
    emit('workspace.ready', { authenticated: binding.authenticated(), manual }, null)
    void assetVersion()
    if (manual) return
    emit('import.started', { count: task.replays.length }, null)
    const files: File[] = []
    for (const input of task.replays) {
      const { bytes, name, lastModified } = await bridge.read(input.inputId)
      if (stopping) return
      files.push(new File([bytes], name, { lastModified }))
    }
    binding.ingest(files)
  }

  function beginLoad(file: File, signal: AbortSignal, sceneEpoch: number) {
    const input = approved.value.find(item => item.file === file)
    if (!input || !workspace || workspace.workspace.currentTargetFile.value !== file) return
    if (manual) {
      const retry = current?.file === file
      const target = { selectionId: retry ? cursor : ++cursor, inputId: input.inputId, round: 1,
        expectedReplaySha256: input.sha256, natural: false }
      select(input, target, retry ? (current?.owner.attempt ?? 0) + 1 : 1)
      emit('selection.committed', { sourceId: workspace.workspace.currentSourceId.value })
    }
    const occurrence = current
    if (!occurrence || occurrence.file !== file || occurrence.signal) return fail('unexpected-session')
    occurrence.signal = signal
    occurrence.sceneEpoch = sceneEpoch
    bySignal.set(signal, occurrence.owner)
    emit('session.started', { sceneEpoch })
    signal.addEventListener('abort', () => {
      occurrence.probe.flush()
      emit(occurrence.finished ? 'session.released' : 'selection.cancelled', { sceneEpoch }, occurrence.owner)
    }, { once: true })
  }

  function reportParse(signal: AbortSignal, stage: string, durationMs?: number | null, status?: string | null, digest?: string | null) {
    const owner = bySignal.get(signal)
    if (!owner) return
    if (stage === 'replay.identity' && current?.owner === owner) {
      const expected = current.target.expectedReplaySha256
      owner.replaySha256 = digest ?? null
      emit('identity.verified', { expectedReplaySha256: expected, observedReplaySha256: owner.replaySha256 }, owner)
      if (expected !== digest) fail('wrong-replay')
    } else emit('load.span', { stage, durationMs: durationMs ?? null, status: status ?? 'complete' }, owner)
  }

  function start(c: Occurrence, s: PlaybackHost) {
    if (c.started || c.signal?.aborted || !(s.END > s.START)) return
    if (!manual) {
      if (s.store.playbackSession?.canonicalState === 'error') return fail('canonical-error')
      const range = effectiveRange(s)
      if (!range || pausedAt !== null) return
      if (s.store.qualityKey !== task.quality) return fail('quality-mismatch')
      s.setSpeed(task.speed)
      s.seekTo(s.START)
      emit('playback.reset', range)
      s.setPlaying(true)
    }
    c.started = true
    c.startedAt = performance.now()
    c.previous = s.T
    emit('playback.started', { ...c.probe.progress(s), rangeRevision: c.rangeRevision })
  }

  function submitted(s: PlaybackHost, natural: boolean) {
    const c = current
    if (!c || stopping || failed) return
    try {
      if (!acceptsFrame(c, s)) return
      if (!c.host) {
        if (!c.owner.replaySha256 || s.store.playbackSession?.replayDigest !== c.owner.replaySha256) return fail('unverified-scene')
        c.host = s
        if (!manual) s.setPlaying(false)
      }
      c.probe.record(s, c.started, natural)
      if (!c.started) { start(c, s); return }
      if (natural && s.T >= s.END) {
        c.natural = true
        c.probe.flush()
        emit('playback.ended', { ...c.probe.progress(s), rangeRevision: c.rangeRevision, reason: 'natural', tailSubmitted: true })
      }
    } catch { fail('frame-observer') }
  }

  function observe() {
    const c = current
    if (!c?.host || c.finished || c.signal?.aborted || stopping || failed) return
    const s = c.host
    if (!c.started) { start(c, s); return }
    if (pausedAt !== null) return
    const now = performance.now()
    if (now - c.lastProgressAt < 900 && !c.natural) return
    c.lastProgressAt = now
    c.probe.flush()
    if (s.T > c.previous) c.advancements++
    c.previous = s.T
    const state = { ...c.probe.progress(s), rangeRevision: c.rangeRevision }
    emit('playback.progress', state)
    if (manual) return
    if (!c.natural && (c.target.natural || state.elapsedReplaySec < task.quickObserveReplaySeconds)) return
    finish(c, s, state, now)
  }

  function finish(c: Occurrence, s: PlaybackHost, state: object, now: number) {
    if (c.advancements < 2 && !c.natural) return
    if (c.advancements < 2) return fail('progress-unproven')
    if (!c.probe.observed()) return fail('visual-unavailable')
    c.probe.profile(s, true)
    c.finished = true
    if (s.PLAYING) s.setPlaying(false)
    emit('selection.finished', { ...state, reason: c.natural ? 'natural' : 'observed',
      wallMs: now - c.startedAt, pausedMs: c.pausedMs, durationSec: s.END - s.START })
    void advance().catch(() => fail('selection-failed'))
  }

  const heartbeat = setInterval(() => {
    const s = current?.host
    emit('heartbeat', { visibility: document.visibilityState, hidden: document.hidden,
      loop: current?.loop,
      map: s?.mapWorld.assetCounts(), vehicles: s?.vehicles.assetCounts(),
      sceneActive: s ? !s.paused : null, workspace: workspace?.workspace.playbackSession.diagnostics(),
      canonicalState: s?.store.playbackSession?.canonicalState, hasClock: !!s?.store.playbackSession?.canonical?.clock,
      startRawSec: s?.START, endRawSec: s?.END, rawTimeSec: s?.T, playing: s?.PLAYING })
  }, 1000)
  const interval = setInterval(() => {
    try { observe() } catch { fail('observer-error') }
  }, 200)
  async function dispose(reason?: string) {
    stopping = true
    clearInterval(interval)
    clearInterval(heartbeat)
    window.removeEventListener('error', countError)
    window.removeEventListener('unhandledrejection', countError)
    stopWatching?.()
    unsubscribe()
    emit('cleanup.started')
    current?.probe.flush()
    workspace?.clear()
    await nextTick()
    emit('cleanup.disposed', { pending: workspace?.workspace.playbackSession.diagnostics() })
    // Leave the renderer alive for the independent post-disposal OS sample.
    if (reason?.startsWith('completed')) await new Promise(resolve => setTimeout(resolve, 2600))
    emit('cleanup.finished', { pending: workspace?.workspace.playbackSession.diagnostics() })
  }

  function resume(c: Occurrence | undefined, since: number) {
    if (c?.started && !c.finished && c.host && !c.natural) {
      c.pausedMs += performance.now() - since
      c.host.setPlaying(true)
    }
    pausedAt = null
    emit('playback.resumed', { progress: c?.host && c.probe.progress(c.host) })
  }

  async function control(command: Command) {
    if (command.action === 'shutdown') return dispose(command.reason)
    const c = current
    if (command.action === 'pause' && pausedAt === null) {
      pausedAt = performance.now()
      c?.probe.interrupt()
      if (c?.host?.PLAYING) c.host.setPlaying(false)
      emit('playback.paused', { reason: 'user', progress: c?.host && c.probe.progress(c.host, 'user') })
    } else if (command.action === 'resume' && pausedAt !== null) {
      resume(c, pausedAt)
      if (!c || c.finished) await advance()
    }
    emit('command.applied', { commandId: command.commandId })
  }
  const unsubscribe = bridge.subscribe(command => { void control(command).catch(() => fail('control-error')) })

  return {
    prepare(binding: Binding) { void prepare(binding).catch(() => fail('import-error')) },
    animationTick(s: PlaybackHost) {
      // Observe callbacks already scheduled by the scene, including callbacks before its first submission.
      const c = current
      if (!c?.signal || c.signal.aborted || c.finished || c.sceneEpoch !== s.session.sessionEpoch()) return
      c.loop.ticks++
      c.loop.lastTickMs = performance.now()
      c.loop.stage = s.store.loadStage
      c.loop.active = !s.paused
    },
    contextLost() {
      current?.probe.interrupt()
      emit('context.lost')
      if (!manual && current && !current.finished) fail('context-lost')
    },
    allows(file: File | null) { return !!file && approved.value.some(item => item.file === file) },
    continuous: task.activityPolicy === 'continuous-test', detailed: task.instrumentationProfile === 'detailed',
    beginLoad, reportParse, submitted, setReload(action?: () => Promise<void>) { reload = action },
    beginSettingsBuild(file: File, signal: AbortSignal, sceneEpoch: number) {
      if (!manual || current?.file !== file || !workspace) return
      // A settings rebuild reuses the parsed scene. Take its digest from that actual workspace entry.
      const digest = workspace.workspace.playbackSession.getState(file).replayDigest
      beginLoad(file, signal, sceneEpoch)
      reportParse(signal, 'replay.identity', undefined, 'reused', digest)
    },
    stage(signal: AbortSignal | undefined, stage: string, detail?: object) {
      const owner = signal && bySignal.get(signal)
      if (owner) emit('load.stage', { stage, ...detail }, owner)
    },
    seek(s: PlaybackHost) {
      if (current?.started && !current.finished && current.host === s) {
        current.probe.interrupt()
        emit('playback.seek', { rawTimeSec: s.T })
      }
    },
    timeline(s: PlaybackHost) {
      if (!current || current.host !== s || current.finished) return
      emit('timeline.changed', { startRawSec: s.START, endRawSec: s.END, rangeRevision: ++current.rangeRevision })
    },
    bindSignals(signals: readonly (AbortSignal | null | undefined)[], child: AbortSignal) {
      const owner = signals.map(signal => signal && bySignal.get(signal)).find(Boolean)
      if (owner) bySignal.set(child, owner)
    },
    loadTimings(signal: AbortSignal | undefined, perf: ReturnType<typeof createPerf> | null) {
      const owner = signal && bySignal.get(signal)
      if (!owner) return perf
      return {
        epoch: perf?.epoch ?? 0,
        event(data: Record<string, unknown>, expected?: number) {
          perf?.event(data, expected)
          const { stage, durationMs, status } = data
          if (typeof stage === 'string') emit('load.span', { stage, durationMs: durationMs ?? null, status: status ?? 'complete' }, owner)
        },
      }
    },
    parse(response: Response, stage: string) {
      const request = requests.get(response)
      if (!request) return
      const { logicalRequestId, owner } = request
      const start = performance.now()
      emit('parse.started', { stage, logicalRequestId }, owner)
      return (success: boolean) => emit('parse.finished', { stage, logicalRequestId,
        status: success ? 'complete' : 'failed', durationMs: performance.now() - start }, owner)
    },
    asset(url: string, init: RequestInit | undefined, send: (init?: RequestInit) => Promise<Response>) {
      const owner = (init?.signal && bySignal.get(init.signal)) || (current?.finished ? null : current?.owner)
      if (!owner || !new URL(url, location.href).href.startsWith('wotbtools://app/agent-assets/')) return send(init)
      const headers = new Headers(init?.headers)
      const logicalRequestId = owner.sessionEpoch + '-' + ++requestSeq
      headers.set('x-replay-trace', logicalRequestId)
      emit('request.queued', { logicalRequestId }, owner)
      return send({ ...init, headers }).then(response => {
        requests.set(response, { owner, logicalRequestId })
        return response
      })
    },
  }
}
