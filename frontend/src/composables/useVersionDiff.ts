import { routeAssetUrl } from '../scene/assetRoute.js'
import { ref } from 'vue'
import { assetOrigin, stripDatasetSuffix } from '../scene/assetBase.js'
import { matchingTopConfig } from '../components/version-diff/versionDiffParameterRows.js'
import { loadDataVersionCatalog } from './useDataVersion.js'
import type { DatasetEntry } from './useDataVersion.js'
import { computeVersionSummary, readVersionDetail } from '../version-compare/compareClient.js'
import type { CompareIdentity } from '../version-compare/protocol.js'

/** The comparison worker uses the versions and manifests published by the asset origin. */
const CATALOG_SCHEMA = 1

export interface DiffItemFile {
  name: string
  added?: number
  removed?: number
  changed?: number
  schema?: { added?: Record<string, unknown>; removed?: Record<string, unknown> }
  [key: string]: unknown
}

export interface DiffCounts {
  items?: { files?: Record<string, Omit<DiffItemFile, 'name'>>; techTree?: Record<string, boolean | number> }
  schema?: { added?: Record<string, number>; removed?: Record<string, number> }
  presentation?: Record<string, unknown>
  artifacts?: Record<string, unknown>
  tanks?: { technicalOnly?: number; [key: string]: unknown }
  [key: string]: unknown
}

export interface DiffPairSide { dataset: string; release?: string; label?: string; manifestSha256?: string; contentDigest?: string; [key: string]: unknown }
export interface DiffPair {
  id: string
  path: string
  from: DiffPairSide
  to: DiffPairSide
  counts: Record<string, unknown>
  [key: string]: unknown
}
export type CatalogStatus = 'idle' | 'loading' | 'ready' | 'error'
export interface ComparisonVersion extends DatasetEntry { release: string; manifest_sha256: string }
export interface CatalogState { status: CatalogStatus; versions: ComparisonVersion[]; defaultId: string | null; error: string | null }

const state = ref<CatalogState>({ status: 'idle', versions: [], defaultId: null, error: null })
let inflight: Promise<CatalogState> | null = null

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function diffOrigin() {
  const origin = stripDatasetSuffix(assetOrigin())
  if (!origin) throw new Error('asset origin is not configured')
  return origin
}

export function datasetAssetUrl(datasetId: string, path: string) {
  const suffix = path.startsWith('/') ? path : `/${path}`
  return routeAssetUrl(`${diffOrigin()}/v/${encodeURIComponent(datasetId)}${suffix}`)
}

// 版本对比必须按「对比目标 dataset」取图，不能走当前选中 dataset 的 assetProvider。
export function datasetTankImageUrl(datasetId: string, tankId: string | number) {
  return datasetAssetUrl(datasetId, `/tank_images/${encodeURIComponent(tankId)}.webp`)
}

export function datasetMap2dUrl(datasetId: string, key: string) {
  return datasetAssetUrl(datasetId, `/map2d/${encodeURIComponent(key)}.webp`)
}

export function datasetCoverUrl(datasetId: string, key: string) {
  return datasetAssetUrl(datasetId, `/cover/${encodeURIComponent(key)}.webp`)
}

function comparisonSides(pair: DiffPair): [CompareIdentity, CompareIdentity] {
  function identity(side: DiffPairSide): CompareIdentity {
    const { dataset, release, manifestSha256, contentDigest } = side
    if (!release || !manifestSha256 || !contentDigest) throw new Error(`${dataset}: 缺少比较所需的版本身份`)
    return { dataset, release, manifestSha256, contentDigest }
  }
  return [identity(pair.from), identity(pair.to)]
}

function comparableVersion(entry: DatasetEntry): entry is ComparisonVersion {
  return typeof entry.release === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(entry.release)
    && typeof entry.manifest_sha256 === 'string' && /^[0-9a-f]{64}$/.test(entry.manifest_sha256)
}

export function createDiffPair(from: ComparisonVersion, to: ComparisonVersion): DiffPair {
  return {
    id: `${from.id}__${to.id}`,
    path: `${from.id}/${from.release}/${to.id}/${to.release}`,
    from: { dataset: from.id, release: from.release, label: from.label, manifestSha256: from.manifest_sha256, contentDigest: from.content_digest },
    to: { dataset: to.id, release: to.release, label: to.label, manifestSha256: to.manifest_sha256, contentDigest: to.content_digest },
    counts: {},
  }
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { cache: 'no-cache' })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response.json()
}

