import { describe, expect, it, vi } from 'vitest'
import { nextTick, reactive } from 'vue'
import { useArmorEqualizer } from '../../composables/useArmorEqualizer'

function setup(initialQuery: Record<string, string>) {
  const route = reactive({ query: { ...initialQuery } })
  const viewer = {
    equalizerAvailable: () => true,
    equalizerHasBonus: () => true,
    setEqualizer: vi.fn(),
  }
  const applyShotSetup = vi.fn()
  const state = useArmorEqualizer({
    route: route as never,
    viewer: () => viewer,
    sources: () => [],
    applyShotSetup,
  })
  return { route, viewer, applyShotSetup, state }
}

describe('useArmorEqualizer（URL 派生开关 → 场景同步）', () => {
  it('相邻射击导航只改 equalize 参数时调用 viewer.setEqualizer', async () => {
    const { route, viewer } = setup({ equalize: '1' })
    await nextTick()
    route.query = { equalize: '0' }
    await nextTick()
    expect(viewer.setEqualizer).toHaveBeenLastCalledWith(false)
    route.query = {}
    await nextTick()
    expect(viewer.setEqualizer).toHaveBeenLastCalledWith(false)
    route.query = { equalize: '1' }
    await nextTick()
    expect(viewer.setEqualizer).toHaveBeenLastCalledWith(true)
  })

  it('checkbox 走 applyShotSetup（写 URL），视图同步由路由 watcher 统一负责', async () => {
    const { viewer, applyShotSetup, state } = setup({})
    state.onChange(true)
    expect(applyShotSetup).toHaveBeenCalledWith({ equalize: true })
    await nextTick()
    expect(viewer.setEqualizer).not.toHaveBeenCalled()
  })
})