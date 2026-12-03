import { computed, nextTick, ref, watch } from 'vue'
import type { ComponentPublicInstance, ComputedRef, Ref } from 'vue'
import { useResizeObserver } from '@vueuse/core'

export interface SceneDistEdgeState {
  /** 全屏且远近滑块实际显示：根节点据此给滑块让列。 */
  sceneDistEdge: ComputedRef<boolean>
  /** 模板里 SceneDistanceSlider 的组件实例，用于测量真实渲染宽度。 */
  sceneDistSlider: Ref<ComponentPublicInstance | null>
  /** 写到根节点的 CSS 变量；未测量时不输出，由 CSS 回退到最小可点宽度。 */
  sceneDistCssVars: ComputedRef<Record<string, string>>
}

/**
 * 全屏且远近滑块显示时，右侧队伍栏与顶部 HUD 需要按滑块真实宽度让列。
 * 宽度随标签语言/字号变化，因此测量真实元素；未测量时由 CSS 回退到最小可点宽度。
 */
export function useSceneDistEdge(
  isFullscreen: Readonly<Ref<boolean>>,
  sceneDistVisible: Readonly<Ref<boolean>>,
): SceneDistEdgeState {
  const sceneDistSlider = ref<ComponentPublicInstance | null>(null)
  const sceneDistWidth = ref(0)
  const sceneDistEdge = computed(() => isFullscreen.value && sceneDistVisible.value)

  function measure(): void {
    const el = sceneDistVisible.value ? sceneDistSlider.value?.$el : null
    sceneDistWidth.value = el instanceof HTMLElement ? Math.ceil(el.getBoundingClientRect().width) : 0
  }

  watch([sceneDistVisible, sceneDistSlider], async () => {
    await nextTick()
    measure()
  }, { flush: 'post' })
  useResizeObserver(() => (sceneDistVisible.value ? (sceneDistSlider.value?.$el ?? null) : null), measure)

  // 让列宽跟随滑块真实渲染宽度（标签语言/字号会改变宽度）；未测量时不输出变量。
  const sceneDistCssVars = computed<Record<string, string>>(() => {
    const cssVars: Record<string, string> = {}
    if (sceneDistWidth.value > 0) {
      cssVars['--pb-scene-dist-width'] = `${sceneDistWidth.value}px`
    }
    return cssVars
  })

  return { sceneDistEdge, sceneDistSlider, sceneDistCssVars }
}
