import type * as THREE from 'three'
import type { LabelsOverlay } from './labelsRuntime.js'
import type { RecorderReticleLike } from './cameraRuntimeTypes.js'
import type { createSceneCore } from './renderer.js'
import type { AgentPlaybackFacet } from '../../api/agent-replay-facets.js'
import { QUALITY_PRESETS, type QualityKey } from './quality.js'
import { resolveQualityKey } from './preferences.js'
import type { PerfStageMap } from './perfStages.js'
import type { RenderSettingsPatch, RenderTarget, ApplyResult } from './renderSettings.js'
import type { SessionLifecycleDeps, createSessionLifecycle } from './sessionLifecycle.js'
import type { RuntimeVehicle } from './vehicleRuntime.js'
import type { PickReporterCtx } from './pickReport.js'
import type { createPlaybackStore } from '../playbackStore.ts'
import type { useSceneAnnotations } from '../../composables/useSceneAnnotations.ts'

type AnnotationApi = ReturnType<typeof useSceneAnnotations>

export interface SceneHostOptions {
  restoreSeek?: () => { sec: number; speed?: number; playing?: boolean; commit(): void } | undefined
  container: HTMLElement
  store: ReturnType<typeof createPlaybackStore>
  labelOverlay?: LabelsOverlay | null
  onVehicleSelect?: (eid: number | null, event: MouseEvent | null) => void
  onAnnotationCommit?: AnnotationApi['commitAnnotationFromScene']
  onAnnotationErase?: AnnotationApi['eraseFromScene']
  recorderReticle?: RecorderReticleLike | null
  stageReloadReplay?: ((contactShadows?: boolean, isCurrent?: () => boolean) => Promise<void>) | null
}

export type PlaybackOptions = Omit<SceneHostOptions, 'container' | 'store' | 'labelOverlay'> & {
  contactShadowOverride?: boolean
}

type Core = ReturnType<typeof createSceneCore>
// 地图预览只发布场景共有的字段。回放帧使用经过校验的 facet。
type SceneData = Pick<AgentPlaybackFacet, 'vehicles' | 'shots' | 'periods'>
  & Partial<Omit<AgentPlaybackFacet, 'meta' | 'vehicles' | 'shots' | 'periods'>>
  & { meta: Pick<AgentPlaybackFacet['meta'], 'map_id' | 'map_name' | 't_start' | 'friendly_team' | 'duration'>
    & Partial<AgentPlaybackFacet['meta']> }
type BattleClock = { startRaw: number; durationSec?: number | null }

class PlaybackState {
  DATA: SceneData | null = null
  VIS_BY_EID = new Map<number, number[]>()
  POSE_GRID = { tStart: 0, samples: 0 }
  T = 0
  PLAYING = false
  SPEED = 1
  START = 0
  END = 0
  sceneClock: BattleClock | null = null
  canonicalClock: BattleClock | null = null
  renderer: Core['renderer'] | null = null
  scene?: Core['scene']
  camera?: Core['camera']
  controls?: Core['controls']
  clock?: Core['clock']
  raycaster?: Core['raycaster']
  hemiLight: Core['hemiLight'] | null = null
  sunLight: Core['sunLight'] | null = null
  sizeObserver: Core['sizeObserver'] | null = null
  resizeScheduler: Core['resizeScheduler'] | null = null
  dynResCtl: Core['dynResCtl'] | null = null
  rendererCaps: Core['rendererCaps'] | null = null
  detachContextEvents?: () => void
  destroyed = false
  MAP_BASES_KIND: 'supremacy' | 'assault' | null = null
  MAP_SPAWN_POINTS: import('./spawns.js').MapSpawnPoint[] | null = null
  rafId = 0
  paused = false
  viewPaused = false
  LOGDEPTH = false
  DYNRES = true
  ARMOR_HIGHLIGHT = false
  CONTACT_SHADOWS_PREF = false
  followAnchor: THREE.Vector3 | null | undefined = null
  frameDirty = true
  lastRenderAt = 0
  fpsIdle = false
  winnerShown = false
  hudWrittenMs = -Infinity
  markersIdentitySnapshot: string | null = null
  pickDownAt: { x: number; y: number } | null = null
  perfStages?: PerfStageMap
  perfAddStage?: (key: string, ms: number, count?: number) => void
}

export function createSceneHost({
  container,
  store,
  labelOverlay,
  onVehicleSelect,
  onAnnotationCommit,
  onAnnotationErase,
  recorderReticle,
  stageReloadReplay = null,
  restoreSeek,
}: SceneHostOptions) {
  const QKEY = resolveQualityKey()
  return Object.assign(new PlaybackState(), {
    QKEY, Q: QUALITY_PRESETS[QKEY],
    container,
    store,
    labelOverlay,
    onVehicleSelect,
    onAnnotationCommit,
    onAnnotationErase,
    recorderReticle,
    stageReloadReplay,
    restoreSeek,
  })
}

