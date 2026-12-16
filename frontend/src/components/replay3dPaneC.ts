import type { SceneHostOptions } from '../scene/playback/sceneHost.js'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { cumulativeStatsAtV2, healthDisplayAt, lifeAt, positionAtV2, positionCoveredAtV2 } from '../utils/battlePlaybackV2.ts'
import { detailsDamageLogAtV2 } from '../utils/playbackDetails.js'
import { Feature } from '../app/featureCapabilities.js'
import { usePlaybackFullscreen } from '../composables/usePlaybackFullscreen.js'
import { isElementFullscreen } from '../shared/fullscreen.js'
import { SHELL_CHROME_KEY } from '../shared/shellChrome.js'
import { getScrollRoot } from '../shared/scrollRoot.js'
import { initPlayback } from '../scene/playbackScene.js'
import { contactShadowOverrideFor, type ReplayShadowRequest } from './replay3dShadowRequest.js'
import type { SceneApiLike } from './replay3dPaneA.js'
import type { LocalPlayback } from '../replay-local/playback/parseLocalPlayback.js'
import type { useFeatureGate } from '../composables/useFeatureGate.js'
import { createPlaybackStore } from '../scene/playbackStore.js'
import { useSceneFlyControls } from '../composables/useSceneFlyControls.js'
import type { useI18n } from 'vue-i18n'
import type { MapAnnotation } from '../composables/useAnnotationState.js'
import type { SceneErasePath } from '../composables/useSceneAnnotations.js'
import { useReplay3DAutoStart } from '../composables/useReplay3DAutoStart.js'
import { replayLab } from '../testing/bridge.js'

type Store = ReturnType<typeof createPlaybackStore>
type FlyControls = ReturnType<typeof useSceneFlyControls>
type I18nT = ReturnType<typeof useI18n>['t']
type RosterRowLike = { eid: number; accountId: number | null; tankId: number | null; team: number | null; nick: string; tank: string; dead?: boolean; hp?: number; maxHp?: number }


type PlaybackSessionLike = Pick<ReturnType<typeof import('../composables/useReplayWorkspace.js').useReplayWorkspace>['playbackSession'],
  'getState' | 'loadScene' | 'invalidateScene'>

export interface R3dCParts {
  store: Store
  t: I18nT
  selectedEid: Ref<number | null>
  detailsOpen: Ref<boolean>
  displayOpen: Ref<boolean>
  selectedRow: Ref<RosterRowLike | null>
  detailPlayback: Ref<LocalPlayback | null>
  detailTime: Ref<number>
  teamColors: Ref<{ ally: string; enemy: string; unknown: string }>
  parseController: AbortController | null
  loadedFile: File | null
  requireFeature: ReturnType<typeof useFeatureGate>['requireFeature']
  sceneApi: SceneApiLike | null
  renderActive: Ref<boolean>
  fly: FlyControls
  resetAnnotationState: () => void
  commitAnnotationFromScene: (annotation: MapAnnotation) => void
  eraseFromScene: (path: SceneErasePath) => void
  consumedSeekId: Ref<number | null>
  pushAnnotationProjection: () => void
  pushAnnotationInteraction: () => void
  pushAnnotationVisibility: () => void
  closeAnnotation: () => void
  recorderReticle: Ref<NonNullable<SceneHostOptions['recorderReticle']> | null>
  labelOverlay: Ref<NonNullable<SceneHostOptions['labelOverlay']> | null>
  stage: Ref<HTMLElement | null>
  stageReloadReplay?: (contactShadows?: boolean, isCurrent?: () => boolean) => Promise<void>
  resumePending?: Ref<boolean>
  claimResume?: () => boolean
  consumeResume?: () => void
  isPhone: Ref<boolean>
  markerPrefs: { battleMarkers?: boolean }
  uiHidden: Ref<boolean>
  showRosterPresentation: Ref<boolean>
  controlsCollapsed: Ref<boolean>
  closePortraitRoster: () => void
  compactBar: Ref<boolean>
  portraitFlow: Ref<boolean>
  portraitGeneration: number
  laneBoundsObserver: ResizeObserver | null
  handleSceneSelect: (eid: number | null, event?: MouseEvent | null) => void
  onUiToggleKeydown: (event: KeyboardEvent) => void
  pushLabelPrefs: () => void
  online: Ref<{ available: boolean }>
  webgl: { supported: boolean }
  jumpBase?: number | null
  QUALITY_ORDER: string[]
}