export function loadVersionDiffCatalog({ force = false }: { force?: boolean } = {}): Promise<CatalogState> {
  if (inflight) return inflight
  if (state.value.status === 'ready' && !force) return Promise.resolve(state.value)
  state.value = { ...state.value, status: 'loading', error: null }
  inflight = loadDataVersionCatalog({ force }).then(catalog => {
    if (catalog.status !== 'ready') throw new Error(catalog.error || 'asset origin is not configured')
    const visible = catalog.datasets.filter(entry => entry.status !== 'revoked')
    const versions = visible.filter(comparableVersion)
    if (versions.length !== visible.length || versions.length !== new Set(versions.map(entry => entry.id)).size) {
      throw new Error('versions.json 含无效或重复的比较版本')
    }
    state.value = { status: 'ready', versions, defaultId: catalog.defaultId, error: null }
    return state.value
  }).catch((error: unknown) => {
    state.value = { status: 'error', versions: [], defaultId: null, error: String(error instanceof Error ? error.message : error) }
    return state.value
  }).finally(() => { inflight = null })
  return inflight
}

export async function fetchPairSummary(pair: DiffPair): Promise<Record<string, unknown>> {
  return computeVersionSummary(diffOrigin(), comparisonSides(pair)).then((summary) => {
    if (!isRecord(summary) || summary.schema !== CATALOG_SCHEMA) throw new Error('summary.json schema 不支持')
    // 目录与 summary 的版本身份必须一致：旧 summary 落在新 pair 路径下时 fail-closed，
    // 否则页面会把上一组数据的差异当成当前版本的变更展示。
    const meta = isRecord(summary.pair) ? summary.pair : null
    for (const side of ['from', 'to'] as const) {
      const stamped = meta && isRecord(meta[side]) ? meta[side] as Record<string, unknown> : null
      const expected = pair[side]
      if (!stamped || !expected.release || stamped.dataset !== expected.dataset || stamped.release !== expected.release
        || !expected.manifestSha256 || stamped.manifestSha256 !== expected.manifestSha256
        || stamped.contentDigest !== expected.contentDigest) {
        throw new Error(`summary.json ${side} 版本身份与目录不一致`)
      }
    }
    return summary
  })
}

export function fetchDatasetParamsFormat(datasetId: string): Promise<Record<string, unknown> | null> {
  return fetchJson(datasetAssetUrl(datasetId, '/research/params/format.json'))
    .then(data => isRecord(data) && isRecord(data.params) ? data.params : null)
}

export function fetchDatasetTankCrops(datasetId: string): Promise<Record<string, unknown>> {
  return fetchJson(datasetAssetUrl(datasetId, '/tank_images/crops.json'))
    .then(data => (isRecord(data) && isRecord(data.icons) ? data.icons : {}))
}

export function datasetTankModelUrl(datasetId: string, path: unknown) {
  if (typeof path !== 'string' || !/^\/glb\/[0-9]+\/(collision|model)\.glb$/.test(path)) {
    throw new Error('Missing or invalid tank model path')
  }
  return datasetAssetUrl(datasetId, path)
}

export function fetchDatasetTank(datasetId: string, tankId: string | number): Promise<unknown> {
  return fetchJson(datasetAssetUrl(datasetId, '/tank/' + encodeURIComponent(tankId) + '.json'))
}

export async function fetchMatchingTopConfig(pair: DiffPair, tankId: number) {
  type Profile = { configs?: Parameters<typeof matchingTopConfig>[0] }
  const [before, after] = await Promise.all([
    fetchDatasetTank(pair.from.dataset, tankId),
    fetchDatasetTank(pair.to.dataset, tankId),
  ]) as [Profile | null, Profile | null]
  return matchingTopConfig(before?.configs, after?.configs)
}

export function fetchTankDiff(pair: DiffPair, tankId: string | number): Promise<unknown> {
  return readVersionDetail(diffOrigin(), comparisonSides(pair), 'tank', Number(tankId))
}

export function fetchMapDiff(pair: DiffPair, mapId: string | number): Promise<unknown> {
  return readVersionDetail(diffOrigin(), comparisonSides(pair), 'map', Number(mapId))
}

export function __resetVersionDiffForTests() {
  state.value = { status: 'idle', versions: [], defaultId: null, error: null }
  inflight = null
}

export { state as versionDiffCatalogState }
