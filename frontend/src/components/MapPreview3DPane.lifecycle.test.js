// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ locale: { value: 'zh' }, t: (k) => k, te: () => false }),
}))

const scene = vi.hoisted(() => {
  const api = {
    setPaused: vi.fn(),
    setFlySpeed: vi.fn(),
    setAnnotations: vi.fn(),
    setAnnotationInteraction: vi.fn(),
    setAnnotationsVisible: vi.fn(),
    loadMapOnly: vi.fn(async () => {}),
    destroy: vi.fn(),
    setQuality: vi.fn(),
    setCam: vi.fn(),
    setMapSpawns: vi.fn(),
    setMobileTouch: vi.fn(),
    refreshSpawnColors: vi.fn(),
    reset: vi.fn(),
    invalidate: vi.fn(),
  }
  return { api, initPlayback: vi.fn(() => api) }
})
vi.mock('../scene/playbackScene.js', () => ({
  initPlayback: scene.initPlayback,
  QUALITY_PRESETS: { low: { label: 'l' }, mid: { label: 'm' } },
}))

vi.mock('../app/featureCapabilities.js', () => ({
  Feature: { PLAYBACK_3D: 'playback3d', PLAYBACK_2D: 'playback2d' },
}))
vi.mock('../composables/useFeatureGate.js', () => ({
  useFeatureGate: () => ({
    availability: () => ({ available: true, pending: false }),
    requireFeature: () => true,
  }),
}))
vi.mock('../scene/webglSupport.js', () => ({
  detectWebGL: () => ({ supported: true, status: 'webgl2' }),
}))
vi.mock('../composables/useSceneFlyControls.ts', () => ({
  useSceneFlyControls: () => ({ stopLoop: vi.fn(), flySpeedIndex: () => 1 }),
}))
vi.mock('../composables/usePlaybackPhoneForm.ts', () => {
  const isPhone = ref(false)
  return { usePlaybackPhoneForm: () => ({ isPhone }), __phoneForm: { isPhone } }
})
vi.mock('../composables/usePlaybackPortraitViewport.ts', () => {
  const isPortrait = ref(false)
  return { usePlaybackPortraitViewport: () => ({ isPortrait }), __portrait: { isPortrait } }
})
vi.mock('../composables/usePlaybackTransport.ts', () => ({
  isInteractiveTarget: () => false,
}))
vi.mock('./Scene3DStatus.vue', () => ({ default: { template: '<div class="s3d-stub" />' } }))
vi.mock('./AnnotationToolbar.vue', () => ({ default: { template: '<div class="at-stub" />' } }))

import MapPreview2DPane from './MapPreview2DPane.vue'
import { mapImages } from '../data/mapImages.js'
import MapPreview3DPane from './MapPreview3DPane.vue'
import { uiProfile } from '../composables/useUiProfile.js'
import { afterEach } from 'vitest'

let wrappers = []
function mountPane(active, extraProps = {}) {
  const wrapper = mount(MapPreview3DPane, {
    props: { mapId: 6, mapName: '矿井阵地', mapKey: 'rudniki', active, ...extraProps },
    attachTo: document.body,
    global: { mocks: { $t: (k) => k } },
  })
  wrappers.push(wrapper)
  return wrapper
}

afterEach(() => {
  for (const w of wrappers.splice(0)) {
    try { w.unmount() } catch {}
  }
})

beforeEach(() => {
  scene.initPlayback.mockClear()
  scene.api.loadMapOnly.mockClear()
  scene.api.destroy.mockClear()
})

it('iOS 地图 2D → 3D → 2D 切换在保留两个 pane 时释放旧全屏并恢复滚动', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone)', maxTouchPoints: 5 })
  vi.stubGlobal('scrollY', 180)
  const restores = []
  const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation((x, y) => {
    restores.push([x, y, !!document.querySelector('.pb-pseudo-fullscreen'),
      document.documentElement.hasAttribute('data-pb-pseudo-fullscreen'), document.body.style.position])
  })
  let wrapper
  try {
    wrapper = mount({
      components: { MapPreview2DPane, MapPreview3DPane },
      props: ['mode'],
      setup: () => ({ basemap: { kind: 'bundled', image: mapImages.erlenberg } }),
      template: `<div>
        <MapPreview3DPane v-show="mode === '3d'" :active="mode === '3d'" :map-id="6" map-key="erlenberg" />
        <MapPreview2DPane v-show="mode === '2d'" :active="mode === '2d'" :basemap="basemap" map-key="erlenberg" />
      </div>`,
    }, {
      props: { mode: '2d' }, attachTo: document.body,
      global: { mocks: { $t: k => k }, stubs: { BattleMap: true } },
    })
    await flushPromises()
    for (const mode of ['2d', '3d']) {
      const pane = wrapper.get(`[data-testid="map-${mode}-pane"]`)
      await pane.get(`[data-testid="map-${mode}-fullscreen"]`).trigger('click')
      expect(pane.classes()).toContain('pb-pseudo-fullscreen')
      expect(document.body.style.position).toBe('fixed')
      await wrapper.setProps({ mode: mode === '2d' ? '3d' : '2d' })
      await flushPromises()
      expect(pane.classes()).not.toContain('pb-pseudo-fullscreen')
      expect(document.body.style.position).toBe('')
      expect(restores.splice(0)).toEqual([[0, 180, false, false, '']])
    }
  } finally {
    wrapper?.unmount()
    scrollTo.mockRestore()
    vi.unstubAllGlobals()
  }
})

