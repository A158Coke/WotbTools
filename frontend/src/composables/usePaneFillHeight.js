import { onBeforeUnmount, onMounted, ref } from 'vue'
import { isElementFullscreen } from '../shared/fullscreen.js'
import { getScrollRoot } from '../shared/scrollRoot.js'

export function bottomSafeAreaHeight(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc?.body) return 0
  const probe = doc.createElement('div')
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;padding-bottom:env(safe-area-inset-bottom)'
  doc.body.appendChild(probe)
  const value = parseFloat(getComputedStyle(probe).paddingBottom) || 0
  probe.remove()
  return Math.max(0, value)
}

export function usePaneFillHeight(targetRef) {
  const height = ref('480px')

  function measure() {
    const el = targetRef.value
    if (!el) return
    const viewportH = window.visualViewport?.height || window.innerHeight
    if (isElementFullscreen(el)) {
      height.value = `${Math.floor(viewportH)}px`
      return
    }
    const main = getScrollRoot()
    // 使用内容中的布局位置。页面滚到中段时重新测量，也仍以同一位置计算。
    const top = el.getBoundingClientRect().top + (main ? main.scrollTop : window.scrollY)
    // 桌面端固定外壳：底栏固定占高，以主区域底边为界
    const bottom = Math.min(viewportH, main?.getBoundingClientRect().bottom ?? viewportH)
    height.value = `${Math.max(240, Math.floor(bottom - top - (main ? 0 : bottomSafeAreaHeight())))}px`
  }

  let observer = null
  let frame = 0
  function scheduleMeasure() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      measure()
    })
  }
  onMounted(() => {
    measure()
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(scheduleMeasure)
      const main = targetRef.value?.closest('.app-main')
      if (main) observer.observe(main)
      if (targetRef.value?.parentElement) observer.observe(targetRef.value.parentElement)
    }
    window.addEventListener('resize', measure)
    document.addEventListener('fullscreenchange', measure)
    window.visualViewport?.addEventListener?.('resize', scheduleMeasure)
    window.visualViewport?.addEventListener?.('scroll', scheduleMeasure)
  })
  onBeforeUnmount(() => {
    cancelAnimationFrame(frame)
    observer?.disconnect()
    observer = null
    window.removeEventListener('resize', measure)
    document.removeEventListener('fullscreenchange', measure)
    window.visualViewport?.removeEventListener?.('resize', scheduleMeasure)
    window.visualViewport?.removeEventListener?.('scroll', scheduleMeasure)
  })

  return { height, measure }
}
