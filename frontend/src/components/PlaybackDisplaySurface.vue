<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { getScrollRoot } from '../shared/scrollRoot.js'

const props = defineProps({
  open: Boolean,
  portrait: Boolean,
  dropdown: Boolean,
  wide: Boolean,
  avoid: Object,
  clearInlineEnd: Object,
  anchor: Object,
  host: Object,
  panelTestid: { type: String, default: 'display-panel' },
  ariaLabelKey: { type: String, default: 'recon.map.playback.panel_display' },
  closeTestid: { type: String, default: 'display-close' },
  tourId: { type: String, default: 'playback-display-options' },
})
const emit = defineEmits(['close'])
const panel = ref(null)
const placement = ref({})
let observer

function clipBounds(element) {
  let top = -Infinity
  let bottom = Infinity
  for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY
    if (!['hidden', 'clip'].includes(overflowY)
      && !(props.dropdown && ['auto', 'scroll'].includes(overflowY))) continue
    const rect = node.getBoundingClientRect()
    top = Math.max(top, rect.top)
    bottom = Math.min(bottom, rect.bottom)
  }
  return { top, bottom }
}

function dropdownBlockPlacement(spans, anchor, gap, contentHeight) {
  const nearBelow = anchor.bottom + gap
  const nearAbove = anchor.top - gap
  const below = spans.find(span => span.top <= nearBelow && span.bottom > nearBelow)
  const above = spans.find(span => span.top < nearAbove && span.bottom >= nearAbove)
  const belowRoom = below ? below.bottom - nearBelow : 0
  const aboveRoom = above ? nearAbove - above.top : 0
  const minimum = Math.min(contentHeight, 96)
  if (belowRoom >= minimum || (belowRoom > 0 && belowRoom >= aboveRoom)) {
    return { y: nearBelow, height: belowRoom }
  }
  if (aboveRoom >= minimum) {
    return { y: nearAbove - Math.min(contentHeight, aboveRoom), height: aboveRoom }
  }
  const best = spans.reduce((a, b) => a.bottom - a.top >= b.bottom - b.top ? a : b)
  return { y: best.top, height: Math.max(0, best.bottom - best.top) }
}

function positionDropdown(host, anchor, edge, gap) {
  const viewport = window.visualViewport
  const viewportLeft = viewport?.offsetLeft || 0
  const viewportTop = viewport?.offsetTop || 0
  const clip = clipBounds(props.host)
  const left = Math.max(host.left, viewportLeft) + edge
  const viewportRight = viewportLeft + (viewport?.width || window.innerWidth)
  const reservedEdge = props.clearInlineEnd?.getBoundingClientRect().left ?? viewportRight
  const right = Math.min(host.right, viewportRight, reservedEdge) - edge
  const top = Math.max(viewportTop, clip.top) + edge
  const bottom = Math.min(viewportTop + (viewport?.height || window.innerHeight), clip.bottom) - edge
  const availableWidth = Math.max(0, right - left)
  const width = props.wide ? availableWidth : Math.min(panel.value.offsetWidth, availableWidth)
  const x = Math.max(left, Math.min(anchor.right - width, right - width))
  const progress = props.avoid?.getBoundingClientRect()
  const sharesColumn = progress && Math.min(progress.right, x + width) > Math.max(progress.left, x)
  const spans = sharesColumn
    ? [{ top, bottom: Math.min(bottom, progress.top - gap) }, { top: Math.max(top, progress.bottom + gap), bottom }]
    : [{ top, bottom }]
  const contentHeight = panel.value.scrollHeight + panel.value.offsetHeight - panel.value.clientHeight
  const { y, height } = dropdownBlockPlacement(spans, anchor, gap, contentHeight)
  placement.value = {
    left: `${x - host.left - props.host.clientLeft}px`,
    top: `${y - host.top - props.host.clientTop}px`,
    maxHeight: `${height}px`,
    maxWidth: `${availableWidth}px`,
    width: props.wide ? `${width}px` : undefined,
  }
}

