import { onScopeDispose, ref, toValue, watchPostEffect, type MaybeRefOrGetter } from 'vue'
import { useEventListener, useResizeObserver, type MaybeComputedElementRef } from '@vueuse/core'

export function useHorizontalOverflow(
  wrapEl: MaybeRefOrGetter<HTMLElement | null | undefined>,
  contentEl?: MaybeRefOrGetter<HTMLElement | null | undefined>,
  deps?: MaybeRefOrGetter<unknown>[],
) {
  const hasHorizontalOverflow = ref(false)
  let rafId = 0

  function cancelScheduled() {
    if (rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
    }
    rafId = 0
  }

  function measure() {
    const element = toValue(wrapEl)
    hasHorizontalOverflow.value = !!element
      && element.clientWidth > 0
      && element.scrollWidth > element.clientWidth
  }

  // Defer dep-driven measurement to the next animation frame so mounting/swapping
  // sibling panes never forces a mid-patch synchronous layout that clamps scrollY.
  function scheduleMeasure() {
    if (typeof requestAnimationFrame !== 'function') {
      measure()
      return
    }
    cancelScheduled()
    rafId = requestAnimationFrame(() => {
      rafId = 0
      measure()
    })
  }

  const targets = contentEl
    ? [
        wrapEl as MaybeComputedElementRef<HTMLElement | null | undefined>,
        contentEl as MaybeComputedElementRef<HTMLElement | null | undefined>,
      ]
    : (wrapEl as MaybeComputedElementRef<HTMLElement | null | undefined>)

  useResizeObserver(targets, measure)
  useEventListener(typeof window !== 'undefined' ? window : undefined, 'resize', measure)

  watchPostEffect(() => {
    toValue(wrapEl)
    if (contentEl) toValue(contentEl)
    if (deps) {
      for (const dep of deps) toValue(dep)
    }
    scheduleMeasure()
  })

  onScopeDispose(cancelScheduled)

  return { hasHorizontalOverflow, measure }
}
