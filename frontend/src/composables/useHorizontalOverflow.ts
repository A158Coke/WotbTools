import { ref, toValue, watchPostEffect, type MaybeRefOrGetter } from 'vue'
import { useEventListener, useResizeObserver, type MaybeComputedElementRef } from '@vueuse/core'

export function useHorizontalOverflow(
  wrapEl: MaybeRefOrGetter<HTMLElement | null | undefined>,
  contentEl?: MaybeRefOrGetter<HTMLElement | null | undefined>,
  deps?: MaybeRefOrGetter<unknown>[],
) {
  const hasHorizontalOverflow = ref(false)

  function measure() {
    const element = toValue(wrapEl)
    hasHorizontalOverflow.value = !!element
      && element.clientWidth > 0
      && element.scrollWidth > element.clientWidth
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
    measure()
  })

  return { hasHorizontalOverflow, measure }
}