export interface R3dCProps {
  active: boolean
  pendingSeek?: { id: number; sec: number; speed?: number; playing?: boolean } | null
  autoFullscreenToken: number
  blockedReason: string
  file: File | null
  playbackSession: PlaybackSessionLike | null
  autoStartUserId: string
  shadowRequest?: ReplayShadowRequest | null
}

export function r3dC(S: R3dCParts, props: R3dCProps): void {
const selectedTrack = computed(() => S.detailPlayback.value?.dataset?.vehicles.find(track =>
  S.selectedRow.value?.accountId != null && track.accountId === S.selectedRow.value.accountId) || null)
const selectedLife = computed(() => selectedTrack.value ? lifeAt(selectedTrack.value, S.detailTime.value) : null)
const selLastKnownSec = computed(() => {
  const track = selectedTrack.value
  if (!track || positionCoveredAtV2(track.positionSegments, S.detailTime.value)) return null
  return positionAtV2(track.positionSegments, S.detailTime.value)?.timeSec ?? null
})
const selCurStats = computed(() => {
  const playback = S.detailPlayback.value
  const track = selectedTrack.value
  if (!track || !playback || !playback.dataset) return null
  return cumulativeStatsAtV2(playback.dataset.events, track, S.detailTime.value, playback.dataset.vehicles)
})
const selDamageLog = computed(() => detailsDamageLogAtV2(S.detailPlayback.value?.dataset,
  selectedTrack.value, S.detailTime.value, S.t('recon.map.playback.source_unknown')))
const selectedPortraitUrl = ref<string | null>(null)

watch(() => selectedTrack.value?.tankId ?? S.selectedRow.value?.tankId, async tankId => {
  const generation = ++S.portraitGeneration
  selectedPortraitUrl.value = null
  if (tankId == null) return
  try {
    const { loadVehiclePortrait } = await import('../vehicle-portraits/runtime.js')
    const url = await loadVehiclePortrait(tankId)
    if (generation === S.portraitGeneration) selectedPortraitUrl.value = url
  } catch { /* Missing assets keep the panel without a portrait. */ }
})

const selectedDetailState = computed(() => S.selectedRow.value ? {
  vehicle: selectedTrack.value || { tankName: S.selectedRow.value.tank, playerName: S.selectedRow.value.nick,
    tankId: S.selectedRow.value.tankId, accountId: S.selectedRow.value.accountId,
    team: S.selectedRow.value.team, friendly: ([1, 2] as Array<number | null>).includes(S.store.friendlyTeam) && ([1, 2] as Array<number | null>).includes(S.selectedRow.value.team) ? S.selectedRow.value.team === S.store.friendlyTeam : null },
  destroyed: selectedLife.value ? selectedLife.value.lifeState === 'DESTROYED' : S.selectedRow.value.dead,
  destroyedKnownAtSec: selectedLife.value?.destroyedKnownAtSec ?? null,
} : null)
const selectedHealth = computed(() => {
  if (selectedTrack.value) {
    const health = healthDisplayAt(selectedTrack.value, S.detailTime.value)
    return { currentHp: health?.currentHp ?? null, maxHp: health?.displayCapacityHp ?? null }
  }
  return S.selectedRow.value ? {
    currentHp: typeof S.selectedRow.value.hp === 'number' && Number.isFinite(S.selectedRow.value.hp) ? S.selectedRow.value.hp : null,
    maxHp: typeof S.selectedRow.value.maxHp === 'number' && Number.isFinite(S.selectedRow.value.maxHp) && S.selectedRow.value.maxHp > 0 ? S.selectedRow.value.maxHp : null,
  } : null
})

const bannerColor = computed(() => {
  const outcome = S.store.banner?.outcome
  if (outcome === 'win') return S.teamColors.value.ally
  if (outcome === 'lose') return S.teamColors.value.enemy
  return S.teamColors.value.unknown
})


function abortParse(): void {
  S.parseController?.abort()
  S.parseController = null
}

async function loadFile(file: File): Promise<void> {
  if (!file || !S.sceneApi || !S.requireFeature(Feature.PLAYBACK_3D)) return
  abortParse()
  S.parseController = new AbortController()
  if (props.playbackSession?.getState(file).sceneState === 'error') props.playbackSession.invalidateScene(file)
  await S.sceneApi.loadData({ kind: 'local', file, signal: S.parseController.signal, session: props.playbackSession ?? undefined })
}

async function retryLoad(): Promise<void> {
  if (props.file) return loadFile(props.file)
}

function dismissLoadError(): void {
  S.store.err = ''
  S.store.loadError = null
  if (S.store.loadStage === 'failed') S.store.loadStage = 'idle'
  startedFile.value = null
  S.loadedFile = null
  exitOwnedFullscreen()
}

function bannerText(): string {
  const banner = S.store.banner
  if (!banner) return ''
  return banner.outcome ? S.t('agentReplay.banner_' + banner.outcome) : (banner.text ?? '')
}
function killfeedVerb(kf: { kill?: boolean }): string {
  return S.t(kf.kill ? 'agentReplay.destroyed' : 'agentReplay.destroyed_by_environment')
}

function destroyScene(): void {
  abortParse()
  S.resetAnnotationState()
  S.selectedEid.value = null
  S.detailsOpen.value = false
  S.closePortraitRoster()
  S.fly.stopLoop()
  if (!S.sceneApi) return
  S.sceneApi.destroy?.()
  S.sceneApi = null
}

function shouldHaveScene(): boolean {
  return S.online.value.available && !!S.webgl.supported && !props.blockedReason && !!props.file
}

function ensureScene(): boolean {
  if (S.sceneApi || !S.renderActive.value || !shouldHaveScene()) return false
  const stageEl = S.stage.value
  if (!stageEl) return false
  S.sceneApi = initPlayback(stageEl, S.store, S.labelOverlay.value, {
    restoreSeek() {
      const request = props.pendingSeek
      if (!props.active || !request || request.id === S.consumedSeekId.value) return
      return { ...request, commit: () => { S.consumedSeekId.value = request.id } }
    },
    onVehicleSelect: S.handleSceneSelect,
    onAnnotationCommit: S.commitAnnotationFromScene,
    onAnnotationErase: S.eraseFromScene,
    recorderReticle: S.recorderReticle.value,
    stageReloadReplay: S.stageReloadReplay ?? null,
    contactShadowOverride: contactShadowOverrideFor(props.file, props.shadowRequest),
  })
  S.sceneApi?.setPaused?.(!S.renderActive.value)
  S.sceneApi?.setFlySpeed?.(S.fly.flySpeedIndex())
  S.sceneApi?.setMobileTouch?.(S.isPhone.value)
  S.pushLabelPrefs();
  S.sceneApi?.setBattleMarkers?.(!!S.markerPrefs.battleMarkers && !S.uiHidden.value);
  S.pushAnnotationProjection()
  S.pushAnnotationInteraction()
  S.pushAnnotationVisibility()
  return true
}

const startedFile = shallowRef<File | null>(null)

const autoStart = useReplay3DAutoStart(() => props.autoStartUserId)
const qualityOptions = computed(() =>
  S.QUALITY_ORDER.map((k) => ({ value: k, label: S.t('agentReplay.q_' + k) })),
)

function startReplay(): void {
  if (!props.file) return
  S.consumeResume?.()
  startedFile.value = props.file
  reconcileScene()
}

function tryAutoStart(file: File): boolean {
  autoStart.refresh()
  if (!props.active || !S.renderActive.value) return false
  if (!S.online.value.available || !S.webgl.supported || props.blockedReason) return false
  if (!S.requireFeature(Feature.PLAYBACK_3D)) return false
  const resume = S.resumePending?.value === true
  // 没有 Profile 用户标识（本地 / fixture / 未登录）时没有可关闭的偏好，默认直接开始；
  // 已登录用户仍尊重 Profile 的自动播放开关。
  if (!resume && autoStart.available.value && !autoStart.enabled.value) return false
  if (resume && !S.claimResume?.()) return false
  S.consumeResume?.()
  startedFile.value = file
  return true
}

function clearLoadedReplayState(resetScene: boolean): void {
  if (resetScene) S.sceneApi?.reset?.()
  abortParse()
  S.loadedFile = null
  S.selectedEid.value = null
  S.detailsOpen.value = false
  S.displayOpen.value = false
  S.closePortraitRoster()
}

function maybeAutoStart(): void {
  const file = props.file
  if (!file) return
  if (startedFile.value === file) {
    if (props.active && S.renderActive.value) S.consumeResume?.()
    return
  }
  if (!tryAutoStart(file)) return
  reconcileScene()
}

function reconcileScene(): void {
  if (!shouldHaveScene()) {
    destroyScene()
    S.loadedFile = null
    startedFile.value = null
    return
  }
  const created = ensureScene()
  const file = props.file
  if (!file) return
  if (file !== startedFile.value) {
    if (tryAutoStart(file)) {
      if (S.loadedFile) clearLoadedReplayState(false)
    } else {
      startedFile.value = null
      if (S.loadedFile) clearLoadedReplayState(true)
      return
    }
  } else if (props.active && S.renderActive.value) {
    S.consumeResume?.()
  }
  if (created || file !== S.loadedFile) {
    if (!S.renderActive.value) return
    S.loadedFile = file
    loadFile(file)
  }
}

const rootEl = ref<HTMLElement | null>(null)
const hudEl = ref<HTMLElement | null>(null)
const controlsEl = ref<HTMLElement | null>(null)

const SHORT_WORKSPACE_MAX_H = 650
const KILLFEED_MAX_LINES = 3
const KILLFEED_ROW_BORDER_PX = 2
const killfeedMaxLines = ref(KILLFEED_MAX_LINES)
const visibleKillfeed = computed(() => S.store.killfeed.slice(-killfeedMaxLines.value))
const shortWorkspace = ref(false)
let windowedWorkspaceH = 0
function measurePresentationBounds(): void {
  const root = rootEl.value
  if (!root) return
  const pageStyle = getComputedStyle(document.documentElement)
  const header = parseFloat(pageStyle.getPropertyValue('--header-h')) || 0
  const full = isElementFullscreen(root)
  const scrollRoot = full ? null : getScrollRoot()
  const scrollRootH = scrollRoot && scrollRoot.clientHeight > 0 ? scrollRoot.clientHeight : 0
  const viewportH = scrollRootH || window.visualViewport?.height || window.innerHeight
  const top = full ? 0 : header
  const style = getComputedStyle(root)
  const workspaceH = Math.max(1, viewportH - top - (full ? 0 : (parseFloat(style.getPropertyValue('--pb-viewer-reserve')) || 0)))
  root.style.setProperty('--pb-workspace-h', `${workspaceH}px`)
  if (!full) windowedWorkspaceH = workspaceH
  shortWorkspace.value = (windowedWorkspaceH || workspaceH) <= SHORT_WORKSPACE_MAX_H
  const gap = parseFloat(style.getPropertyValue('--space-1')) || 0
  const paddingTop = parseFloat(style.paddingTop) || 0
  const paddingBottom = parseFloat(style.paddingBottom) || 0
  const padding = paddingTop + paddingBottom
  const border = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0)
  const hudH = hudEl.value?.getBoundingClientRect().height || 0
  const controlsNode = controlsEl.value
  const controlsH = controlsNode?.getBoundingClientRect().height || 0
  const controlsMarginBottom = controlsNode ? (parseFloat(getComputedStyle(controlsNode).marginBottom) || 0) : 0
  const budget = Math.max(1, workspaceH - padding - border - hudH - controlsH - controlsMarginBottom - gap * 2)
  root.style.setProperty('--pb-square-avail-h', `${Math.floor(budget)}px`)
  const hudBottom = (hudEl.value?.getBoundingClientRect().bottom ?? 0) - root.getBoundingClientRect().top
  const killfeedLineH = (parseFloat(style.getPropertyValue('--line-height-caption')) || 16) + KILLFEED_ROW_BORDER_PX + gap
  const lineBudget = Math.floor(((root.clientHeight - controlsH - controlsMarginBottom - gap * 2) * 0.2 - hudBottom) / killfeedLineH)
  killfeedMaxLines.value = S.compactBar.value || S.portraitFlow.value || !root.clientHeight ? KILLFEED_MAX_LINES : Math.min(KILLFEED_MAX_LINES, Math.max(1, lineBudget))
  root.style.setProperty('--pb-controls-dock-h', `${Math.ceil(controlsH + controlsMarginBottom + paddingBottom)}px`)
}
let observedScrollRoot: HTMLElement | null = null
function syncScrollRootObserver(): void {
  const observer = S.laneBoundsObserver
  if (!observer) return
  const next = getScrollRoot()
  if (next === observedScrollRoot) return
  if (observedScrollRoot) observer.unobserve(observedScrollRoot)
  if (next) observer.observe(next)
  observedScrollRoot = next
}
function observeLaneBounds(): void {
  if (typeof ResizeObserver !== 'function') return
  S.laneBoundsObserver?.disconnect()
  observedScrollRoot = null
  S.laneBoundsObserver = new ResizeObserver(measurePresentationBounds)
  for (const el of [rootEl.value, hudEl.value, controlsEl.value]) if (el) S.laneBoundsObserver.observe(el)
  syncScrollRootObserver()
}
watch([rootEl, controlsEl, hudEl], (elements, previous) => {
  if (!S.laneBoundsObserver) observeLaneBounds()
  else {
    for (let i = 0; i < elements.length; i++) {
      const prev = previous?.[i]
      const next = elements[i]
      if (prev && prev !== next) S.laneBoundsObserver.unobserve(prev)
      if (next && next !== prev) S.laneBoundsObserver.observe(next)
    }
    syncScrollRootObserver()
  }
  measurePresentationBounds()
}, { flush: 'post' })

