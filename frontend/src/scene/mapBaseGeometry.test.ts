import { afterEach, describe, expect, it, vi } from 'vitest'
import { __resetAssetBaseForTests } from './assetBase.js'
import { assetProvider } from './assetProvider.js'
import { mapBases } from '../data/mapBases.js'
import { basesForVariant, loadMapBases } from './mapBaseGeometry.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  __resetAssetBaseForTests()
})

const assault = [{ x: 2, y: 3, radius: null }]
const dataset = {
  supremacy: [{ baseId: 'B', x: 44, y: 18, radius: 15 }], assault: [],
  variants: { nt1: { supremacy: [], assault } },
}

describe('dataset map geometry', () => {
  it('requests the selected origin and dataset through the real asset provider', async () => {
    vi.stubGlobal('location', new URL('https://app.test/?assets=https://assets.test/cloud&data=11.4.0.138-r5'))
    const fetch = vi.fn(async () => Response.json(dataset))
    vi.stubGlobal('fetch', fetch)
    const preview = new AbortController()
    const result = await loadMapBases('picada', preview.signal, true)
    expect(result).toEqual(dataset)
    expect(fetch).toHaveBeenCalledWith('https://assets.test/cloud/v/11.4.0.138-r5/map/picada/bases.json', expect.anything())
    expect(await loadMapBases('picada', new AbortController().signal)).toBe(result)
    expect(fetch).toHaveBeenCalledTimes(1)
    preview.abort()
  })

  it('shares the full dataset result across preview and 3D until navigation, scoped by dataset URL', async () => {
    const preview = new AbortController()
    const scene = new AbortController()
    const url = vi.spyOn(assetProvider, 'url').mockImplementation(p => '/v/ot' + p)
    const json = vi.spyOn(assetProvider, 'json').mockResolvedValueOnce(dataset).mockRejectedValue(new Error('404'))
    const request = loadMapBases('neptune', preview.signal, true)
    const result = await loadMapBases('neptune', scene.signal)
    expect(await request).toEqual(dataset)
    expect(result).toEqual(dataset)
    expect(basesForVariant(result, 'nt1')).toEqual({ supremacy: [], assault })
    expect(json).toHaveBeenCalledTimes(1)
    expect(json).toHaveBeenCalledWith('/map/neptune/bases.json', expect.objectContaining({ signal: preview.signal }))
    url.mockImplementation(p => '/v/stable' + p)
    expect(await loadMapBases('neptune', scene.signal)).toEqual(mapBases.neptune)
    preview.abort()
    url.mockImplementation(p => '/v/ot' + p)
    expect(await loadMapBases('neptune', scene.signal)).toEqual(mapBases.neptune)
    expect(json).toHaveBeenCalledTimes(3)
  })

  it.each([
    { supremacy: [] }, { assault: [] }, { supremacy: [], assault: [{ x: null, y: 1 }] },
    { ...dataset, variants: { nt1: {} } }, { ...dataset, supremacy: [{ x: 1, y: 2 }] },
    { ...dataset, supremacy: [...dataset.supremacy, ...dataset.supremacy] },
    { ...dataset, assault: [{ x: 1, y: 2, radius: -1 }] },
  ])('rejects a partial or invalid document as a unit (%#)', async doc => {
    vi.spyOn(assetProvider, 'url').mockImplementation(p => '/v/ot' + p)
    vi.spyOn(assetProvider, 'json').mockResolvedValue(doc)
    expect(await loadMapBases('picada', new AbortController().signal)).toEqual(mapBases.picada)
  })

  it('uses bundled geometry after a network failure and leaves unknown maps empty', async () => {
    vi.spyOn(assetProvider, 'url').mockImplementation(p => '/v/old' + p)
    vi.spyOn(assetProvider, 'json').mockRejectedValue(new TypeError('network'))
    const { signal } = new AbortController()
    expect(await loadMapBases('picada', signal)).toEqual(mapBases.picada)
    expect(await loadMapBases('missing', signal)).toBeNull()
  })
})
