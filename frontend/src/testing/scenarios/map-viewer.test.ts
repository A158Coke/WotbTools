import { describe, expect, it, vi } from 'vitest'
import { createPlaybackStore } from '../../scene/playbackStore.js'
import type { MapWorldLoaderState } from '../../scene/playback/mapWorldLoader.js'
import { createAssetSlots } from '../../scene/playback/util.js'
import { install } from './map-viewer.js'
import { mapObserver } from './mapObserver.js'

vi.mock('./viewerAssets.js', () => ({ readViewerAssets: async () => ({ datasetId: 'one' }) }))

function setup() {
  const target = { id: 'test', mapKey: 'fort', mapId: 8, variantId: 8, requiredLayers: ['terrain'] }
  const navigate = vi.fn(async () => {})
  const fail = vi.fn(), emit = vi.fn(), end = vi.fn()
  const dispose = install({
    task: { scenario: 'map-viewer', controlMode: 'ui', quality: 'low', staticMs: 5000, camera: 'top',
      assets: { datasetId: 'one', release: '', contentDigest: '', manifestSha256: '' },
      targets: [target], activityPolicy: 'continuous-test' },
    signal: new AbortController().signal, bind: vi.fn(), begin: () => ({ epoch: 1, emit, end }),
    fail, finish: vi.fn(), read: vi.fn(),
  })
  const page = {
    available: () => true, navigate,
    selected: () => ({ mapKey: 'fort', mapId: 8, variantId: 8, mode: '3d' }),
  }
  return { dispose, page, fail, emit, end }
}

describe('map preview observation', () => {
  it('refuses an unresolvable explicit variant and never drives the UI', async () => {
    const { dispose, page, fail } = setup()
    mapObserver!.catalog({ ...page, available: () => false })
    expect(fail).toHaveBeenCalledWith('unsupported-map')
    expect(page.navigate).not.toHaveBeenCalled()
    await dispose()
  })

  it('releases the old owner only after the real slot discards its late result', async () => {
    const { dispose, page, emit, end } = setup()
    const store = createPlaybackStore()
    const controller = new AbortController()
    const slots = createAssetSlots(1)
    const discard = vi.fn()
    let complete!: (value: string) => void
    const decoding = slots.run(controller.signal, () => new Promise<string>(resolve => { complete = resolve }), discard)
    mapObserver!.catalog(page)
    mapObserver!.load(store, () => {
      controller.abort()
      mapObserver!.release(store)
    })
    const world = mapObserver!.world(store, controller.signal, 2, {} as MapWorldLoaderState, slots.counts)!
    const shutdown = dispose()
    await expect(decoding).rejects.toMatchObject({ name: 'AbortError' })
    world.done()
    expect(slots.counts().draining).toBe(1)
    expect(end).toHaveBeenCalledWith('cancelled', 'map-released')
    expect(emit.mock.calls.some(([name]) => name === 'map.settled')).toBe(false)
    complete('late')
    await shutdown
    expect(discard).toHaveBeenCalledWith('late')
    expect(emit).toHaveBeenLastCalledWith('map.settled', {
      active: 0, waiting: 0, draining: 0, aborted: true, disposed: true,
    })
    expect(page.navigate).not.toHaveBeenCalled()
    expect(mapObserver).toBeUndefined()
  })
})
