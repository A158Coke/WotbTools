import { computed, nextTick, ref, watch } from 'vue'
import type { RouteLocationNormalizedLoaded } from 'vue-router'

interface ArmorEqualizerViewer {
  equalizerAvailable?: () => boolean | null
  equalizerHasBonus?: () => boolean | null
  setEqualizer?: (on: boolean) => void
}

/**
 * 装甲查看器的「并驾齐驱」开关状态：可用性/是否有加成从场景 owner 读取，
 * URL `equalize=1` 是唯一开关来源；缺系数时强制回落关闭并保持 fail-closed。
 */
export function useArmorEqualizer(deps: {
  route: RouteLocationNormalizedLoaded
  viewer: () => unknown
  sources: () => unknown[]
  applyShotSetup: (patch: { equalize: boolean }) => void
}) {
  const available = ref<boolean | null>(null)
  const hasBonus = ref<boolean | null>(null)
  const equalizeOn = computed(() => deps.route.query.equalize === '1')

  function refresh(): void {
    const viewer = deps.viewer() as ArmorEqualizerViewer | null
    const state = viewer?.equalizerAvailable?.()
    available.value = state === true || state === false ? state : null
    const bonus = viewer?.equalizerHasBonus?.()
    hasBonus.value = bonus === true || bonus === false ? bonus : null
    if (state === false && deps.route.query.equalize != null) {
      deps.applyShotSetup({ equalize: false })
    }
  }

  function onChange(value: boolean): void {
    deps.applyShotSetup({ equalize: !!value })
  }

  watch(deps.sources, () => { nextTick(refresh) }, { flush: 'post' })

  // 相邻射击导航/前进后退只改 URL 的 equalize 参数（不重建 viewer）：
  // 必须把路由派生的开关同步到场景，否则装甲/热力图/判定仍停在旧模式。
  // setEqualizer 在场景内核里按当前值短路，与 onChange 的显式调用重复也无副作用。
  watch(equalizeOn, (on) => {
    const viewer = deps.viewer() as ArmorEqualizerViewer | null
    viewer?.setEqualizer?.(on)
  })

  return { available, hasBonus, equalizeOn, refresh, onChange }
}