const { isFullscreen, pseudoFullscreen, fullscreenSupported, toggleFullscreen, unlockOrientation, exitOwnedFullscreen } = usePlaybackFullscreen({
  target: () => rootEl.value,
  preferPseudo: true,
  hostsNav: true,
  isPhone: S.isPhone,
  isActive: () => props.active,
  auto: () => ({ token: props.autoFullscreenToken, key: props.file, active: props.active, ready: !!props.file && !props.blockedReason && props.file === startedFile.value && !S.store.err && !!S.store.hasData && S.store.loadStage !== 'first-frame' }), // 成功就绪（非 paneReady：终态错误时它也为 true）
})

type DebugWindow = Window & { __pbPane?: { store: Store; selectedEid: number | null; detailsOpen: boolean; labelOverlay: NonNullable<SceneHostOptions['labelOverlay']> | null; sceneApi: SceneApiLike | null } }
const debugWindow = window as DebugWindow
if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debug')) {
  debugWindow.__pbPane = {
    store: S.store,
    get selectedEid() { return S.selectedEid.value },
    get detailsOpen() { return S.detailsOpen.value },
    get labelOverlay() { return S.labelOverlay.value },
    get sceneApi() { return S.sceneApi },
  }
}

onMounted(() => {
  replayLab?.setReload(retryLoad)
  reconcileScene()
  observeLaneBounds()
  window.addEventListener('keydown', S.onUiToggleKeydown)
})
onBeforeUnmount(() => {
  replayLab?.setReload()
  S.portraitGeneration++
  destroyScene()
  S.laneBoundsObserver?.disconnect()
  S.laneBoundsObserver = null
  observedScrollRoot = null
  window.removeEventListener('keydown', S.onUiToggleKeydown)
  if (debugWindow.__pbPane?.store === S.store) delete debugWindow.__pbPane
})

