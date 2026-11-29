// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ORIGIN = 'https://assets.example.com'

const PAIR = {
  from: { dataset: '11.21.0_1', release: '20261120-aaaa', manifestSha256: 'a'.repeat(64) },
  to: { dataset: '11.22.0', release: '20261126-bbbb', manifestSha256: 'b'.repeat(64) },
  path: '11.21.0_1/20261120-aaaa/11.22.0/20261126-bbbb',
}
const INDEX = {
  schema: 1, default: '11.22.0',
  datasets: [PAIR.from, PAIR.to].map(side => ({ id: side.dataset, label: side.dataset,
    release: side.release, manifest_sha256: side.manifestSha256, status: 'active',
    content_digest: `sha256:${side.manifestSha256}` })),
}

async function load({ url = '/', origin = ORIGIN, fetchImpl = null } = {}) {
  vi.resetModules()
  vi.stubEnv('VITE_ASSET_BASE_URL', origin)
  localStorage.clear()
  window.history.replaceState({}, '', url)
  if (fetchImpl) vi.stubGlobal('fetch', fetchImpl)
  return import('./useVersionDiff.js')
}

function catalogFetch(doc = INDEX) {
  return vi.fn(async () => ({ ok: true, json: async () => doc }))
}

describe('useVersionDiff', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('builds dataset and pair asset urls from the asset origin', async () => {
    const {
      datasetAssetUrl, datasetCoverUrl, datasetMap2dUrl, datasetTankImageUrl, pairAssetUrl,
    } = await load()
    expect(datasetAssetUrl('11.21.0_1', '/tank_images/42.webp'))
      .toBe(`${ORIGIN}/v/11.21.0_1/tank_images/42.webp`)
    expect(datasetAssetUrl('11.22.0', 'tank_images/42.webp'))
      .toBe(`${ORIGIN}/v/11.22.0/tank_images/42.webp`)
    expect(datasetTankImageUrl('11.21.0_1', 42))
      .toBe(`${ORIGIN}/v/11.21.0_1/tank_images/42.webp`)
    expect(datasetMap2dUrl('11.22.0', 'karelia'))
      .toBe(`${ORIGIN}/v/11.22.0/map2d/karelia.webp`)
    expect(datasetCoverUrl('11.22.0', 'karelia'))
      .toBe(`${ORIGIN}/v/11.22.0/cover/karelia.webp`)
    expect(pairAssetUrl(PAIR, 'summary.json'))
      .toBe(`${ORIGIN}/compare/v1/${PAIR.path}/summary.json`)
  })

  it('strips a versioned ?assets= origin before building urls', async () => {
    const { datasetAssetUrl, diffOrigin } = await load({
      url: `/?assets=${ORIGIN}/v/11.21.0`,
    })
    expect(diffOrigin()).toBe(ORIGIN)
    expect(datasetAssetUrl('11.22.0', '/map2d/karelia.webp'))
      .toBe(`${ORIGIN}/v/11.22.0/map2d/karelia.webp`)
  })

  it('loads and validates the catalog once, then serves it from cache', async () => {
    const fetchMock = catalogFetch()
    const { loadVersionDiffCatalog, versionDiffCatalogState } = await load({ fetchImpl: fetchMock })

    const state = await loadVersionDiffCatalog()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(`${ORIGIN}/versions.json`, { cache: 'no-cache' })
    expect(state.status).toBe('ready')
    expect(state.versions.map(version => version.id)).toEqual(['11.21.0_1', '11.22.0'])
    expect(versionDiffCatalogState.value).toBe(state)

    await loadVersionDiffCatalog()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('refetches the catalog when forced', async () => {
    const fetchMock = catalogFetch()
    const { loadVersionDiffCatalog } = await load({ fetchImpl: fetchMock })
    await loadVersionDiffCatalog()
    await loadVersionDiffCatalog({ force: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('rejects an unsupported catalog schema instead of treating it as empty', async () => {
    const fetchMock = catalogFetch({ schema: 2, datasets: [] })
    const { loadVersionDiffCatalog } = await load({ fetchImpl: fetchMock })
    const state = await loadVersionDiffCatalog()
    expect(state.status).toBe('error')
    expect(state.versions).toEqual([])
    expect(state.error).toContain('schema')
  })

  it('rejects missing or invalid versions and builds ordered requests for non-adjacent releases', async () => {
    const [baseline, target] = INDEX.datasets
    const preview = { ...baseline, id: '11.4.0.138-r5', release: 'test-r5', variant: 'preview' }
    const revoked = { ...target, id: '11.20.0', status: 'revoked' }
    const { loadVersionDiffCatalog, createDiffPair, pairAssetUrl } = await load({ fetchImpl: catalogFetch({
      ...INDEX, datasets: [baseline, revoked, preview, target],
    }) })
    const state = await loadVersionDiffCatalog()
    expect(state.versions).toEqual([baseline, preview, target])
    expect(pairAssetUrl(createDiffPair(target, preview), 'summary.json')).toBe(
      `${ORIGIN}/compare/v1/11.22.0/20261126-bbbb/11.4.0.138-r5/test-r5/summary.json`)
    for (const version of [{ release: '' }, { release: 123 }, { manifest_sha256: 'bad' }]) {
      const bad = await load({ fetchImpl: catalogFetch({ ...INDEX, datasets: [{ ...baseline, ...version }] }) })
      expect((await bad.loadVersionDiffCatalog()).status).toBe('error')
    }
  })

  it('surfaces HTTP errors without wedging the loader', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 503 }))
    const { loadVersionDiffCatalog } = await load({ fetchImpl: fetchMock })
    const state = await loadVersionDiffCatalog()
    expect(state.status).toBe('error')
    expect(state.error).toContain('HTTP 503')

    const retry = vi.fn(async () => ({ ok: true, json: async () => INDEX }))
    vi.stubGlobal('fetch', retry)
    const again = await loadVersionDiffCatalog()
    expect(again.status).toBe('ready')
  })

  const SUMMARY = {
    schema: 1,
    pair: {
      from: PAIR.from,
      to: PAIR.to,
    },
    tanks: [],
  }
  it('fetches per-pair summary, tank and map documents by relative path', async () => {
    const docs = {
      [`${ORIGIN}/compare/v1/${PAIR.path}/summary.json`]: SUMMARY,
      [`${ORIGIN}/compare/v1/${PAIR.path}/tanks/42.json`]: { tankId: 42 },
      [`${ORIGIN}/compare/v1/${PAIR.path}/maps/7.json`]: { mapId: 7 },
    }
    const fetchMock = vi.fn(async url => ({ ok: true, json: async () => docs[url] }))
    const { fetchPairSummary, fetchTankDiff, fetchMapDiff } = await load({ fetchImpl: fetchMock })

    await expect(fetchPairSummary(PAIR)).resolves.toEqual(SUMMARY)
    await expect(fetchTankDiff(PAIR, 42)).resolves.toEqual({ tankId: 42 })
    await expect(fetchMapDiff(PAIR, 7)).resolves.toEqual({ mapId: 7 })
  })

  it('rejects a summary whose pair identity is stale or missing', async () => {
    const stale = {
      ...SUMMARY,
      pair: { from: { dataset: '11.21.0_1', release: '20261110-old' }, to: SUMMARY.pair.to },
    }
    const fetchStale = vi.fn(async () => ({ ok: true, json: async () => stale }))
    const staleLoad = await load({ fetchImpl: fetchStale })
    await expect(staleLoad.fetchPairSummary(PAIR)).rejects.toThrow('版本身份')

    const missing = vi.fn(async () => ({ ok: true, json: async () => ({ schema: 1, tanks: [] }) }))
    const missingLoad = await load({ fetchImpl: missing })
    await expect(missingLoad.fetchPairSummary(PAIR)).rejects.toThrow('版本身份')

    // 两侧都省略 release：不能因为 undefined === undefined 就放行（与门禁同一口径）。
    const noRelease = {
      schema: 1,
      pair: { from: { dataset: '11.21.0_1' }, to: { dataset: '11.22.0' } },
    }
    const noReleaseFetch = vi.fn(async () => ({ ok: true, json: async () => noRelease }))
    const noReleaseLoad = await load({ fetchImpl: noReleaseFetch })
    await expect(noReleaseLoad.fetchPairSummary(PAIR)).rejects.toThrow('版本身份')
  })

  it('fetches per-version tank documents and crop metadata for the comparison viewer', async () => {
    const docs = {
      [`${ORIGIN}/v/11.22.0/tank/16257.json`]: { tankId: 16257, armor_model: { hull: { plates: { 1: 50 } } } },
      [`${ORIGIN}/v/11.21.0_1/tank_images/crops.json`]: { icons: { 16257: { canvas_w: 256, x: 0, y: 0, w: 200, h: 90 } } },
      [`${ORIGIN}/v/11.22.0/tank_images/crops.json`]: { note: 'no icons block' },
    }
    const fetchMock = vi.fn(async url => ({ ok: true, json: async () => docs[url] }))
    const { fetchDatasetTank, fetchDatasetTankCrops } = await load({ fetchImpl: fetchMock })

    await expect(fetchDatasetTank('11.22.0', 16257)).resolves.toMatchObject({ tankId: 16257 })
    expect(fetchMock).toHaveBeenCalledWith(`${ORIGIN}/v/11.22.0/tank/16257.json`, { cache: 'no-cache' })
    await expect(fetchDatasetTankCrops('11.21.0_1')).resolves.toEqual({
      16257: { canvas_w: 256, x: 0, y: 0, w: 200, h: 90 },
    })
    await expect(fetchDatasetTankCrops('11.22.0')).resolves.toEqual({})
  })

  it('only hands pack-relative collision/model paths to the armor comparison viewer', async () => {
    const { datasetTankModelUrl } = await load()
    expect(datasetTankModelUrl('11.22.0', '/glb/16257/collision.glb'))
      .toBe(`${ORIGIN}/v/11.22.0/glb/16257/collision.glb`)
    expect(datasetTankModelUrl('11.22.0', '/glb/16257/model.glb'))
      .toBe(`${ORIGIN}/v/11.22.0/glb/16257/model.glb`)
    for (const bad of [undefined, '', '/tank/16257.json', '/glb/16257/other.glb', '/glb/x/collision.glb',
      '/glb/16257/collision.glb?x=1', 'https://evil.example.com/glb/1/collision.glb']) {
      expect(() => datasetTankModelUrl('11.22.0', bad), String(bad)).toThrow('model path')
    }
  })

  it('rejects a summary with an unsupported schema', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ schema: 9 }) }))
    const { fetchPairSummary } = await load({ fetchImpl: fetchMock })
    await expect(fetchPairSummary(PAIR)).rejects.toThrow('schema')
  })

  it('fails closed when no asset origin is configured', async () => {
    const fetchMock = vi.fn()
    const { loadVersionDiffCatalog } = await load({ origin: '', fetchImpl: fetchMock })
    const state = await loadVersionDiffCatalog()
    expect(state.status).toBe('error')
    expect(state.error).toContain('asset origin')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})