export type SceneState = ReturnType<typeof createSceneHost>

export interface PlaybackHost extends SceneState, Required<Pick<SessionLifecycleDeps,
  | 'publishSessionData' | 'publishMapOnlyData' | 'prepareSessionCamera' | 'prepareResolvers'
  | 'resetSessionCursors' | 'teardownSession' | 'battleRange' | 'tick' | 'prewarmShaders'
  | 'setPlaying' | 'buildBases' | 'buildSpawns' | 'clampCameraTarget' | 'invalidate'
  | 'requestWaterReflectionRefresh'>> {
  DEBUG: boolean
  PICK_DEBUG: boolean
  tmpV: THREE.Vector3
  tmpDir: THREE.Vector3
  FOLLOW_SNAP_DIST: number
  FOLLOW_MIN_HEIGHT: number
  HUD_INTERVAL_MS: number
  setQuality(key: QualityKey): Promise<ApplyResult>
  applyRenderSettings(patch: RenderSettingsPatch): Promise<ApplyResult>
  applyGlbGate(): void
  idxOf(t: number): number
  hpAt(v: RuntimeVehicle, t: number): number
  visibleAt(v: RuntimeVehicle, t: number): boolean
  confirmedSettings(): RenderTarget
  configureRenderer(target: RenderTarget): void
  syncSunShadow(): void
  resolveSettings: SessionLifecycleDeps['settings']['resolve']
  commitSettings: SessionLifecycleDeps['settings']['commit']
  applyQualityFeatures(): void
  animate(): void
  writeHud(force?: boolean): void
  setPaused(paused: boolean): void
  setBattleClock(clock: BattleClock | null): void
  rebuildMarkersWithIdentitySnapshot(): void
  seekTo(time: number): void
  setSpeed(speed: number): void
  disposeCore(): void
  ensureRenderer(replaceLostContext?: boolean): void
  getViewportSize(): { x: number; y: number }
  initScene(): void
  onResize(): void
  cancelWaterReflectionRefresh?(): void
  reportPick(event: PointerEvent): void
  teamColor(v: RuntimeVehicle): number
  clearBases(): void
  regroundBases(): void
  updateBases(): void
  clearSpawns(): void
  regroundSpawns(): void
  refreshSpawnColors(): void
  applyCameraClamp(): void
  terrainHeightForCameraClamp(x: number, z: number): number | null
  clampOrbitCameraToTerrain(): boolean
  pickCtx(): PickReporterCtx
  session: ReturnType<typeof createSessionLifecycle>
  contactShadowCtl: ReturnType<typeof import('./contactShadowControl.js').createContactShadowControl>
  vehicleLife: ReturnType<typeof import('./vehicleLife.js').createVehicleLife>
  replacedAt: ReturnType<typeof import('./identity.js').makeReplacedAt>
  mapParticleDepth: ReturnType<typeof import('../particleDepth.js').createParticleDepth>
  frameMeter: ReturnType<typeof import('../frameMeter.js').createFrameMeter>
  perfProbe: ReturnType<typeof import('./perfProbe.js').createPerfProbe>
  pickReporter: ReturnType<typeof import('./pickReport.js').createPickReporter>
  mapWorld: ReturnType<typeof import('./mapWorld.js').createMapWorld>
  waterReflection: ReturnType<typeof import('./waterReflectionRuntime.js').createWaterReflectionRuntime>
  vehicles: ReturnType<typeof import('./vehicleRuntime.js').createVehicleRuntime>
  battleMarkers: ReturnType<typeof import('./battleMarkerHost.js').createBattleMarkerHost>
  tread: ReturnType<typeof import('./treadRuntime.js').createTreadRuntime>
  battle: ReturnType<typeof import('./battleRuntime.js').createBattleRuntime>
  annotationScene: ReturnType<typeof import('./annotationScene.js').createAnnotationScene>
  labels: ReturnType<typeof import('./labelsRuntime.js').createLabelsRuntime>
  bases: ReturnType<typeof import('./bases.js').createBaseMarkers>
  spawnMarkers: ReturnType<typeof import('./spawns.js').createSpawnMarkers>
  cameraTerrainClamp: ReturnType<typeof import('./cameraTerrainClamp.js').createCameraTerrainClamp>
  cameraRuntime: ReturnType<typeof import('./cameraRuntime.js').createCameraRuntime>
  sceneLifeAt: PlaybackHost['vehicleLife']['sceneLifeAt']
  deathAt: PlaybackHost['vehicleLife']['deathAt']
  deathTimesOf: PlaybackHost['vehicleLife']['deathTimesOf']
  PERF: PlaybackHost['perfProbe']['PERF']
  perf: PlaybackHost['perfProbe']['perf']
  gpu: PlaybackHost['perfProbe']['gpu']
}

export function requireSceneValue<T>(value: T | null | undefined, name: string): T {
  if (value == null) throw new Error('[playback] unavailable ' + name)
  return value
}
