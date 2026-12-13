import type { AgentPlaybackFacet } from '../../api/agent-replay-facets.js'
import type { WorkspacePlayback } from '../../composables/useReplayWorkspace.js'
import { watch } from 'vue'
import { replayLab } from '../../testing/bridge.js'
import { createRenderBuildRunner, changedRenderSettings, requiresRenderBuild, type SettingsPhase, type SessionRenderSettings, type RenderTarget, type RenderSettingsPatch, type ApplyResult } from './renderSettings'
import type { useReplayWorkspace } from '../../composables/useReplayWorkspace'
import { loadPlaybackData } from '../replaySource.js'
import type { SceneLoadStage, SceneLoadError } from '../playbackStore'
import { bindLoadDiagnostics, createLoadDiagnosticsTracker } from './loadDiagnostics.js'
import { buildSessionWorld, type SessionWorldDeps, type SessionWorldStore } from './sessionWorld'

export type { SessionPlaybackData } from './sessionWorld'

export interface SessionStore extends SessionWorldStore {
  playing: boolean
  settingsPhase?: SettingsPhase
  settingsError?: string
  settingsSaveWarning?: boolean
  hasData: boolean
  mapReady: boolean
  err: string
  loading: boolean
  loadError: SceneLoadError | null
  assetStage: boolean
  assetProgress: number | null
  playbackSession: unknown
}

export interface LoadSource {
  kind?: 'local'
  signal?: AbortSignal
  file?: Blob & { name?: string; lastModified?: number }
  session?: (Pick<ReturnType<typeof useReplayWorkspace>['playbackSession'], 'loadScene' | 'getState'>
    & Partial<Pick<ReturnType<typeof useReplayWorkspace>['playbackSession'], 'diagnostics'>>) | null
}

export interface SessionPerfObserver {
  (event: { stage: string; durationMs?: number | null; status?: string | null; digest?: string | null }): void
}

export interface LoadMapOnlyOptions {
  mapId: number
  mapName?: string
}

export interface SessionLifecycleDeps extends SessionWorldDeps {
  store: SessionStore
  destroyed(): boolean
  teardownSession(keepPresentation?: boolean): void
  settings: SessionRenderSettings
  publishSessionData(data: AgentPlaybackFacet, playbackSession: WorkspacePlayback | null): void
  publishMapOnlyData(mapId: number, mapName: string): void
  clearCanonicalClock(): void
  loadRecorderCamera(source: LoadSource, epoch: number): void
  onFirstFrameReady?: () => void
}

