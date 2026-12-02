import { computed, nextTick, ref, watch } from 'vue'
import { useResizeObserver } from '@vueuse/core'

/**
 * 全屏且远近滑块显示时，右侧队伍栏与顶部 HUD 需要按滑块真实宽度让列。
 * 宽度随标签语言/字号变化，因此测量真实元素；未测量时由 CSS 回退到最小可点宽度。
 */
export function useSceneDistEdge(isFullscreen, sceneDistVisible) {
  const sceneDistSlider = ref(null)
  const sceneDistWidth = ref(0)
  const sceneDistEdge = computed(() => isFullscreen.value && sceneDistVisible.value)
  const measure = () => {
    const el = sceneDistVisible.value ? sceneDistSlider.value?.$el : null
    sceneDistWidth.value = el instanceof HTMLElement ? Math.ceil(el.getBoundingClientRect().width) : 0
  }
  watch([sceneDistVisible, sceneDistSlider], async () => {
    await nextTick()
    measure()
  }, { flush: 'post' })
  useResizeObserver(() => (sceneDistVisible.value ? sceneDistSlider.value?.$el : null), measure)
  const sceneDistCssVars = computed(() => (sceneDistWidth.value > 0
    ? { '--pb-scene-dist-width': `${sceneDistWidth.value}px` }
    : {}))
  return { sceneDistEdge, sceneDistSlider, sceneDistCssVars }
}
