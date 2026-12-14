import { routeAssetUrl } from '../scene/assetRoute.js'
import { computed, ref, watch } from 'vue'
import { orderDatasetsForDisplay } from '../utils/datasetOrder.js'
import {
  ASSET_BASE_STORAGE,
  DATA_VERSION_QUERY,
  DATA_VERSION_STORAGE,
  assetOrigin,
  dataVersionId,
  stripDatasetSuffix,
} from '../scene/assetBase.js'
import { setAssetCacheNamespace } from '../scene/assetDiskCache.js'


const CATALOG_SCHEMA = 1
const DATASET_ID_RE = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/
const STATUSES = new Set(['active', 'deprecated', 'revoked'])

export type DatasetStatus = 'active' | 'deprecated' | 'revoked'

export interface DatasetEntry {
  id: string
  label: string
  content_digest: string
  status: DatasetStatus
  game_version?: string
  variant?: string | null
  release?: string
  tank_count?: number | null
  generated?: string
  manifest_sha256?: string
  min_client?: string | null
  notes?: string
}

export interface DatasetOption {
  value: string
  label: string
  tankCount: number | null
  preview: boolean
  status: DatasetStatus
  title: string
}

export interface CatalogState {
  status: 'idle' | 'loading' | 'ready' | 'unavailable' | 'error'
  datasets: DatasetEntry[]
  defaultId: string | null
  error: string | null
}

const state = ref<CatalogState>({
  status: 'idle',
  datasets: [],
  defaultId: null,
  error: null,
})

let inflight: Promise<CatalogState> | null = null
let resolvingStaleSelection = false

function validDataset(entry: unknown): entry is DatasetEntry {
  if (!entry || typeof entry !== 'object') return false
  const candidate = entry as Record<string, unknown>
  return Boolean(
    typeof candidate.id === 'string'
    && DATASET_ID_RE.test(candidate.id)
    && typeof candidate.label === 'string'
    && candidate.label
    && typeof candidate.content_digest === 'string'
    && typeof candidate.status === 'string'
    && STATUSES.has(candidate.status),
  )
}

function isCatalog(doc: unknown): doc is { schema: number; default?: unknown; datasets: unknown[] } {
  if (!doc || typeof doc !== 'object') return false
  const candidate = doc as { schema?: unknown; datasets?: unknown }
  return candidate.schema === CATALOG_SCHEMA && Array.isArray(candidate.datasets)
}

export function dataVersionUrl(href: string, id: string): string {
  const url = new URL(href)
  if (id) url.searchParams.set(DATA_VERSION_QUERY, id)
  else url.searchParams.delete(DATA_VERSION_QUERY)
  const assets = url.searchParams.get('assets')
  if (assets) {
    const stripped = stripDatasetSuffix(assets)
    if (stripped !== assets) url.searchParams.set('assets', stripped)
  }
  return url.toString()
}

function requestedDatasetId(): string {
  const base = assetOrigin()
  const origin = stripDatasetSuffix(base)
  return origin === base ? dataVersionId() ?? '' : base.slice(origin.length + '/v/'.length)
}

function peekRequestedDatasetId(): string {
  const base = assetOrigin()
  const origin = stripDatasetSuffix(base)
  if (origin !== base) return base.slice(origin.length + '/v/'.length)
  if (typeof location !== 'undefined') {
    const q = new URLSearchParams(location.search).get(DATA_VERSION_QUERY)
    if (q !== null) return DATASET_ID_RE.test(q) ? q : ''
  }
  if (typeof localStorage !== 'undefined') {
    const stored = localStorage.getItem(DATA_VERSION_STORAGE)
    if (stored && DATASET_ID_RE.test(stored)) return stored
  }
  return ''
}

/**
 * 目标 URL + dataset 选择。`href` 允许是 router 产出的根相对路径（createWebHistory 的
 * `router.resolve().href` 就是这种形式），按 base（默认当前页面）解析成绝对 URL。
 */
export function datasetNavigationUrl(href: string, id: string, base: string = location.href): string {
  return dataVersionUrl(new URL(href, base).toString(), id)
}

/**
 * 跨 dataset 跳转：持久化选择并整页导航。
 * assetBase 在页面生命周期内按加载时的 dataset 缓存，单靠 router.push 改 query 不会切换数据源。
 */
export function navigateToDataset(id: string, href: string): void {
  const value = id && DATASET_ID_RE.test(id) ? id : ''
  persistDataset(value)
  location.assign(datasetNavigationUrl(href, value))
}