const sceneLiveness = computed(() => [props.file, props.blockedReason, S.renderActive.value, S.online.value.available] as const)
watch(sceneLiveness, (next, previous) => {
  reconcileScene()
  const active = next[2]
  const activeChanged = previous != null && previous.length >= 3 && previous[2] !== active
  if (activeChanged) {
    S.sceneApi?.setPaused?.(!active)
    if (!active) S.fly.stopLoop()
  }
}, { flush: 'post' })

watch(() => props.active, (active) => {
  if (!active) { S.closeAnnotation(); S.closePortraitRoster(); unlockOrientation(); exitOwnedFullscreen() }
})

watch(
  [S.portraitFlow, S.showRosterPresentation, S.controlsCollapsed, () => props.active, () => S.store.hasData, isFullscreen],
  S.closePortraitRoster,
)

watch([() => props.active, () => props.autoStartUserId, () => autoStart.enabled.value], () => {
  maybeAutoStart()
}, { flush: 'post' })

function onViewportResize(): void { syncScrollRootObserver(); measurePresentationBounds() }
const shellChrome = inject(SHELL_CHROME_KEY, null)
watch([() => shellChrome?.immersive.value, isFullscreen], () => nextTick(onViewportResize))
useEventListener(window, 'resize', onViewportResize)
useEventListener(() => window.visualViewport, ['resize', 'scroll'], onViewportResize)
  Object.assign(S, {
    selectedTrack,
    selectedLife,
    selLastKnownSec,
    selCurStats,
    selDamageLog,
    selectedPortraitUrl,
    selectedDetailState,
    selectedHealth,
    bannerColor,
    abortParse,
    loadFile,
    retryLoad,
    dismissLoadError,
    bannerText,
    killfeedVerb,
    destroyScene,
    shouldHaveScene,
    ensureScene,
    startedFile,
    qualityOptions,
    startReplay,
    maybeAutoStart,
    reconcileScene,
    rootEl,
    hudEl,
    controlsEl,
    SHORT_WORKSPACE_MAX_H,
    KILLFEED_MAX_LINES,
    KILLFEED_ROW_BORDER_PX,
    killfeedMaxLines,
    visibleKillfeed,
    shortWorkspace,
    measurePresentationBounds,
    observeLaneBounds,
    isFullscreen,
    pseudoFullscreen,
    fullscreenSupported,
    toggleFullscreen,
    unlockOrientation,
    exitOwnedFullscreen,
    onViewportResize,
    shellChrome
  })
}