function measure() {
  if (!props.open || props.portrait || !props.host || !props.anchor || !panel.value) return
  const host = props.host.getBoundingClientRect()
  const anchor = props.anchor.getBoundingClientRect()
  const style = getComputedStyle(props.host)
  const edge = parseFloat(style.getPropertyValue('--space-2')) || 8
  const gap = parseFloat(style.getPropertyValue('--space-1')) || 4
  if (props.dropdown) {
    positionDropdown(host, anchor, edge, gap)
    return
  }
  const originLeft = host.left + props.host.clientLeft
  const originTop = host.top + props.host.clientTop
  const hostWidth = props.host.clientWidth || host.width
  const paddingLeft = parseFloat(style.paddingLeft) || 0
  const paddingTop = parseFloat(style.paddingTop) || 0
  const paddingRight = parseFloat(style.paddingRight) || 0
  const clip = clipBounds(props.host)
  const vv = window.visualViewport
  const vvLeft = vv?.offsetLeft || 0
  const vvTop = vv?.offsetTop || 0
  const vvRight = vvLeft + (vv?.width || window.innerWidth)
  const vvBottom = vvTop + (vv?.height || window.innerHeight)
  const fullscreen = !!document.fullscreenElement
  const headerH = fullscreen
    ? 0
    : (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-h')) || 0)
  const scrollRoot = !fullscreen ? getScrollRoot() : null
  const scrollRect = scrollRoot && scrollRoot.clientHeight > 0 ? scrollRoot.getBoundingClientRect() : null
  const visibleTop = scrollRect ? Math.max(scrollRect.top, vvTop) : vvTop + headerH
  const visibleBottom = scrollRect ? Math.min(scrollRect.top + scrollRoot.clientHeight, vvBottom) : vvBottom
  const viewportTop = Math.max(host.top, clip.top, visibleTop)
  const viewportBottom = Math.min(host.bottom, clip.bottom, visibleBottom)
  const anchorTop = Math.min(Math.max(anchor.top, viewportTop), Math.max(viewportTop, viewportBottom))
  const anchorBottom = Math.min(Math.max(anchor.bottom, anchorTop), Math.max(viewportTop, viewportBottom))
  const compactLandscape = typeof window.matchMedia === 'function'
    && window.matchMedia('(pointer: coarse) and (orientation: landscape) and (height <= 520px)').matches
  const transport = compactLandscape ? props.anchor.closest?.('.pb-transport-slot, .controls') : null
  const aboveAnchorTop = transport
    ? Math.max(viewportTop, transport.getBoundingClientRect().top)
    : anchorTop
  const above = Math.max(0, aboveAnchorTop - viewportTop - edge - gap)
  const below = Math.max(0, viewportBottom - anchorBottom - edge - gap)
  const visibleHeight = Math.max(0, viewportBottom - viewportTop)
  const visibleBudget = Math.max(0, visibleHeight - edge * 2)
  const minimumPane = 96
  const abovePane = Math.max(above, Math.min(minimumPane, visibleBudget))
  const belowPane = Math.max(below, Math.min(minimumPane, visibleBudget))
  const abovePreferred = panel.value.scrollHeight <= abovePane || abovePane >= belowPane
  const available = abovePreferred ? abovePane : belowPane
  const visibleLeft = Math.max(originLeft + paddingLeft, vvLeft) + edge
  const visibleRight = Math.min(originLeft + hostWidth - paddingRight, vvRight) - edge
  const maxWidth = Math.max(0, visibleRight - visibleLeft)
  const width = Math.min(panel.value.offsetWidth, maxWidth)
  const borderY = Math.max(0, panel.value.offsetHeight - panel.value.clientHeight)
  const outerAvailable = Math.min(available + borderY, visibleBudget)
  const height = Math.min(panel.value.scrollHeight + borderY, outerAvailable, visibleHeight)
  const topMin = Math.max(0, paddingTop + edge, viewportTop - originTop + edge)
  const topMax = Math.max(topMin, viewportBottom - originTop - edge - height)
  const aboveTop = aboveAnchorTop - originTop - gap - height
  const rawTop = abovePreferred ? aboveTop : anchorBottom - originTop + gap
  const finalTop = Math.min(Math.max(rawTop, topMin), topMax)
  const maxHeight = abovePreferred && finalTop + height > aboveAnchorTop - originTop - gap && above >= minimumPane
    ? Math.min(outerAvailable, Math.max(0, aboveAnchorTop - originTop - gap - finalTop))
    : Math.min(outerAvailable, Math.max(0, viewportBottom - originTop - edge - (abovePreferred ? topMin : finalTop)))
  placement.value = {
    left: `${Math.max(visibleLeft, Math.min(anchor.right - width, visibleRight - width)) - originLeft}px`,
    top: `${finalTop}px`,
    maxWidth: `${maxWidth}px`,
    maxHeight: `${maxHeight}px`,
  }
}
function dismiss(event) {
  if (!props.open) return
  if (event.type === 'keydown') { if (event.key === 'Escape') emit('close'); return }
  if (!panel.value?.contains(event.target) && !props.anchor?.contains(event.target)) emit('close')
}

function focusIfPossible(element) {
  if (!element || typeof element.focus !== 'function' || element === document.activeElement) return false
  if (element.getClientRects && element.getClientRects().length === 0) return false
  element.focus({ preventScroll: true })
  return document.activeElement === element
}
let focusMovedIn = false
function syncFocus(open) {
  if (open) {
    focusMovedIn = (!props.dropdown && focusIfPossible(panel.value?.querySelector(`[data-testid="${props.closeTestid}"]`)))
      || focusIfPossible(panel.value)
    return
  }
  if (focusMovedIn) focusIfPossible(props.anchor)
  focusMovedIn = false
}
watch(() => [props.open, props.portrait, props.dropdown, props.wide, props.host, props.anchor, props.avoid, props.clearInlineEnd], async () => {
  await nextTick()
  observer?.disconnect()
  if (props.open && observer) {
    for (const el of [props.host, props.anchor, panel.value, props.avoid, props.clearInlineEnd]) if (el) observer.observe(el)
  }
  measure()
}, { flush: 'post' })
watch(() => props.open, (open) => syncFocus(open), { flush: 'post' })
// Toolbar items can move an open dropdown's anchor without resizing the button or host.
watch(() => props.open && props.dropdown && props.anchor, (anchor, _, onCleanup) => {
  if (!anchor) return
  let previous = anchor.getBoundingClientRect()
  let frame
  function trackAnchor() {
    const current = anchor.getBoundingClientRect()
    if (current.left !== previous.left || current.top !== previous.top) {
      previous = current
      measure()
    }
    frame = requestAnimationFrame(trackAnchor)
  }
  frame = requestAnimationFrame(trackAnchor)
  onCleanup(() => cancelAnimationFrame(frame))
}, { flush: 'post', immediate: true })
onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') observer = new ResizeObserver(measure)
  nextTick(() => {
    if (props.open && observer) for (const el of [props.host, props.anchor, panel.value, props.avoid, props.clearInlineEnd]) if (el) observer.observe(el)
    if (props.open) syncFocus(true)
    measure()
  })
})
onBeforeUnmount(() => {
  observer?.disconnect()
})
useEventListener(() => window, 'resize', measure)
useEventListener(() => window, 'scroll', measure, { capture: true })
useEventListener(() => window.visualViewport, 'resize', measure)
useEventListener(() => window.visualViewport, 'scroll', measure)
useEventListener(() => document, 'pointerdown', dismiss, { capture: true })
useEventListener(() => document, 'keydown', dismiss)
</script>

