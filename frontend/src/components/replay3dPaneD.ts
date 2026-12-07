import { computed, nextTick, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import { useEventListener, useIntersectionObserver, useResizeObserver } from '@vueuse/core'
import { useSceneActivity } from '../composables/useSceneActivity.js'
import { useLoadingLongWait } from '../composables/useLoadingLongWait.js'
import { useSceneDistEdge } from '../composables/useSceneDistEdge.js'
import type { createPlaybackStore } from '../scene/playbackStore.js'

type Store = ReturnType<typeof createPlaybackStore>
type ComponentElLike = { $el?: HTMLElement | null } | null

export interface R3dDParts {
  store: Store
  rootEl: Ref<HTMLElement | null>
  controlsEl: Ref<HTMLElement | null>
  isPhone: Ref<boolean>
  isPortrait: Ref<boolean>
  isFullscreen: Ref<boolean>
  uiHidden: Ref<boolean>
  controlsCollapsed: Ref<boolean>
  annotationOpen: Ref<boolean>
  settingsOpen: Ref<boolean>
  settingsAnchor: Ref<HTMLElement | null>
  toggleSettings: (anchor: HTMLElement | null) => void
  closeSettings: () => void
  emitSettingsOpen?: (open: boolean) => void
}

export interface R3dDProps {
  active: boolean
  file: unknown
  settingsHost?: HTMLElement | null
  settingsRequest?: { open: boolean; anchor?: HTMLElement | null } | null
}

export function r3dD(S: R3dDParts, props: R3dDProps) {
  const loadingStatus = ref<ComponentElLike>(null)
  const renderActiveState = useSceneActivity(() => props.active)
  const loadingLongWait = useLoadingLongWait(S.store, renderActiveState)
  const stageSquare = ref<HTMLElement | null>(null)
  const floatingFullscreenButton = ref<ComponentElLike>(null)
  const floatingSettingsEntry = ref<ComponentElLike>(null)
  const inlineSettingsEntry = ref<ComponentElLike>(null)
  const floatingBounds = ref({ inset: 0, bottom: 0 })
  const assetWarningDismissed = ref(false)
  const controlsInViewport = ref(true)

  useIntersectionObserver(S.controlsEl, ([entry]) => {
    controlsInViewport.value = !!entry?.isIntersecting && entry.intersectionRatio >= 0.99
  }, { threshold: [0, 0.99] })

  const transportUnavailable = computed(() => !S.store.hasData || S.uiHidden.value
    || S.controlsCollapsed.value || !controlsInViewport.value)
  // 远近滑块的显示条件：模板里的 SceneDistanceSlider 与根节点 .scene-dist-edge（全屏时给滑块让列）共用这一份
  const sceneDistVisible = computed(() => S.isPhone.value && !S.isPortrait.value && !S.uiHidden.value
    && (S.store.cam === 'free' || S.store.cam === 'top'))
  const { sceneDistEdge, sceneDistSlider, sceneDistCssVars } = useSceneDistEdge(S.isFullscreen, sceneDistVisible)
  const floatingFullscreen = computed(() => transportUnavailable.value || (S.isPhone.value && S.isPortrait.value))
  const floatingSettings = computed(() => S.isFullscreen.value && !S.uiHidden.value
    && (transportUnavailable.value || S.annotationOpen.value))

  watch([floatingSettingsEntry, inlineSettingsEntry], ([floating, inline]) => {
    const entry = floating || inline
    if (S.isFullscreen.value && S.settingsOpen.value && entry?.$el) S.settingsAnchor.value = entry.$el
  }, { flush: 'post' })

  function measureFloatingViewportInset(): void {
    if (!floatingFullscreen.value && !floatingSettings.value) return
    const stageBounds = stageSquare.value?.getBoundingClientRect()
    const root = S.rootEl.value
    if (!stageBounds || !root) return
    const header = S.isFullscreen.value ? 0 : parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-h')) || 0
    const originTop = root.getBoundingClientRect().top + root.clientTop
    const inset = Math.max(stageBounds.top, (window.visualViewport?.offsetTop || 0) + header) - originTop
    const bottom = stageBounds.bottom - originTop
    if (inset !== floatingBounds.value.inset || bottom !== floatingBounds.value.bottom) {
      floatingBounds.value = { inset, bottom }
    }
  }

  useEventListener(window, ['resize', 'scroll'], measureFloatingViewportInset, { capture: true, passive: true })
  useEventListener(() => window.visualViewport, ['resize', 'scroll'], measureFloatingViewportInset)
  useResizeObserver(stageSquare, measureFloatingViewportInset)
  watch([floatingFullscreen, floatingSettings, S.isFullscreen], measureFloatingViewportInset, { flush: 'post' })

  watch(floatingFullscreen, async () => {
    const focused = document.activeElement
    if (!S.rootEl.value?.contains(focused) || !(focused instanceof HTMLElement) || !focused.matches('[data-test="pb-fullscreen"]')) return
    await nextTick()
    S.rootEl.value?.querySelector<HTMLElement>('[data-test="pb-fullscreen"]')?.focus({ preventScroll: true })
  })

  watch([() => props.file, () => S.store.loading, () => S.store.assetDegraded], ([file, loading, degraded], [previousFile]) => {
    if (file !== previousFile || loading || !degraded) assetWarningDismissed.value = false
  })

  const settingsSurfaceHost: ComputedRef<HTMLElement | null | undefined> = computed(() =>
    S.isFullscreen.value ? S.rootEl.value : props.settingsHost)
  watch(S.isFullscreen, S.closeSettings)
  watch(S.settingsOpen, (open) => S.emitSettingsOpen?.(Boolean(open)))
  watch(() => props.settingsRequest, (request) => {
    if (!request) return
    if (request.open) S.toggleSettings(request.anchor ?? null)
    else S.closeSettings()
  }, { immediate: true })

  return {
    loadingStatus,
    loadingLongWait,
    stageSquare,
    floatingFullscreenButton,
    floatingSettingsEntry,
    inlineSettingsEntry,
    floatingBounds,
    assetWarningDismissed,
    sceneDistVisible,
    sceneDistEdge,
    sceneDistSlider,
    sceneDistCssVars,
    floatingFullscreen,
    floatingSettings,
    settingsSurfaceHost,
  }
}
