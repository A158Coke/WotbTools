import type { SettingsPhase } from './playback/renderSettings'
import { reactive } from 'vue'
import type { WorkspacePlayback } from '../composables/useReplayWorkspace'
import type { RosterRow, RosterRuntime } from './rosterState'

export type SceneLoadStage = 'idle' | 'replay-read' | 'replay-parse' | 'map-resolve' | 'map-assets' | 'texture-decode' | 'scenery-build' | 'vehicle-models'
  | 'shader-prepare' | 'first-frame' | 'ready' | 'degraded' | 'failed' | 'cancelled'

export interface SceneAssetIssue { key: string; status: string; detail: string }

export interface SceneLoadError {
  code: 'WEBGL_CONTEXT_LOST' | 'LOAD_TIMEOUT' | 'REPLAY_PARSE_FAILED' | 'SCENE_LOAD_FAILED'
  stage: SceneLoadStage
  sessionEpoch: number
  detail: string
}

export function sceneStageMessage(stage: SceneLoadStage): string {
  switch (stage) {
    case 'replay-read': return 'agentReplay.reading_replay'
    case 'map-resolve': return 'agentReplay.resolving_map'
    case 'map-assets': return 'agentReplay.loading_assets'
    case 'texture-decode': return 'agentReplay.decoding_textures'
    case 'scenery-build': return 'agentReplay.building_scenery'
    case 'vehicle-models': return 'agentReplay.preparing_vehicles'
    case 'shader-prepare':
    case 'first-frame': return 'agentReplay.preparing_frame'
    default: return 'agentReplay.parsing'
  }
}

// 聚合追踪器的 100% 只表示地图任务完成，此时下一阶段仍可能等待。
export function sceneStageProgress(stage: SceneLoadStage, progress: number | null) {
  return stage === 'map-assets' && progress !== null && Math.round(progress * 100) < 100 ? progress : null
}

export function createPlaybackStore() {
  return reactive({
    filePath: '',
    playbackSession: null as WorkspacePlayback | null,
    loading: false,
    loadStage: 'idle' as SceneLoadStage,
    loadError: null as SceneLoadError | null,
    settingsPhase: 'idle' as SettingsPhase,
    settingsError: '',
    settingsSaveWarning: false,
    assetStage: false,
    assetProgress: null as number | null,
    assetIssues: [] as SceneAssetIssue[],
    assetDegraded: false,
    err: '',
    qualityKey: '',
    qualityLabel: '',
    mapName: '',
    mapKey: null as string | null,
    scoreFriend: 0,
    scoreEnemy: 0,
    hpFriend: 0, hpFriendMax: 0, hpEnemy: 0, hpEnemyMax: 0,
    hpFriendPct: 100, hpEnemyPct: 100,
    pointsFriend: null,
    pointsEnemy: null,
    baseViews: [],
    playing: false,
    speed: 1,
    time: 0,
    startTime: 0,
    duration: 0,
    seekFrac: 0,
    seeking: false,
    cam: 'free',
    recorderCameraStatus: 'idle',
    recorderViewAvailable: false,
    recorderModeUnknown: false,
    fps: 0,
    frameMs: 0,
    framePeakMs: 0,
    glbOn: false,
    glbAllowed: true,
    labelsOn: true,
    lastKnownOn: true,
    treadOn: true,
    treadAllowed: true,
    logdepth: false,
    dynres: true,
    armorHighlight: false,
    contactShadows: false,
    contactShadowsPref: false,
    banner: null as { text?: string; color?: string; outcome?: string } | null,
    killfeed: [],
    friendlyTeam: null as number | null,
    roster: { team1: [] as Array<RosterRow & RosterRuntime>, team2: [] as Array<RosterRow & RosterRuntime>, unknown: [] as Array<RosterRow & RosterRuntime> },
    hasData: false,
    mapReady: false,
  })
}