<template>
  <section v-if="open" ref="panel" class="pb-display-surface" :class="{ 'pb-display-portrait': portrait, 'pb-display-dropdown': dropdown }" :style="portrait ? undefined : placement" role="dialog" tabindex="-1" :aria-label="$t(props.ariaLabelKey)" :data-testid="props.panelTestid" :data-tour="props.tourId" @pointerdown.stop @click.stop>
    <slot />
  </section>
</template>

<style scoped>
.pb-display-surface {
  box-sizing: border-box;
  position: absolute;
  z-index: var(--pb-z-modal);
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  inline-size: min(100% - var(--space-4), clamp(18rem, 32cqw, 28rem));
  max-block-size: calc(100% - var(--space-4));
  padding: var(--space-3);
  overflow: auto;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-md);
  background: var(--color-surface-2);
  box-shadow: var(--elevation-3);
}
.pb-display-surface > * { flex-shrink: 0; }
.pb-display-dropdown {
  box-sizing: border-box;
  z-index: var(--z-menu);
  max-block-size: calc(100dvh - var(--space-4));
  overscroll-behavior: contain;
}
.pb-display-portrait {
  position: static;
  inline-size: 100%;
  max-block-size: 60dvh;
  overscroll-behavior: contain;
}
.pb-display-surface:focus { outline: none; }
@media (pointer: coarse) and (orientation: landscape) and (height <= 520px) {
  .pb-display-surface { padding: var(--space-2); }
}
</style>