export function createSessionLifecycle(deps: SessionLifecycleDeps) {
  const store = deps.store
  let sessionGen = 0;
  let sessionEpoch = 0;
  let SESSION_MODE: 'replay' | 'map' = 'replay';
  let workspaceDiagnostics: (() => unknown) | undefined;
  let owner: AbortController | null = null;
  let detachSource: (() => void) | undefined;
  let perfLoadingStart: number | null = null;
  let perfLoadingEpoch = 0, readyEpoch: number | null = null;

  // 延用本地解析 watchdog 的 120s 容错预算；地图阶段持续有进展时续期。
  const stallBudgetMs = 120_000;
  const diagnostics = createLoadDiagnosticsTracker();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let latestProgressAt = 0;
  let buildProgressAt = 0;
  let timerStart = 0, remaining = stallBudgetMs;
  let hostActive = true, contextAvailable = true;

  function stopTimer() { if (timer !== null) clearTimeout(timer); timer = null; }

  function armTimer() {
    stopTimer();
    if (store.loadStage === 'first-frame' && !hostActive) return;
    const epoch = sessionEpoch;
    timerStart = performance.now();
    timer = setTimeout(() => {
      if (epoch !== sessionEpoch || deps.destroyed()) return;
      const idleMs = performance.now() - (store.assetStage ? latestProgressAt : timerStart);
      if (store.assetStage && idleMs < stallBudgetMs) { remaining = stallBudgetMs - idleMs; armTimer(); return; }
      const reason = store.loadStage === 'first-frame' && !contextAvailable ? 'WEBGL_CONTEXT_LOST' : 'LOAD_TIMEOUT';
      const detail = reason === 'LOAD_TIMEOUT' ? diagnostics.formatTimeoutDetail(store.loadStage, idleMs) : reason;
      if (reason === 'LOAD_TIMEOUT') deps.perf()?.event({ stage: 'load.timeout', status: 'error', detail, ...diagnostics.snapshot() }, perfLoadingEpoch);
      finishError(new DOMException(detail, 'TimeoutError'), reason);
    }, remaining);
  }

  function setStage(stage: SceneLoadStage) {
    stopTimer();
    store.loadStage = stage; store.assetProgress = null;
    store.assetStage = stage === 'map-assets' || stage === 'texture-decode' || stage === 'scenery-build' || stage === 'vehicle-models';
    diagnostics.setSubstage(stage);
    replayLab?.stage(owner?.signal, stage);
    deps.perf()?.event({ stage: 'load.' + stage, status: 'entered' }, perfLoadingEpoch);
    // A render-settings rebuild has its own deadline and retry path.
    if (snapshot) return;
    if (stage === 'replay-read' || stage === 'replay-parse' || stage === 'map-resolve' || store.assetStage || stage === 'first-frame') {
      remaining = stallBudgetMs; latestProgressAt = performance.now(); armTimer();
    }
  }

  function updateRenderActivity(active: boolean, context: boolean) {
    if (hostActive === active && contextAvailable === context) return;
    if (!context && contextAvailable && SESSION_MODE === 'replay') replayLab?.contextLost()
    hostActive = active; contextAvailable = context;
    if (!context && store.loading && store.playing) deps.setPlaying(false);
    if (snapshot || store.loadStage !== 'first-frame') return;
    if (timer !== null) remaining = Math.max(0, remaining - (performance.now() - timerStart));
    armTimer();
    if (active && context) deps.invalidate();
  }

  function releaseOwner() {
    ++sessionEpoch; readyEpoch = null; perfLoadingStart = null; stopTimer();
    detachSource?.(); detachSource = undefined;
    owner?.abort(); owner = null;
    workspaceDiagnostics = undefined; diagnostics.reset();
  }

  function finishError(error: unknown, codeOverride?: SceneLoadError['code']) {
    const e = error as { name?: string; message?: string } | null;
    const stage = store.loadStage, epoch = sessionEpoch;
    const wasReplay = SESSION_MODE === 'replay';
    replayLab?.stage(owner?.signal, e?.name === 'AbortError' ? 'cancelled' : 'failed',
      { stageAtFailure: stage, code: codeOverride ?? e?.name, pending: diagnostics.snapshot().inFlightCount });
    releaseOwner();
    cancelSettings();
    replaySource = undefined;
    deps.teardownSession();
    if (store.playing) deps.setPlaying(false);
    store.loading = false;
    if (e?.name === 'AbortError') {
      setStage('cancelled');
      return;
    }
    if (wasReplay) deps.perf()?.event({ stage: 'replay.load', status: 'error' }, perfLoadingEpoch);
    const code = codeOverride ?? (e?.name === 'TimeoutError' ? 'LOAD_TIMEOUT'
      : stage === 'replay-read' || stage === 'replay-parse' ? 'REPLAY_PARSE_FAILED' : 'SCENE_LOAD_FAILED');
    store.err = String(e?.message || error || code).slice(0, 240);
    store.loadError = { code, stage, sessionEpoch: epoch, detail: store.err };
    setStage('failed');
  }

  const runRenderBuild = createRenderBuildRunner()
  let stopWaiting: (() => void) | undefined
  let activeBuild: Promise<ApplyResult> | undefined
  let assetRequests: AbortController | undefined
  const assetSignal = () => assetRequests?.signal ?? owner?.signal
  function renewAssetRequests() {
    assetRequests?.abort()
    assetRequests = new AbortController()
    diagnostics.reset()
    bindLoadDiagnostics(assetRequests.signal, diagnostics)
    return assetRequests.signal
  }
  let pending: RenderTarget | undefined
  let pendingLoadEpoch: number | undefined
  let snapshot: ReturnType<SessionLifecycleDeps['settings']['capture']> | undefined
  let replaySource: LoadSource | undefined

  function cancelSettings() {
    stopWaiting?.()
    stopWaiting = undefined
    activeBuild = undefined
    assetRequests?.abort()
    assetRequests = undefined
    const interrupted = !!snapshot
    if (interrupted) {
      deps.teardownSession(true)
      deps.settings.disposeCore()
    }
    if (pending) deps.settings.configure(deps.settings.confirmed())
    pending = undefined
    pendingLoadEpoch = undefined
    snapshot = undefined
    store.settingsPhase = 'idle'
    store.settingsError = ''
    store.settingsSaveWarning = false
    if (interrupted && !deps.destroyed()) deps.settings.thaw()
  }

  function failSettings(error: unknown): ApplyResult {
    assetRequests?.abort()
    sessionGen++
    sessionEpoch++
    deps.teardownSession(true)
    deps.settings.disposeCore()
    setStage('failed')
    store.settingsPhase = 'failed'
    store.settingsError = error instanceof Error ? error.message : String(error)
    deps.perf()?.event({ stage: 'render-settings.build', status: 'error' })
    return { status: 'failed', message: store.settingsError }
  }

  function markSubmittedFrame(now: number) {
    const perf = deps.perf();
    if (perf && perfLoadingStart !== null && perfLoadingEpoch === perf.epoch) {
      perf.event({ stage: 'firstReadyFrameSubmittedMs', durationMs: now - perfLoadingStart }, perfLoadingEpoch);
    }
    perfLoadingStart = null;
    setStage(store.assetDegraded ? 'degraded' : 'ready');
    deps.onFirstFrameReady?.();
  }

  function finishSettings(): ApplyResult {
    if (!pending || !snapshot) return { status: 'noop' }
    if (!deps.settings.drawable()) {
      store.settingsPhase = 'inactive'
      return { status: 'deferred', reason: 'inactive' }
    }
    let handoff
    try {
      handoff = deps.settings.prepareHandoff()
      deps.settings.draw()
    } catch (error) { return failSettings(error) }
    handoff?.commit()
    deps.perf()?.event({ stage: 'render-settings.first-frame', status: 'complete' })
    const persistence = deps.settings.commit(pending)
    const playing = handoff?.playing ?? snapshot.playing
    pending = undefined
    pendingLoadEpoch = undefined
    snapshot = undefined
    store.settingsPhase = 'idle'
    store.settingsSaveWarning = persistence === 'warning'
    if (SESSION_MODE === 'replay') deps.setPlaying(playing)
    readyEpoch = sessionEpoch
    markSubmittedFrame(performance.now())
    deps.settings.thaw()
    return { status: 'applied', mode: 'rebuilt', persistence }
  }

  async function applySettings(patch: RenderSettingsPatch, retry = false): Promise<ApplyResult> {
    if (deps.destroyed()) return { status: 'superseded' }
    const settings = deps.settings
    const confirmed = settings.confirmed()
    const target = settings.resolve(patch, pending)
    const base = pending ?? confirmed
    if (!retry && !Object.keys(changedRenderSettings(target, base)).length) return { status: 'noop' }
    pending = target
    if (store.loading) {
      pendingLoadEpoch = sessionEpoch
      store.settingsPhase = 'loading'
      return { status: 'deferred', reason: 'loading' }
    }
    if (!snapshot && (!(store.hasData || store.mapReady) || !requiresRenderBuild(confirmed, target))) {
      settings.configure(target)
      if (store.hasData || store.mapReady) settings.refreshLive()
      const persistence = settings.commit(target)
      pending = undefined
      store.settingsPhase = 'idle'
      store.settingsSaveWarning = persistence === 'warning'
      return { status: 'applied', mode: 'live', persistence }
    }

    if (activeBuild) {
      store.settingsPhase = 'queued'
      // Revoke ownership before waking the old waiter; only the latest target may restart.
      sessionEpoch++
      sessionGen++
      assetRequests?.abort()
      stopWaiting?.()
      await activeBuild
      if (pending !== target || deps.destroyed()) return { status: 'superseded' }
    }
    const build = rebuildSettings(target)
    activeBuild = build
    try { return await build } finally { if (activeBuild === build) activeBuild = undefined }
  }

  async function rebuildSettings(target: RenderTarget): Promise<ApplyResult> {
    const settings = deps.settings
    const epoch = ++sessionEpoch
    stopTimer()
    const signal = renewAssetRequests()
    if (replaySource?.file) replayLab?.beginSettingsBuild(replaySource.file as File, signal, epoch)
    store.settingsPhase = 'building'
    store.settingsError = ''
    const current = () => epoch === sessionEpoch && !deps.destroyed()
    let cancelWait: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      snapshot ??= settings.capture()
      settings.freeze()
      deps.teardownSession(true)
      settings.disposeCore()
      settings.configure(target)
      if (replaySource && settings.recorderPending()) deps.loadRecorderCamera(replaySource, epoch)
      buildProgressAt = performance.now()
      const deadline = new Promise<never>((_, reject) => {
        cancelWait = () => reject(new Error('Session replaced'))
        stopWaiting = cancelWait
        const armBuildWatchdog = (waitMs: number) => {
          timer = setTimeout(() => {
            const idleMs = performance.now() - buildProgressAt
            if (idleMs < stallBudgetMs) { armBuildWatchdog(stallBudgetMs - idleMs); return }
            const detail = diagnostics.formatTimeoutDetail(store.loadStage, idleMs)
            deps.perf()?.event({ stage: 'render-settings.timeout', status: 'error', detail, ...diagnostics.snapshot() })
            reject(new Error(detail))
          }, waitMs)
        }
        armBuildWatchdog(stallBudgetMs)
      })
      deps.perf()?.event({ stage: 'render-settings.build', status: 'start' })
      const ready = await Promise.race([runRenderBuild(signal, () => startPlayback(epoch, true)), deadline])
      if (!ready || !current() || pending !== target) return { status: 'superseded' }
      setStage('first-frame')
      snapshot.restore()
      return finishSettings()
    } catch (error) {
      return current() && pending === target ? failSettings(error) : { status: 'superseded' }
    } finally {
      if (stopWaiting === cancelWait) stopWaiting = undefined
      clearTimeout(timer)
    }
  }

  function discardLoadingSettings() {
    if (!store.loading || pendingLoadEpoch !== sessionEpoch) return
    pending = undefined
    store.settingsPhase = 'idle'
  }

  async function settleLoad() {
    store.loading = false
    if (!pending) return
    if (store.err) cancelSettings()
    else await applySettings({}, true)
  }

  async function loadSession(mode: 'replay' | 'map', source?: LoadSource, map?: LoadMapOnlyOptions) {
    // Only a rebuild already in progress may pass its preferences to the next replay.
    const previous = mode === 'replay' && Boolean(snapshot || activeBuild) ? pending : undefined
    const confirmed = previous && deps.settings.confirmed()
    cancelSettings()
    replaySource = source
    releaseOwner();
    if (previous && confirmed) {
      pending = deps.settings.resolve(changedRenderSettings(previous, confirmed))
      store.settingsPhase = 'loading'
    }
    const epoch = sessionEpoch;
    const perf = deps.perf();
    if (perf) {
      perf.interrupt(mode === 'map' ? 'map-change' : 'file-change');
      perf.beginSession();
      perf.setIdentity({ sessionMode: mode, mapId: map?.mapId ?? null, replayDigest: null });
      perfLoadingStart = performance.now();
      perfLoadingEpoch = perf.epoch;
    }
    // 直接重试或重复 loadData 同样立即释放上一场，避免等待解析时继续渲染旧数据。
    deps.teardownSession();
    if (store.playing) deps.setPlaying(false);
    deps.clearCanonicalClock();
    SESSION_MODE = mode;
    store.hasData = false;
    store.mapReady = false;
    store.err = '';
    store.loadError = null;
    store.assetIssues = [];
    store.assetDegraded = false;
    store.loading = true;
    const ctrl = new AbortController();
    owner = ctrl;
    const signal = ctrl.signal;
    if (source?.file) replayLab?.beginLoad(source.file as File, signal, epoch);
    bindLoadDiagnostics(signal, diagnostics);
    workspaceDiagnostics = source?.session?.diagnostics;
    if (source?.signal) {
      const external = source.signal;
      const cancel = () => { if (owner === ctrl) finishError(new DOMException('Cancelled', 'AbortError')); };
      external.addEventListener('abort', cancel, { once: true });
      detachSource = () => external.removeEventListener('abort', cancel);
      if (external.aborted) { cancel(); return; }
    }
    const current = () => epoch === sessionEpoch && !deps.destroyed();
    let onAbort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(new DOMException('Cancelled', 'AbortError'));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    let stopReadingWatch: (() => void) | undefined;
    async function prepare() {
      if (source) {
        setStage('replay-read');
        const diagnosticEpoch = perf?.epoch;
        const observer: SessionPerfObserver | undefined = perf || replayLab ? event => {
          if (!current()) return;
          replayLab?.reportParse(signal, event.stage, event.durationMs, event.status, event.digest);
          if (!perf || diagnosticEpoch !== perf.epoch) return;
          if (event.stage === 'replay.identity' && event.digest) perf.setIdentity({ replayDigest: event.digest });
          perf.event({ stage: event.stage, durationMs: event.durationMs ?? null,
            status: event.status ?? null, digest: event.digest ?? null }, diagnosticEpoch);
        } : undefined;
        const file = source.file as File;
        const playbackSession = source.session?.getState(file) ?? null;
        const onRead = () => {
          if (current() && store.loadStage === 'replay-read') setStage('replay-parse');
        };
        // 共享在途解析也可能已越过文件读取。只在等待本次结果期间订阅稳定的 state。
        if (playbackSession) stopReadingWatch = watch(() => playbackSession.sceneBytesRead,
          read => { if (read) onRead(); }, { immediate: true, flush: 'sync' });
        const data = source.session
          ? await source.session.loadScene(file, { observer, signal })
          : await loadPlaybackData({ ...source, signal, observer, onRead });
        stopReadingWatch?.();
        if (!current()) return;
        if (perf && diagnosticEpoch === perf.epoch) {
          perf.setIdentity({ mapId: data.meta.map_id ?? null });
          if (playbackSession?.replayDigest) perf.setIdentity({ replayDigest: playbackSession.replayDigest });
        }
        deps.publishSessionData(data, playbackSession);
        deps.loadRecorderCamera({ ...source, signal }, epoch);
      } else if (map) {
        deps.publishMapOnlyData(map.mapId, map.mapName ?? '');
      }
      if (!await startPlayback(epoch) || !current()) return;
      store.hasData = mode === 'replay';
      store.mapReady = mode === 'map';
      readyEpoch = epoch;
      setStage('first-frame');
      deps.invalidate();
    }
    try {
      await Promise.race([prepare(), cancelled]);
    } catch (e) {
      if (current()) finishError(e);
    } finally {
      stopReadingWatch?.();
      signal.removeEventListener('abort', onAbort);
      if (current()) await settleLoad();
    }
  }

  function startPlayback(epoch: number, restoring = false) {
    return buildSessionWorld(deps, {
      mode: SESSION_MODE, restoring, replaceLostContext: !contextAvailable,
      signal: assetSignal(), perfLoadingEpoch,
      current: () => epoch === sessionEpoch && !deps.destroyed(),
      setStage, progress: () => { const ts = performance.now(); latestProgressAt = ts; buildProgressAt = ts; diagnostics.touch(); },
    });
  }

  function invalidateLoadingTokens() {
    releaseOwner()
    cancelSettings()
    setStage('cancelled')
    store.loadError = null
    replaySource = undefined
  }

  return {
    loadData: (source: LoadSource) => loadSession('replay', source),
    applySettings,
    discardLoadingSettings,
    pendingSettings: () => pending,
    assetSignal,
    retrySettings: (): Promise<ApplyResult> => store.settingsPhase === 'failed'
      ? applySettings({}, true) : Promise.resolve({ status: 'noop' }),
    resumeSettings: () => store.settingsPhase === 'inactive' && finishSettings(),
    loadMapOnly: (map: LoadMapOnlyOptions) => loadSession('map', undefined, map),
    startPlayback,
    bumpSessionGen() { sessionGen++; },
    invalidateLoadingTokens,
    invalidateForDestroy: invalidateLoadingTokens,

    sessionGen: () => sessionGen,
    sessionEpoch: () => sessionEpoch,
    sessionMode: () => SESSION_MODE,
    setSessionMode(mode: 'replay' | 'map') { SESSION_MODE = mode; },
    setHostActive(active: boolean) { updateRenderActivity(active, contextAvailable); },
    setContextAvailable(available: boolean) { updateRenderActivity(hostActive, available); },
    workspaceDiagnostics: () => workspaceDiagnostics?.() ?? null,
    tryMarkFirstReadyFrame(now: number) {
      if (readyEpoch !== sessionEpoch || store.loadStage !== 'first-frame' || !hostActive || !contextAvailable) return;
      markSubmittedFrame(now);
    },
    handleFirstRenderError(error: unknown) {
      if (store.loadStage !== 'first-frame') return false;
      finishError(error);
      return true;
    },
    isReadySession: () => readyEpoch === sessionEpoch,
    clearReadySession() { readyEpoch = null; },
  };
}
