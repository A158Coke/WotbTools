import { computed, getCurrentInstance, inject, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { routerKey } from 'vue-router'
import {
  TECH_TREE_MAX_SCALE,
  TECH_TREE_MIN_SCALE,
  clampTechTreeScale,
  computeTechTreeInitialScale,
  computeZoomScrollOffset,
  resolveTechTreeFitTarget,
  stepTechTreeScale,
} from '../utils/techTreeZoom.ts'

interface SavedZoom {
  scale: number
  portrait: boolean
}

interface Point {
  x: number
  y: number
}

interface PinchSession {
  source: 'touch' | 'pointer'
  startDist: number
  startScale: number
  startAnchorX: number
  startAnchorY: number
  startScrollLeft: number
  startScrollTop: number
  moved: boolean
}

export interface UseTechTreeZoomOptions {
  scrollEl: Ref<HTMLElement | null>
  nation: () => string
  portrait: () => boolean
  rawWidth: () => number
  rawHeight: () => number
  rulerHeight?: () => number
  sessionKey?: object | null
}

const CLICK_SUPPRESS_MS = 350
const DEFAULT_RULER_HEIGHT = 24
const sessionZoomMemory = new WeakMap<object, Map<string, SavedZoom>>()

function getMemoryStore(key: object | null): Map<string, SavedZoom> {
  if (!key) return new Map<string, SavedZoom>()
  let store = sessionZoomMemory.get(key)
  if (!store) {
    store = new Map<string, SavedZoom>()
    sessionZoomMemory.set(key, store)
  }
  return store
}

export function useTechTreeZoom(options: UseTechTreeZoomOptions) {
  const injectedRouter = inject(routerKey, null)
  const fallbackApp = getCurrentInstance()?.appContext.app ?? null
  const memory = getMemoryStore(options.sessionKey ?? injectedRouter ?? fallbackApp)

  function resolveScaleForNation(nation: string, isPortrait: boolean): { scale: number; manual: boolean } {
    const saved = memory.get(nation)
    if (saved && saved.portrait === isPortrait) {
      return { scale: clampTechTreeScale(saved.scale), manual: true }
    }
    return { scale: computeTechTreeInitialScale(isPortrait), manual: false }
  }

  const initial = resolveScaleForNation(options.nation(), options.portrait())
  const scale = ref(initial.scale)
  let manual = initial.manual

  const canZoomIn = computed(() => scale.value < TECH_TREE_MAX_SCALE - 1e-3)
  const canZoomOut = computed(() => scale.value > TECH_TREE_MIN_SCALE + 1e-3)
  const zoomPercent = computed(() => `${Math.round(scale.value * 100)}%`)

  const viewportSize = ref({ width: 0, height: 0 })

  function syncViewportSize(el: HTMLElement | null) {
    const width = el?.clientWidth ?? 0
    const height = el?.clientHeight ?? 0
    if (viewportSize.value.width !== width || viewportSize.value.height !== height) {
      viewportSize.value = { width, height }
    }
  }

  const fitTarget = computed(() => {
    const rulerH = options.rulerHeight ? options.rulerHeight() : DEFAULT_RULER_HEIGHT
    const availH = Math.max(0, viewportSize.value.height - rulerH)
    return resolveTechTreeFitTarget(viewportSize.value.width, availH, options.rawWidth(), options.rawHeight())
  })
  const canFitEntireTree = computed(() => fitTarget.value.fitsEntireTree)

  let pendingScroll: { el: HTMLElement; left: number; top: number } | null = null
  let scrollFlushScheduled = false

  function scheduleScrollApply(el: HTMLElement, left: number, top: number) {
    pendingScroll = { el, left, top }
    if (scrollFlushScheduled) return
    scrollFlushScheduled = true
    void nextTick(() => {
      scrollFlushScheduled = false
      const target = pendingScroll
      pendingScroll = null
      if (!target || target.el !== options.scrollEl.value) return
      target.el.scrollLeft = target.left
      target.el.scrollTop = target.top
    })
  }

  function rememberScale(nextScale: number) {
    manual = true
    memory.set(options.nation(), { scale: nextScale, portrait: options.portrait() })
  }

  function applyScale(targetScale: number, anchor?: Point) {
    const nextScale = clampTechTreeScale(targetScale)
    const prevScale = scale.value
    rememberScale(nextScale)
    if (Math.abs(nextScale - prevScale) < 1e-4) {
      scale.value = nextScale
      return
    }
    const el = options.scrollEl.value
    if (!el) {
      scale.value = nextScale
      return
    }
    const anchorX = anchor ? anchor.x : el.clientWidth / 2
    const anchorY = anchor ? anchor.y : el.clientHeight / 2
    const nextLeft = computeZoomScrollOffset(el.scrollLeft, anchorX, prevScale, nextScale)
    const nextTop = computeZoomScrollOffset(el.scrollTop, anchorY, prevScale, nextScale)
    scale.value = nextScale
    scheduleScrollApply(el, nextLeft, nextTop)
  }

  function zoomIn() {
    applyScale(stepTechTreeScale(scale.value, 1))
  }

  function zoomOut() {
    applyScale(stepTechTreeScale(scale.value, -1))
  }

  function resetZoom() {
    applyScale(1)
  }

  function fitTree() {
    syncViewportSize(options.scrollEl.value)
    applyScale(fitTarget.value.scale)
  }

  let suppressClick = false
  let suppressTimer: ReturnType<typeof setTimeout> | null = null

  function clearSuppressTimer() {
    if (suppressTimer != null) {
      clearTimeout(suppressTimer)
      suppressTimer = null
    }
  }

  function armClickSuppression() {
    suppressClick = true
    clearSuppressTimer()
    suppressTimer = setTimeout(() => {
      suppressClick = false
      suppressTimer = null
    }, CLICK_SUPPRESS_MS)
  }

  function consumePinchClickSuppression(): boolean {
    if (!suppressClick) return false
    suppressClick = false
    clearSuppressTimer()
    return true
  }

  let pinch: PinchSession | null = null
  let touchPinching = false
  const touchPointers = new Map<number, Point>()

  function beginPinch(source: 'touch' | 'pointer', p1: Point, p2: Point, el: HTMLElement) {
    const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y)
    if (dist < 1) return
    const rect = el.getBoundingClientRect()
    pinch = {
      source,
      startDist: dist,
      startScale: scale.value,
      startAnchorX: (p1.x + p2.x) / 2 - rect.left,
      startAnchorY: (p1.y + p2.y) / 2 - rect.top,
      startScrollLeft: el.scrollLeft,
      startScrollTop: el.scrollTop,
      moved: false,
    }
  }

  function updatePinch(p1: Point, p2: Point, el: HTMLElement) {
    if (!pinch) return
    const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y)
    if (dist < 1) return
    const rect = el.getBoundingClientRect()
    const curAnchorX = (p1.x + p2.x) / 2 - rect.left
    const curAnchorY = (p1.y + p2.y) / 2 - rect.top
    if (
      !pinch.moved
      && (Math.abs(dist - pinch.startDist) >= 2
        || Math.hypot(curAnchorX - pinch.startAnchorX, curAnchorY - pinch.startAnchorY) >= 2)
    ) {
      pinch.moved = true
    }
    const nextScale = clampTechTreeScale(pinch.startScale * (dist / pinch.startDist))
    const baseLeft = computeZoomScrollOffset(pinch.startScrollLeft, pinch.startAnchorX, pinch.startScale, nextScale)
    const baseTop = computeZoomScrollOffset(pinch.startScrollTop, pinch.startAnchorY, pinch.startScale, nextScale)
    const nextLeft = Math.max(0, baseLeft - (curAnchorX - pinch.startAnchorX))
    const nextTop = Math.max(0, baseTop - (curAnchorY - pinch.startAnchorY))
    rememberScale(nextScale)
    scale.value = nextScale
    scheduleScrollApply(el, nextLeft, nextTop)
  }

  function finishPinch() {
    if (!pinch) return
    pinch = null
    armClickSuppression()
  }

  function resetPinchState() {
    pinch = null
    touchPinching = false
    touchPointers.clear()
  }

  const panning = ref(false)
  let pan: {
    id: number
    viewport: HTMLElement
    x: number
    y: number
    left: number
    top: number
  } | null = null
  let panSuppressClick = false

  function startPan(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary) return
    panSuppressClick = false
    pan = null
    panning.value = false
    if (event.pointerType !== 'mouse') return
    const viewport = event.currentTarget as HTMLElement
    if (viewport.scrollWidth <= viewport.clientWidth && viewport.scrollHeight <= viewport.clientHeight) return
    pan = {
      id: event.pointerId,
      viewport,
      x: event.clientX,
      y: event.clientY,
      left: viewport.scrollLeft,
      top: viewport.scrollTop,
    }
  }

  function movePan(event: PointerEvent) {
    if (!pan || event.pointerId !== pan.id) return
    if (!(event.buttons & 1)) {
      endPan(event)
      return
    }
    const dx = event.clientX - pan.x
    const dy = event.clientY - pan.y
    if (!panning.value) {
      if (Math.hypot(dx, dy) < 5) return
      panning.value = true
      panSuppressClick = true
      pan.viewport.setPointerCapture(event.pointerId)
    }
    pan.viewport.scrollLeft = pan.left - dx
    pan.viewport.scrollTop = pan.top - dy
  }

  function endPan(event: PointerEvent) {
    if (event.pointerId !== pan?.id) return
    pan = null
    panning.value = false
  }

  function leavePan(event: PointerEvent) {
    if (!panning.value) endPan(event)
  }

  function interceptCanvasClick(event: MouseEvent) {
    if (consumePinchClickSuppression()) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (!panSuppressClick || event.detail === 0) return
    panSuppressClick = false
    event.preventDefault()
    event.stopPropagation()
  }

  const panEvents = {
    pointerdown: startPan,
    pointermove: movePan,
    pointerup: endPan,
    pointercancel: endPan,
    pointerleave: leavePan,
    lostpointercapture: endPan,
  }

  watch(options.nation, (nextNation) => {
    resetPinchState()
    pan = null
    panning.value = false
    const resolved = resolveScaleForNation(nextNation, options.portrait())
    scale.value = resolved.scale
    manual = resolved.manual
  })

  watch(options.portrait, (isPortrait) => {
    const saved = memory.get(options.nation())
    if (saved && saved.portrait === isPortrait) {
      scale.value = clampTechTreeScale(saved.scale)
      manual = true
      return
    }
    if (!manual) {
      scale.value = computeTechTreeInitialScale(isPortrait)
    }
  })

  watch(options.scrollEl, (el, _prev, onCleanup) => {
    resetPinchState()
    syncViewportSize(el)
    if (!el) return
    let resizeObserver: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => syncViewportSize(el))
      resizeObserver.observe(el)
    }

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length === 2) {
        touchPinching = true
        touchPointers.clear()
        const a = event.touches[0]
        const b = event.touches[1]
        if (a && b) beginPinch('touch', { x: a.clientX, y: a.clientY }, { x: b.clientX, y: b.clientY }, el)
      } else if (pinch?.source === 'touch') {
        finishPinch()
      }
    }

    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length !== 2) {
        if (pinch?.source === 'touch') finishPinch()
        return
      }
      event.preventDefault()
      const a = event.touches[0]
      const b = event.touches[1]
      if (!a || !b) return
      const p1 = { x: a.clientX, y: a.clientY }
      const p2 = { x: b.clientX, y: b.clientY }
      if (!pinch || pinch.source !== 'touch') beginPinch('touch', p1, p2, el)
      else updatePinch(p1, p2, el)
    }

    const onTouchEnd = (event: TouchEvent) => {
      if (event.touches.length < 2) {
        if (pinch?.source === 'touch') finishPinch()
        if (event.touches.length === 0) touchPinching = false
      }
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' || touchPinching) return
      touchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (touchPointers.size === 2) {
        const [p1, p2] = [...touchPointers.values()]
        if (p1 && p2) beginPinch('pointer', p1, p2, el)
      }
    }

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' || touchPinching || !touchPointers.has(event.pointerId)) return
      touchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (touchPointers.size !== 2) return
      event.preventDefault()
      const [p1, p2] = [...touchPointers.values()]
      if (!p1 || !p2) return
      if (!pinch || pinch.source !== 'pointer') beginPinch('pointer', p1, p2, el)
      else updatePinch(p1, p2, el)
    }

    const onPointerEnd = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' || !touchPointers.delete(event.pointerId)) return
      if (touchPointers.size < 2 && pinch?.source === 'pointer') finishPinch()
    }

    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', onTouchEnd, { passive: true })
    el.addEventListener('touchcancel', onTouchEnd, { passive: true })
    el.addEventListener('pointerdown', onPointerDown, { passive: true })
    el.addEventListener('pointermove', onPointerMove, { passive: false })
    el.addEventListener('pointerup', onPointerEnd, { passive: true })
    el.addEventListener('pointercancel', onPointerEnd, { passive: true })

    onCleanup(() => {
      resizeObserver?.disconnect()
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchEnd)
      el.removeEventListener('pointerdown', onPointerDown)
      el.removeEventListener('pointermove', onPointerMove)
      el.removeEventListener('pointerup', onPointerEnd)
      el.removeEventListener('pointercancel', onPointerEnd)
      resetPinchState()
    })
  }, { immediate: true })

  onBeforeUnmount(() => {
    clearSuppressTimer()
    pendingScroll = null
    pan = null
    panning.value = false
    resetPinchState()
  })

  return {
    scale,
    canZoomIn,
    canZoomOut,
    canFitEntireTree,
    zoomPercent,
    zoomIn,
    zoomOut,
    resetZoom,
    fitTree,
    panning,
    panEvents,
    interceptCanvasClick,
    consumePinchClickSuppression,
  }
}