function persistDataset(value: string): void {
  if (value) localStorage.setItem(DATA_VERSION_STORAGE, value)
  else localStorage.removeItem(DATA_VERSION_STORAGE)
  const storedBase = localStorage.getItem(ASSET_BASE_STORAGE)
  if (storedBase && storedBase !== stripDatasetSuffix(storedBase)) {
    localStorage.setItem(ASSET_BASE_STORAGE, stripDatasetSuffix(storedBase))
  }
}

async function resolveUnlistedDataset(origin: string, requested: string, datasets: DatasetEntry[]): Promise<string | null> {
  try {
    const response = await fetch(routeAssetUrl(`${origin}/v/${requested}/version.json`), { cache: 'no-cache' })
    if (!response.ok) return response.status === 404 || response.status === 410 ? '' : null
    const stamp = await response.json()
    return datasets.find(entry => entry.id === stamp?.dataset_id && entry.status !== 'revoked')?.id ?? ''
  } catch {
    return null
  }
}

export function loadDataVersionCatalog({ force = false }: { force?: boolean } = {}): Promise<CatalogState> {
  if (inflight && !force) return inflight
  const origin = stripDatasetSuffix(assetOrigin())
  if (!origin) {
    state.value = { status: 'unavailable', datasets: [], defaultId: null, error: null }
    return Promise.resolve(state.value)
  }
  state.value = { ...state.value, status: 'loading', error: null }
  inflight = fetch(routeAssetUrl(`${origin}/versions.json`), { cache: 'no-cache' })
    .then((response) => {
      if (!response.ok) throw new Error(`versions.json: HTTP ${response.status}`)
      return response.json() as Promise<unknown>
    })
    .then((doc) => {
      if (!isCatalog(doc)) throw new Error('versions.json schema 不支持')
      if (!doc.datasets.every(validDataset)) throw new Error('versions.json 含非法 dataset')
      const defaultId = typeof doc.default === 'string' ? doc.default : null
      const datasets = doc.datasets.filter(validDataset)
      const activeId = peekRequestedDatasetId() || defaultId
      const activeEntry = activeId ? datasets.find((entry) => entry.id === activeId) : null
      if (activeEntry?.content_digest) {
        setAssetCacheNamespace(activeEntry.content_digest)
      }
      state.value = {
        status: 'ready',
        datasets,
        defaultId,
        error: null,
      }
      return state.value
    })
    .catch((error: unknown) => {
      state.value = {
        status: 'error',
        datasets: [],
        defaultId: null,
        error: error instanceof Error ? error.message : String(error),
      }
      return state.value
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

export function useDataVersion() {
  if (state.value.status === 'idle') void loadDataVersionCatalog()

  const selected = ref(requestedDatasetId())
  watch(state, async (snapshot) => {
    if (snapshot.status === 'ready') {
      const activeId = selected.value || snapshot.defaultId
      const activeEntry = activeId ? snapshot.datasets.find((entry) => entry.id === activeId) : null
      if (activeEntry?.content_digest) setAssetCacheNamespace(activeEntry.content_digest)
    }
    const requested = selected.value
    if (resolvingStaleSelection || snapshot.status !== 'ready' || !requested) return
    if (snapshot.datasets.some(entry => entry.id === requested)) return
    resolvingStaleSelection = true
    const target = await resolveUnlistedDataset(stripDatasetSuffix(assetOrigin()), requested, snapshot.datasets)
    if (target === null) {
      resolvingStaleSelection = false
      return
    }
    persistDataset(target)
    location.replace(dataVersionUrl(location.href, target))
  }, { immediate: true })
  const options = computed<DatasetOption[]>(() => orderDatasetsForDisplay(state.value.datasets).map((entry) => ({
    value: entry.id,
    label: entry.label,
    tankCount: typeof entry.tank_count === 'number' ? entry.tank_count : null,
    preview: Boolean(entry.variant),
    status: entry.status,
    title: [entry.game_version, entry.variant ? `+ ${entry.variant}` : null, entry.release]
      .filter((part): part is string => typeof part === 'string' && part.length > 0)
      .join(' · '),
  })))
  const currentDataset = computed<DatasetEntry | null>(
    () => state.value.datasets.find((entry) => entry.id === selected.value) ?? null,
  )

  function select(id: string): void {
    const value = id && DATASET_ID_RE.test(id) ? id : ''
    persistDataset(value)
    location.assign(dataVersionUrl(location.href, value))
  }

  return {
    state,
    selected,
    options,
    currentDataset,
    select,
    reload: () => loadDataVersionCatalog({ force: true }),
  }
}
