import { watch } from 'vue'
import type { useReplayWorkspace } from '../../composables/useReplayWorkspace'
import { loadPlaybackData, resolveMapKey } from '../replaySource.js'
import type { SceneLoadStage, SceneLoadError } from '../playbackStore'
import { createPerf } from './perf.ts'

type PerfHandle = ReturnType<typeof createPerf>
import type { AgentAoiPresence } from '../../api/agent-replay-facets.js'

export interface SessionPlaybackData {
  meta: { map_id?: number | null; map_name?: string | null; t_start?: number; friendly_team?: number | null; duration?: number | null; samples?: number }
  visibility?: readonly AgentAoiPresence[] | null
  vehicles: unknown[]
  shots: unknown[]
  periods: unknown[]
  destructible_events?: unknown[]
}

export interface SessionStore {
  playing: boolean
  hasData: boolean
  mapReady: boolean
  err: string
  loading: boolean
  loadStage: SceneLoadStage
  loadError: SceneLoadError | null
  assetDegraded: boolean
  assetIssues: unknown[]
  assetStage: boolean
  assetProgress: number | null
  playbackSession: unknown
  mapName: string
  startTime: number
  duration: number
}

export interface LoadSource {
  kind?: 'local'
  signal?: AbortSignal
  file?: Blob & { name?: string; lastModified?: number }
  session?: ReturnType<typeof useReplayWorkspace>['playbackSession'] | null
}

export interface SessionPerfObserver {
  (event: { stage: string; durationMs?: number | null; status?: string | null; digest?: string | null }): void
}

export interface LoadMapOnlyOptions {
  mapId: number
  mapName?: string
}

export interface SessionLifecycleDeps {
  store: SessionStore
  destroyed(): boolean
  perf(): PerfHandle | null
  teardownSession(): void
  publishSessionData(data: SessionPlaybackData, playbackSession: unknown): void
  publishMapOnlyData(mapId: number, mapName: string): void
  ensureRenderer(replaceLostContext: boolean): void
  battleRange(): [number, number]
  publishSceneClock(): void
  clearCanonicalClock(): void
  prepareSessionCamera(): void
  setMapKey(key: string | null): void
  getGlbOn(): boolean
  buildWorld(): void
  setCam(mode: string): void
  clampCameraTarget(): void
  constrainFreeCameraAltitude(): void
  loadMapImage(signal?: AbortSignal, onProgress?: (stage: 'map-assets' | 'texture-decode' | 'scenery-build') => void): Promise<void>
  buildBases(): void
  buildSpawns(): void
  buildVehicles(): void
  setupContactShadows(): void
  applyGlbToggle(on: boolean, signal?: AbortSignal, onProgress?: () => void): Promise<void>
  buildRoster(): void
  buildMarkers?(): void
  prepareResolvers(): void
  prewarmShaders(): void
  setPlaying(playing: boolean): void
  tick(): void
  writeHud(force: boolean): void
  invalidate(): void
  requestWaterReflectionRefresh?(): void
  loadRecorderCamera(source: LoadSource, epoch: number): void
  transients: { rebuildSources(): void; rewindBursts(t: number): void }
  setClockRange(start: number, end: number): void
  setTime(t: number): void
  debug: boolean
  exposeVehicles(): void
  data(): SessionPlaybackData
  topViewOnLoad(): boolean
  cam(): string
  forceGlb(): boolean
  resetSessionCursors(): void
}