describe('MapPreview3DPane 首次激活生命周期', () => {
  it('active=false 挂载：不建场景、不装资产', async () => {
    mountPane(false)
    await flushPromises()
    expect(scene.initPlayback).not.toHaveBeenCalled()
    expect(scene.api.loadMapOnly).not.toHaveBeenCalled()
  })

  it('首次激活（false→true）：创建 + 装载当前图', async () => {
    const wrapper = mountPane(false)
    await flushPromises()
    await wrapper.setProps({ active: true })
    await flushPromises()
    expect(scene.initPlayback).toHaveBeenCalledTimes(1)
    expect(scene.api.loadMapOnly).toHaveBeenCalledTimes(1)
    expect(scene.api.loadMapOnly).toHaveBeenCalledWith({ mapId: 6, mapName: '矿井阵地' })
    expect(scene.api.setPaused).toHaveBeenCalledWith(false)
  })

  it('出生点：装载后按 pane prop 推送内核；点列变化补推（#835）', async () => {
    const points = [{ x: 10, y: -20, name: 'spawn1' }]
    const wrapper = mountPane(true, { spawnPoints: points })
    await flushPromises()
    expect(scene.api.setMapSpawns).toHaveBeenCalledWith(points)
    scene.api.setMapSpawns.mockClear()
    const next = [{ x: 1, y: 2 }, { x: 3, y: 4 }]
    await wrapper.setProps({ spawnPoints: next })
    await flushPromises()
    expect(scene.api.setMapSpawns).toHaveBeenCalledWith(next)
  })

  it('移动端触屏相机契约：建场景即按 isPhone 推送；形态翻转即时同步', async () => {
    const { __phoneForm } = await import('../composables/usePlaybackPhoneForm.ts')
    const wrapper = mountPane(true)
    await flushPromises()
    expect(scene.api.setMobileTouch).toHaveBeenCalledWith(false)
    scene.api.setMobileTouch.mockClear()
    __phoneForm.isPhone.value = true
    await flushPromises()
    expect(scene.api.setMobileTouch).toHaveBeenCalledWith(true)
    __phoneForm.isPhone.value = false
    await flushPromises()
    expect(scene.api.setMobileTouch).toHaveBeenLastCalledWith(false)
    wrapper.unmount()
  })

  it('竖向距离滑条：仅手机横屏渲染；竖屏/桌面不留在可交互 DOM', async () => {
    const { __phoneForm } = await import('../composables/usePlaybackPhoneForm.ts')
    const { __portrait } = await import('../composables/usePlaybackPortraitViewport.ts')
    const slider = () => document.querySelector('[data-testid="scene-distance-slider"]')
    const wrapper = mountPane(true)
    await flushPromises()
    expect(slider()).toBeNull()
    __phoneForm.isPhone.value = true
    __portrait.isPortrait.value = true
    await flushPromises()
    expect(slider()).toBeNull()
    __portrait.isPortrait.value = false
    await flushPromises()
    expect(slider()).not.toBeNull()
    __portrait.isPortrait.value = true
    await flushPromises()
    expect(slider()).toBeNull()
    wrapper.unmount()
  })

  it('后台更新出生点和主题后保留场景，恢复时不重复装图', async () => {
    let visibility = 'visible'
    const getter = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
    const originalProfile = uiProfile.value
    const points = [{ x: 10, y: -20, name: 'spawn1' }]
    const wrapper = mountPane(true, { spawnPoints: points })
    try {
      await flushPromises()
      visibility = 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
      await flushPromises()
      expect(scene.api.setPaused).toHaveBeenLastCalledWith(true)
      const next = [{ x: 1, y: 2, name: 'spawn2' }]
      scene.api.setMapSpawns.mockClear()
      scene.api.refreshSpawnColors.mockClear()
      await wrapper.setProps({ spawnPoints: next })
      uiProfile.value = originalProfile === 'winter' ? 'summer' : 'winter'
      await flushPromises()
      expect(scene.api.setMapSpawns).toHaveBeenLastCalledWith(next)
      expect(scene.api.refreshSpawnColors).toHaveBeenCalledTimes(1)
      expect(scene.api.destroy).not.toHaveBeenCalled()
      expect(scene.api.setPaused).toHaveBeenLastCalledWith(true)
      visibility = 'visible'
      document.dispatchEvent(new Event('visibilitychange'))
      await flushPromises()
      expect(scene.api.setPaused).toHaveBeenLastCalledWith(false)
      expect(scene.initPlayback).toHaveBeenCalledTimes(1)
      expect(scene.api.loadMapOnly).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
      uiProfile.value = originalProfile
      getter.mockRestore()
    }
  })

  it('激活后切走：场景保留暂停，不销毁、不重装；切回不重建不重装', async () => {
    const wrapper = mountPane(true)
    await flushPromises()
    expect(scene.initPlayback).toHaveBeenCalledTimes(1)
    expect(scene.api.loadMapOnly).toHaveBeenCalledTimes(1)
    await wrapper.setProps({ active: false })
    await flushPromises()
    expect(scene.api.destroy).not.toHaveBeenCalled()
    expect(scene.initPlayback).toHaveBeenCalledTimes(1)
    expect(scene.api.loadMapOnly).toHaveBeenCalledTimes(1)
    expect(scene.api.setPaused).toHaveBeenLastCalledWith(true)
    await wrapper.setProps({ active: true })
    await flushPromises()
    expect(scene.initPlayback).toHaveBeenCalledTimes(1)
    expect(scene.api.loadMapOnly).toHaveBeenCalledTimes(1)
    expect(scene.api.setPaused).toHaveBeenLastCalledWith(false)
  })

  it('exports annotations without session-local surfaceY and imports them stripped', async () => {
    const wrapper = mountPane(true)
    await flushPromises()
    const options = scene.initPlayback.mock.calls.at(-1)[3]
    const bridge = {
      type: 'pen', color: '#ff4d4f', width: 3,
      points: [{ x: 0, y: 0, surfaceY: 8 }, { x: 1, y: 1, surfaceY: 8 }],
    }
    options.onAnnotationCommit(bridge)
    await flushPromises()

    const blobs = []
    const createObjectURL = vi.fn((blob) => { blobs.push(blob); return 'blob:surface-export' })
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await wrapper.get('[data-testid="map-3d-export"]').trigger('click')
    expect(blobs).toHaveLength(1)
    const payload = JSON.parse(await blobs[0].text())
    expect(payload.annotations[0].points).toEqual([{ x: 0, y: 0 }, { x: 1, y: 1 }])
    click.mockRestore()
    vi.unstubAllGlobals()

    scene.api.setAnnotations.mockClear()
    const file = new File([JSON.stringify({
      version: 1,
      kind: 'map-preview-annotations',
      mapKey: 'rudniki',
      annotations: [bridge],
    })], 'annotations.json', { type: 'application/json' })
    const input = wrapper.find('input[type="file"]')
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
    await input.trigger('change')
    await flushPromises()
    expect(scene.api.setAnnotations).toHaveBeenLastCalledWith([
      { ...bridge, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
    ])
  })

  it('未激活时换图：只清标注状态，不抢建场景；首次激活装载的是新图', async () => {
    const wrapper = mountPane(false)
    await flushPromises()
    await wrapper.setProps({ mapId: 17, mapName: 'Yukon' })
    await flushPromises()
    expect(scene.initPlayback).not.toHaveBeenCalled()
    expect(scene.api.loadMapOnly).not.toHaveBeenCalled()
    await wrapper.setProps({ active: true })
    await flushPromises()
    expect(scene.api.loadMapOnly).toHaveBeenCalledWith({ mapId: 17, mapName: 'Yukon' })
  })
})

it('does not wake a hidden map during deferred initialization and reuses the scene on visibility changes', async () => {
  let visibility = 'visible'
  const getter = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  const wrapper = mountPane(true)
  visibility = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(scene.initPlayback).not.toHaveBeenCalled()
  visibility = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(scene.initPlayback).toHaveBeenCalledTimes(1)
  expect(scene.api.loadMapOnly).toHaveBeenCalledTimes(1)
  visibility = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(scene.api.setPaused).toHaveBeenLastCalledWith(true)
  await wrapper.setProps({ active: false })
  visibility = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(scene.api.setPaused).toHaveBeenLastCalledWith(true)
  await wrapper.setProps({ active: true })
  await flushPromises()
  expect(scene.api.setPaused).toHaveBeenLastCalledWith(false)
  expect(scene.initPlayback).toHaveBeenCalledTimes(1)
  expect(scene.api.loadMapOnly).toHaveBeenCalledTimes(1)
  getter.mockRestore()
})
