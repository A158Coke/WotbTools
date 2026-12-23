// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  android: true,
  base: 'https://assets.test',
  connectivity: 'offline',
  settled: true,
}))
const notices = vi.hoisted(() => ({ show: vi.fn() }))

vi.mock('../platform/runtime.js', async importOriginal => ({
  ...(await importOriginal()),
  isAndroidRuntime: () => state.android,
}))
vi.mock('./assetBase.js', () => ({ assetBase: () => state.base }))
vi.mock('../composables/useConnectivity.js', async () => {
  const { ref } = await import('vue')
  return {
    useConnectivity: () => ({
      connectivity: ref(state.connectivity),
      settled: ref(state.settled),
      whenSettled: () => Promise.resolve(),
    }),
  }
})
vi.mock('../composables/useConnectivityNotice.js', () => ({
  showConnectivityNotice: notices.show,
}))

import { assetProvider } from './assetProvider.js'

describe('assetProvider.imageUrl（装饰图无副作用 URL）', () => {
  beforeEach(() => {
    state.android = true
    state.base = 'https://assets.test'
    state.connectivity = 'offline'
    state.settled = true
    notices.show.mockClear()
  })

  it('tracks the dataset for cache identity without requesting network access while offline', () => {
    for (const base of ['', '/agent-assets/v/old', '/agent-assets/v/next', '/agent-assets/v/old']) {
      state.base = base
      expect(assetProvider.datasetKey()).toBe(base)
    }
    expect(notices.show).not.toHaveBeenCalled()
  })

  it('routes only production metadata and small artwork to Ali, including pinned datasets', () => {
    state.android = false
    const cloud = 'https://wotbtools.com/cloud'
    const small = 'https://assets.wotbtools.com/web/g2'
    for (const suffix of ['', '/v/11.22.0_2', '/v/11.4.0.138-r5']) {
      state.base = cloud + suffix
      for (const path of ['/tank/1.json?rev=42', '/data/item.pb', '/cover/a.webp', '/tank_images/1.webp', '/ui/sub/i.webp']) {
        expect(assetProvider.url(path)).toBe(small + suffix + path)
        expect(assetProvider.imageUrl(path)).toBe(small + suffix + path)
      }
      for (const path of ['/map2d/a.webp', '/map/a/scenery.glb', '/glb/1/texture.webp', '/sound/a.ogg', '/map/a?x=.json']) {
        expect(assetProvider.url(path)).toBe(state.base + path)
      }
    }
    for (const alias of ['11.4.0.130', '11.4.0.138']) {
      state.base = cloud + '/v/' + alias
      expect(assetProvider.url('/version.json')).toBe(small + '/v/11.4.0.138-r5/version.json')
    }
    for (const base of ['/agent-assets', cloud + '-other', 'https://custom.test/cloud']) {
      state.base = base
      expect(assetProvider.url('/index.json')).toBe(base + '/index.json')
    }
  })

  it('pairs the latest catalog and previous metadata with immutable previous binaries', () => {
    state.android = false
    const cloud = 'https://wotbtools.com/cloud'
    const latest = 'https://assets.wotbtools.com/web/g3'
    const previous = '/v/11.4.0.138-r5-previous'
    state.base = cloud
    expect(assetProvider.url('/versions.json?rev=2')).toBe(latest + '/versions.json?rev=2')
    state.base += previous
    expect(assetProvider.url('/manifest.json')).toBe(latest + previous + '/manifest.json')
    expect(assetProvider.imageUrl('/tank_images/1.webp')).toBe(latest + previous + '/tank_images/1.webp')
    expect(assetProvider.url('/glb/513/model.glb?rev=2')).toBe(
      cloud + '/v/11.4.0.138-r5-previous-20261216-full1/glb/513/model.glb?rev=2',
    )
  })

  it('Android 离线时返回 null，且不触发 3D 门禁提示', () => {
    expect(assetProvider.imageUrl('/ui/flags/flag_tutor-tank_usa@2x.webp')).toBeNull()
    expect(notices.show).not.toHaveBeenCalled()
  })

  it('Android 在线时返回资产 origin URL', () => {
    state.connectivity = 'online'
    expect(assetProvider.imageUrl('/ui/flags/flag_tutor-tank_usa@2x.webp'))
      .toBe('https://assets.test/ui/flags/flag_tutor-tank_usa@2x.webp')
    expect(notices.show).not.toHaveBeenCalled()
  })

  it('Web 不检查 PLAYBACK_3D 门禁', () => {
    state.android = false
    expect(assetProvider.imageUrl('/ui/flags/flag_tutor-tank_usa@2x.webp'))
      .toBe('https://assets.test/ui/flags/flag_tutor-tank_usa@2x.webp')
    expect(notices.show).not.toHaveBeenCalled()
  })

  it('资产源未配置时返回 null', () => {
    state.base = ''
    expect(assetProvider.imageUrl('/ui/flags/flag_tutor-tank_usa@2x.webp')).toBeNull()
    expect(notices.show).not.toHaveBeenCalled()
  })

  it('真正的 3D 资产 url() 仍走 requireFeature 并给出统一提示', () => {
    expect(() => assetProvider.url('/glb/1/model.glb')).toThrow('NETWORK_ERROR')
    expect(notices.show).toHaveBeenCalledTimes(1)
  })
})
