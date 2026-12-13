import type { AgentAoiPresence } from '../../api/agent-replay-facets.js'
import type {
  AgentConsumableEvent, AgentModuleCrewState, AgentModuleDamageEvent,
  AgentModuleRepairEvent, AgentModuleRepairProgress,
} from '../../api/agent-facets/playbackTypes.js'
import type { SceneLoadStage } from '../playbackStore'
import { resolveMapKey } from '../replaySource.js'
import { getLoadDiagnostics } from './loadDiagnostics.js'
import { replayLab } from '../../testing/bridge.js'
import type { createPerf } from './perf'

export interface SessionPlaybackData {
  meta: { map_id?: number | null; map_name?: string | null; t_start?: number; friendly_team?: number | null; duration?: number | null; samples?: number }
  visibility?: readonly AgentAoiPresence[] | null
  vehicles: unknown[]
  shots: unknown[]
  periods: unknown[]
  destructible_events?: unknown[]
  module_crew_states?: AgentModuleCrewState[] | null
  module_damage_events?: AgentModuleDamageEvent[] | null
  module_repair_events?: AgentModuleRepairEvent[] | null
  module_repair_progress?: AgentModuleRepairProgress[] | null
  track_repair_events?: AgentModuleRepairEvent[] | null
  track_repair_progress?: AgentModuleRepairProgress[] | null
  consumables?: AgentConsumableEvent[] | null
}

export interface SessionWorldStore {
  loadStage: SceneLoadStage
  assetDegraded: boolean
  assetIssues: unknown[]
  mapName: string
  startTime: number
  duration: number
}

export interface SessionWorldDeps {
  store: SessionWorldStore
  perf(): ReturnType<typeof createPerf> | null
  ensureRenderer(replaceLostContext: boolean): void
  battleRange(): [number, number]
  publishSceneClock(): void
  prepareSessionCamera(): void
  setMapKey(key: string | null): void
  getGlbOn(): boolean
  buildWorld(): void
  setCam(mode: string): void
  clampCameraTarget(): void
  constrainFreeCameraAltitude(): void
  loadMapImage(signal?: AbortSignal, onProgress?: (stage?: 'map-assets' | 'texture-decode' | 'scenery-build') => void): Promise<void>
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

interface WorldBuild {
  mode: 'replay' | 'map'
  restoring: boolean
  replaceLostContext: boolean
  signal?: AbortSignal
  perfLoadingEpoch: number
  current(): boolean
  setStage(stage: SceneLoadStage): void
  progress(): void
}

// A superseded build must stop before publishing assets, playback state or camera changes.
export async function buildSessionWorld(deps: SessionWorldDeps, build: WorldBuild): Promise<boolean> {
  const { store } = deps
  const { current, restoring, setStage, perfLoadingEpoch } = build
  const diag = getLoadDiagnostics(build.signal)
  if (!current()) return false;
  setStage('map-resolve');
  diag?.setSubstage('map-resolve');
  deps.ensureRenderer(build.replaceLostContext);
  const dataAtStart = deps.data();
  store.mapName = dataAtStart.meta.map_name || ('map_' + dataAtStart.meta.map_id);
  const perf = replayLab?.loadTimings(build.signal, deps.perf()) ?? deps.perf();
  {
    const mid0 = dataAtStart.meta.map_id || 0;
    const mq0 = mid0 ? ('id=' + mid0) : ('name=' + encodeURIComponent(dataAtStart.meta.map_name || ''));
    const perfMapResolveAt = perf ? performance.now() : 0;
    const resolvedKey = await resolveMapKey(mq0, build.signal).catch(() => null);
    if (perf && current()) perf.event({ stage: 'map-resolution', durationMs: performance.now() - perfMapResolveAt }, perfLoadingEpoch);
    if (!current()) return false;
    deps.setMapKey(resolvedKey);
  }
  if (!restoring) deps.prepareSessionCamera();
  deps.buildWorld();
  if (!restoring && (deps.topViewOnLoad() || deps.cam() === 'top')) deps.setCam('top');
  else if (!restoring && deps.cam() === 'free') { deps.clampCameraTarget(); deps.constrainFreeCameraAltitude(); }
  setStage('map-assets');
  diag?.setSubstage('map-assets');
  const perfMapAt = perf ? performance.now() : 0;
  try {
    await deps.loadMapImage(build.signal, (stage) => {
      if (!current()) return;
      if (stage && store.loadStage !== stage) setStage(stage);
      build.progress();
    });
  } catch (e) {
    if (!current()) return false;
    store.assetDegraded = true;
    store.assetIssues.push({ key: 'map', status: 'failed', detail: String(e).slice(0, 240) });
    console.warn('地图资产加载失败（回退网格）:', e);
  }
  if (perf && current()) perf.event({ stage: 'map-assets-aggregate', durationMs: performance.now() - perfMapAt }, perfLoadingEpoch);
  if (!current()) return false;
  if (build.mode === 'map') {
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
    if (required) { setStage('vehicle-models'); diag?.setSubstage('vehicle-models'); }
    const attach = deps.applyGlbToggle(true, required ? build.signal : undefined, () => {
      if (current() && store.loadStage === 'vehicle-models') build.progress();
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
  if (restoring) {
    if (deps.debug) deps.exposeVehicles()
    deps.prewarmShaders()
    return current()
  }
  const t = start;
  deps.setTime(t);
  deps.transients.rewindBursts(t);
  deps.resetSessionCursors();
  if (deps.debug) deps.exposeVehicles();
  const perfWarmAt = perf ? performance.now() : 0;
  setStage('shader-prepare');
  diag?.setSubstage('shader-prepare');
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