export function createSessionLifecycle(deps: SessionLifecycleDeps) {
  const store = deps.store
  let sessionGen = 0;
  let sessionEpoch = 0;
  let SESSION_MODE: 'replay' | 'map' = 'replay';
  let workspaceDiagnostics: (() => unknown) | undefined;
  let owner: AbortController | null = null;
  let detachSource: (() => void) | undefined;
  let perfLoadingStart = 0, perfLoadingEpoch = 0, readyEpoch: number | null = null;

  // 延用本地解析 watchdog 的 120s 容错预算；地图阶段持续有进展时续期。
  const stallBudgetMs = 120_000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let latestProgressAt = 0;
  let timerStart = 0, remaining = stallBudgetMs;
  let hostActive = true, contextAvailable = true;

  function stopTimer() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function armTimer() {
    stopTimer();
    if (store.loadStage === 'first-frame' && !hostActive) return;
    const epoch = sessionEpoch;
    timerStart = performance.now();
    timer = setTimeout(() => {
      if (epoch !== sessionEpoch || deps.destroyed()) return;
      if (store.assetStage) {
        const idleMs = performance.now() - latestProgressAt;
        if (idleMs < stallBudgetMs) {
          remaining = stallBudgetMs - idleMs;
          armTimer();
          return;
        }
      }
      const reason = store.loadStage === 'first-frame' && !contextAvailable ? 'WEBGL_CONTEXT_LOST' : 'LOAD_TIMEOUT';
      finishError(new DOMException(reason, 'TimeoutError'), reason);
    }, remaining);
  }

  function setStage(stage: SceneLoadStage) {
    stopTimer();
    store.loadStage = stage;
    store.assetProgress = null;
    store.assetStage = stage === 'map-assets' || stage === 'texture-decode' || stage === 'scenery-build' || stage === 'vehicle-models';
    deps.perf()?.event({ stage: 'load.' + stage, status: 'entered' }, perfLoadingEpoch);
    if (stage === 'replay-read' || stage === 'map-resolve' || store.assetStage || stage === 'first-frame') {
      remaining = stallBudgetMs;
      latestProgressAt = performance.now();
      armTimer();
    }
  }

  function updateRenderActivity(active: boolean, context: boolean) {
    if (hostActive === active && contextAvailable === context) return;
    hostActive = active;
    contextAvailable = context;
    if (store.loadStage !== 'first-frame') return;
    if (timer !== null) remaining = Math.max(0, remaining - (performance.now() - timerStart));
    armTimer();
    if (active && context) deps.invalidate();
  }

  function releaseOwner() {
    ++sessionEpoch;
    readyEpoch = null;
    stopTimer();
    detachSource?.();
    detachSource = undefined;
    owner?.abort();
    owner = null;
    workspaceDiagnostics = undefined;
  }

  function finishError(error: unknown, codeOverride?: SceneLoadError['code']) {
    const e = error as { name?: string; message?: string } | null;
    const stage = store.loadStage, epoch = sessionEpoch;
    const wasReplay = SESSION_MODE === 'replay';
    releaseOwner();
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

  async function loadSession(mode: 'replay' | 'map', source?: LoadSource, map?: LoadMapOnlyOptions) {
    releaseOwner();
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
    workspaceDiagnostics = source?.session?.diagnostics;
    if (source?.signal) {
      const external = source.signal;
      const cancel = () => { if (epoch === sessionEpoch) finishError(new DOMException('Cancelled', 'AbortError')); };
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
        const observer: SessionPerfObserver | undefined = perf ? event => {
          if (!current() || diagnosticEpoch !== perf.epoch) return;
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
      if (current()) store.loading = false;
    }
  }

  /**
   * 进入场景：等待运行所需全部资产（地图/地形/地表/场景 GLB 按画质档）后落成会话。
   *
   * 本函数内部有多个 await；`epoch` 是本会话的身份令牌，**每个 await 之后与最终就绪态之前
   * 都必须复核**。否则被取代的会话会在资产加载返回后继续走完
   * buildVehicles / buildRoster / setPlaying / tick / writeHud，把旧会话复活到新会话身上。
   *
   * @param epoch loadData 提交数据后领取的会话身份（见 loadData 注释）
   * @returns {boolean} true = 本会话仍是当前会话，可以落成就绪态；false = 已过期，调用方必须放弃
   */
  async function startPlayback(epoch: number): Promise<boolean> {
    const current = () => epoch === sessionEpoch && !deps.destroyed();
    if (!current()) return false;
    setStage('map-resolve');
    deps.ensureRenderer(!contextAvailable);
    const dataAtStart = deps.data();
    store.mapName = dataAtStart.meta.map_name || ('map_' + dataAtStart.meta.map_id);
    {
      const perf = deps.perf();
      const data = deps.data();
      const mid0 = data.meta.map_id || 0;
      const mq0 = mid0 ? ('id=' + mid0) : ('name=' + encodeURIComponent(data.meta.map_name || ''));
      const perfMapResolveAt = perf ? performance.now() : 0;
      const resolvedKey = await resolveMapKey(mq0).catch(() => null);
      if (perf && current()) perf.event({ stage: 'map-resolution', durationMs: performance.now() - perfMapResolveAt }, perfLoadingEpoch);
      if (!current()) return false;
      deps.setMapKey(resolvedKey);
    }
    deps.prepareSessionCamera();
    deps.buildWorld();
    if (deps.topViewOnLoad() || deps.cam() === 'top') deps.setCam('top');
    else if (deps.cam() === 'free') { deps.clampCameraTarget(); deps.constrainFreeCameraAltitude(); }
    setStage('map-assets');
    const perf = deps.perf();
    const perfMapAt = perf ? performance.now() : 0;
    try {
      await deps.loadMapImage(owner?.signal, (stage) => {
        if (!current()) return;
        if (store.loadStage !== stage) setStage(stage);
        latestProgressAt = performance.now();
      });
    } catch (e) {
      if (!current()) return false;
      store.assetDegraded = true;
      store.assetIssues.push({ key: 'map', status: 'failed', detail: String(e).slice(0, 240) });
      console.warn('地图资产加载失败（回退网格）:', e);
    }
    if (perf && current()) perf.event({ stage: 'map-assets-aggregate', durationMs: performance.now() - perfMapAt }, perfLoadingEpoch);
    if (!current()) return false;
    if (SESSION_MODE === 'map') {
      if (perf) { perf.event({ stage: 'vehicle-construction', status: 'skipped' }, perfLoadingEpoch); perf.event({ stage: 'glb-wait', status: 'skipped' }, perfLoadingEpoch); perf.event({ stage: 'shader-prewarm', status: 'skipped' }, perfLoadingEpoch); }
      deps.buildBases();
      deps.buildSpawns();
      deps.requestWaterReflectionRefresh?.();
      deps.invalidate();
      return true;
    }
    const perfVehiclesAt = perf ? performance.now() : 0;
    deps.buildVehicles();
    deps.setupContactShadows();
    if (perf && current()) perf.event({ stage: 'vehicle-construction', durationMs: performance.now() - perfVehiclesAt }, perfLoadingEpoch);
    const perfGlbAt = perf ? performance.now() : 0;
    if (deps.getGlbOn()) {
      const required = deps.forceGlb();
      if (required) setStage('vehicle-models');
      const attach = deps.applyGlbToggle(true, required ? owner?.signal : undefined, () => {
        if (current() && store.loadStage === 'vehicle-models') latestProgressAt = performance.now();
      });
      if (required) {
        await attach;
        if (!current()) return false;
      } else {
        void attach.catch((error: unknown) => {
          if (!current()) return;
          store.assetDegraded = true;
          store.assetIssues.push({ key: 'vehicle', status: 'failed', detail: String(error).slice(0, 240) });
          if (store.loadStage === 'ready') setStage('degraded');
        });
      }
    }
    if (perf && current()) perf.event({ stage: 'glb-wait', durationMs: deps.getGlbOn() && deps.forceGlb() ? performance.now() - perfGlbAt : null, status: !deps.getGlbOn() ? 'skipped' : deps.forceGlb() ? 'complete' : 'background-pending' }, perfLoadingEpoch);
    deps.buildRoster();
    deps.buildMarkers?.();
    deps.prepareResolvers();
    deps.transients.rebuildSources();
    deps.buildBases();
    deps.publishSceneClock();
    const [start, end] = deps.battleRange();
    deps.setClockRange(start, end);
    const t = start;
    deps.setTime(t);
    deps.transients.rewindBursts(t);
    deps.resetSessionCursors();
    if (deps.debug) deps.exposeVehicles();
    const perfWarmAt = perf ? performance.now() : 0;
    setStage('shader-prepare');
    deps.prewarmShaders();
    if (perf && current()) perf.event({ stage: 'shader-prewarm', durationMs: performance.now() - perfWarmAt }, perfLoadingEpoch);
    store.startTime = start;
    store.duration = end;
    if (!current()) return false;
    deps.setPlaying(true);
    deps.tick();
    deps.writeHud(true);
    deps.requestWaterReflectionRefresh?.();
    deps.invalidate();
    return true;
  }

  return {
    loadData: (source: LoadSource) => loadSession('replay', source),
    loadMapOnly: (map: LoadMapOnlyOptions) => loadSession('map', undefined, map),
    startPlayback,
    bumpSessionGen() { sessionGen++; },
    invalidateLoadingTokens() { releaseOwner(); setStage('cancelled'); store.loadError = null; },
    invalidateForDestroy() { releaseOwner(); setStage('cancelled'); store.loadError = null; },
    sessionGen: () => sessionGen,
    sessionEpoch: () => sessionEpoch,
    sessionMode: () => SESSION_MODE,
    setSessionMode(mode: 'replay' | 'map') { SESSION_MODE = mode; },
    setHostActive(active: boolean) { updateRenderActivity(active, contextAvailable); },
    setContextAvailable(available: boolean) { updateRenderActivity(hostActive, available); },
    workspaceDiagnostics: () => workspaceDiagnostics?.() ?? null,
    tryMarkFirstReadyFrame(now: number) {
      if (readyEpoch !== sessionEpoch || store.loadStage !== 'first-frame' || !hostActive || !contextAvailable) return;
      const perf = deps.perf();
      if (perf && perfLoadingEpoch === perf.epoch) perf.event({ stage: 'firstReadyFrameSubmittedMs', durationMs: now - perfLoadingStart }, perfLoadingEpoch);
      setStage(store.assetDegraded ? 'degraded' : 'ready');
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
