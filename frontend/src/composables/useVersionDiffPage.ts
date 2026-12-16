/**
 * 版本变更页的数据层：catalog/summary 加载、release 校验、逐车详情与弹窗状态。
 * 与展示无关的部分集中在这里，组件只保留渲染辅助（AgentVersionDiff.vue ≤500 行）。
 */
import { computed, onScopeDispose, ref, watch } from 'vue'
import { cancelVersionComparison } from '../version-compare/compareClient.js'
import { comparisonLab } from '../testing/scenarios/compareObserver.js'
import { useRoute, useRouter } from 'vue-router'
import { navigateToDataset } from './useDataVersion.js'
import { useVersionDiffSelection } from './useVersionDiffSelection.js'
import {
  fetchDatasetParamsFormat, fetchDatasetTank, fetchDatasetTankCrops, fetchMapDiff, fetchMatchingTopConfig, fetchPairSummary,
  fetchTankDiff,
} from './useVersionDiff.js'
import type { DiffPair } from './useVersionDiff.js'
import { findComparisonReleaseMismatches } from './versionDiffReleaseCheck.js'
import type { ComparisonReleaseMismatch } from './versionDiffReleaseCheck.js'
import { needsTopConfig, onlyPairedConfig } from '../components/version-diff/versionDiffParameterRows.js'
import type { AppearanceChangeRow } from '../components/version-diff/versionDiffAppearance.js'
import type { DiffEqualizerMeta, DiffEqualizerRow } from '../components/version-diff/equalizerTypes.js'
import type { DiffChange } from '../components/version-diff/versionDiffFormat.js'
import type { ArmorDiffDetail } from '../scene/viewer/armorComparisonModel.js'

export interface DiffTankRow {
  id: number
  name: string
  tier: number
  nation?: string
  type?: string
  status: string
  categories?: string[]
  premium?: boolean
  collector?: boolean
  chips?: DiffChange[]
  detail?: string
  parameterContent?: 'parameters' | 'model' | 'none'
  [key: string]: unknown
}

export interface DiffMapRow {
  mapId: number | string
  key: string
  display?: string; status?: string; detail?: string
  categories?: string[]
  counts?: Record<string, number | null | undefined>
  [key: string]: unknown
}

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

export interface DiffCatalogItemChange {
  id: string
  field: string
  status: 'added' | 'removed' | 'changed'
  item: { stem?: string; icon?: string; [key: string]: unknown }
  old?: unknown
  new?: unknown
  affectedVehicles?: string[]
  vehicleScoped?: boolean
  vehicles?: Record<'added' | 'removed', Array<{ id: string; name: string }>>
}

export interface DiffAppearanceState {
  from: boolean
  to: boolean
}

export interface DiffResourceTable {
  added: string[]
  removed: string[]
  changed: string[]
}

export interface DiffSummary {
  gunHealth?: Array<DiffTankRow & { gun?: string; turret?: string; old?: unknown; new?: unknown }>
  equalizer?: DiffEqualizerRow[]
  equalizerMeta?: DiffEqualizerMeta
  itemChanges?: Record<string, DiffCatalogItemChange[]>
  appearanceAvailability?: Record<string, DiffAppearanceState>
  appearanceResources?: Record<string, Record<string, DiffResourceTable>>
  tanks?: DiffTankRow[]
  maps?: DiffMapRow[]
  mapsAdded?: DiffMapRow[]
  mapsRemoved?: DiffMapRow[]
  mapsPresentationOnly?: DiffMapRow[]
  modelOnly?: DiffTankRow[]
  unresolved?: unknown[]
  meta?: { pipelineChanged?: boolean; [key: string]: unknown }
  counts?: DiffCounts
  [key: string]: unknown
}

export interface TankProfileConfig {
  turret_local?: number
  gun_local?: number
  shells?: Array<{ damage?: number; penetration?: number; [key: string]: unknown }>
  reload?: number; dpm?: number; view_range?: number
  [key: string]: unknown
}

export interface TankProfile {
  hp?: number; speed_forward?: number; speed_reverse?: number
  configs?: TankProfileConfig[]
  armor?: { hull?: { front?: number; sides?: number; rear?: number; [key: string]: unknown }; [key: string]: unknown }
  [key: string]: unknown
}

export interface DiffTankDetail extends ArmorDiffDetail {
  changes?: DiffChange[]
  artifacts?: { glb?: boolean }
  configs?: ArmorDiffDetail['configs'] & {
    added?: Array<{ gun?: string; turret?: string; gunLocal?: number; turretLocal?: number; [key: string]: unknown }>
    removed?: Array<{ gun?: string; turret?: string; gunLocal?: number; turretLocal?: number; [key: string]: unknown }>
    unpairedOld?: unknown[]; unpairedNew?: unknown[]
  }
  research?: {
    changes?: DiffChange[]
    modulesAdded?: unknown[]; modulesRemoved?: unknown[]
    unpaired?: unknown[]
    changed?: boolean
  }
  identity?: { name?: string; nation?: string; tier?: number; type?: string; [key: string]: unknown }
  unresolved?: unknown[]
  [key: string]: unknown
}

export function useVersionDiffPage() {
  const route = useRoute()
  const router = useRouter()
  const { catalog, pair, versions, selectVersion, swapVersions, refreshSelection } = useVersionDiffSelection(route, router)

  const summary = ref<DiffSummary | null>(null)
  const summaryState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const summaryError = ref('')
  const releaseMismatch = ref<ComparisonReleaseMismatch[]>([])
  const armorVerification = ref<'pending' | 'verified' | 'mismatch'>('pending')
  const paramFormat = ref<Record<string, unknown> | null>(null)
  const statDetails = ref<Record<string, DiffTankDetail>>({})
  const statStates = ref<Record<string, 'loading' | 'ready' | 'error'>>({})
  const topConfigs = ref<Record<string, string>>({})
  const coverCrops = ref<Record<string, Record<string, unknown>>>({})
  const tankProfiles = ref<Record<string, TankProfile | null>>({})
  let tankRequests = new Map<string, Promise<DiffTankDetail>>()
  let releaseCheck = Promise.resolve()
  const mapQuery = ref('')

  const armorSelection = ref<{ tankId: number | null; configKey: string; keys: string[] }>({ tankId: null, configKey: '', keys: [] })
  const mapDialog = ref<{ open: boolean; row: DiffMapRow | null; detail: Record<string, unknown> | null; status: string; loading: boolean; error: string }>(
    { open: false, row: null, detail: null, status: 'changed', loading: false, error: '' })
  let mapRequest = 0

  const tankRows = computed<DiffTankRow[]>(() => summary.value?.tanks || [])
  const appearanceKinds = new Set(['attachments', 'camouflageAppearance', 'garages'])
  const appearanceRows = computed<AppearanceChangeRow[]>(() => Object.entries(summary.value?.itemChanges || {})
    .filter(([kind]) => appearanceKinds.has(kind))
    .flatMap(([kind, rows]) => rows.map(row => ({ ...row, kind }))))
  const visibleAppearance = computed(() => appearanceRows.value
    .filter(row => !row.vehicleScoped || row.affectedVehicles?.length))
  const modelIds = computed(() => new Set((summary.value?.modelOnly || []).map(row => row.id)))
  const gunHealthIds = computed(() => new Set((summary.value?.gunHealth || []).map(row => row.id)))
  const equalizerRows = computed(() => summary.value?.equalizer || [])
  // 空行不等于无变化：comparable=false（缺一侧表）或元数据缺失（旧 summary）要分开呈现。
  const equalizerMeta = computed(() => summary.value?.equalizerMeta ?? null)
  const changedTanks = computed(() => {
    const ids = new Map<number, DiffTankRow>()
    for (const row of summary.value?.modelOnly || []) ids.set(row.id, { ...row, status: 'modelOnly' })
    for (const row of summary.value?.gunHealth || []) {
      // 炮管 HP 是显式参数变化；即使同一台车还有模型变化，也应进入参数区，
      // 不能因为先写入了 modelOnly 就丢掉参数身份。
      ids.set(row.id, { ...(ids.get(row.id) || {}), ...row, status: 'changed' })
    }
    for (const row of tankRows.value) {
      if (row.status === 'changed') ids.set(row.id, row)
      else ids.delete(row.id)
    }
    return [...ids.values()].sort((a, b) => (b.tier || 0) - (a.tier || 0)
      || (a.name || String(a.id)).localeCompare(b.name || String(b.id)))
  })
  const armorTanks = computed(() => tankRows.value.filter(row => row.status === 'changed' && row.categories?.includes('armor')))
  const lineup = computed(() => [
    { status: 'added', id: 'added', title: 'versionDiff.summary.tanksAdded' },
    { status: 'removed', id: 'removed', title: 'versionDiff.summary.tanksRemoved' },
  ].map(section => ({ ...section, rows: tankRows.value.filter(row => row.status === section.status) }))
    .filter(section => section.rows.length))

  const parameterTanks = computed(() => {
    const bySummary = changedTanks.value.filter(row => modelIds.value.has(row.id) || gunHealthIds.value.has(row.id)
      || (row.parameterContent !== 'none'
        && (!row.categories?.includes('armor') || row.categories.some(category => category !== 'armor'))))
    // Keep the summary's tier/name order within each group. Opening a card must
    // not reorder the list or run every tank's parameter formatter again.
    const modelOnly = (row: DiffTankRow) => (row.status === 'modelOnly' || row.parameterContent === 'model')
      && !gunHealthIds.value.has(row.id)
    return [...bySummary.filter(row => !modelOnly(row)), ...bySummary.filter(modelOnly)]
  })
  const synopsis = computed(() => [
    ...lineup.value.map(section => ({ key: section.title, count: section.rows.length })),
    { key: 'versionDiff.log.stats', count: parameterTanks.value.length },
    { key: 'versionDiff.summary.armorChanged', count: armorTanks.value.length },
    { key: 'versionDiff.summary.equalizerChanged', count: equalizerRows.value.length },
    { key: 'versionDiff.summary.mapsChanged', count: allMaps.value.length },
    { key: 'versionDiff.vehicleCard.globalAppearance', count: new Set(visibleAppearance.value.map(row => row.kind + ':' + row.id)).size },
  ].filter(item => item.count))

  const allMaps = computed<DiffMapRow[]>(() => {
    if (!summary.value) return []
    return [
      ...(summary.value.mapsAdded || []).map(row => ({ ...row, status: 'added', categories: ['added'] })),
      ...(summary.value.mapsRemoved || []).map(row => ({ ...row, status: 'removed', categories: ['removed'] })),
      ...(summary.value.maps || []).map(row => ({ ...row, status: 'changed' })),
      // 只有展示层重生成（2D/封面）的图也进列表：不显示的话 hasData 有计数但列表里找不到。
      ...(summary.value.mapsPresentationOnly || []).map(row => ({ ...row, status: 'changed', categories: ['presentation'] })),
    ]
  })
  const mapRows = computed(() => {
    const query = mapQuery.value.trim().toLocaleLowerCase()
    return allMaps.value
      .filter(row => !query || String(row.display || row.key || '').toLocaleLowerCase().includes(query))
  })

  const itemFiles = computed<DiffItemFile[]>(() => Object.entries(summary.value?.counts?.items?.files || {})
    .map(([name, value]) => ({ name, ...value })))
  const techTree = computed(() => summary.value?.counts?.items?.techTree || {})
  const schemaCounts = computed(() => summary.value?.counts?.schema || { added: {}, removed: {} })
  const presentation = computed(() => summary.value?.counts?.presentation || {})
  const artifacts = computed(() => summary.value?.counts?.artifacts || {})
  const unresolved = computed(() => summary.value?.unresolved || [])

  const changedItemFiles = computed(() => itemFiles.value.filter(file => file.added || file.removed || file.changed))
  const gameplayItems = computed(() => changedItemFiles.value.filter(file => !appearanceKinds.has(file.name)))
  const appearanceFileCounts = computed(() => changedItemFiles.value
    .filter(file => appearanceKinds.has(file.name) && !appearanceRows.value.some(row => row.kind === file.name)))
  const techTreeChanged = computed(() => Object.values(techTree.value).some(Boolean))
  const itemSchemas = computed(() => itemFiles.value.filter(file => ['added', 'removed']
    .some(side => Object.keys(file.schema?.[side as 'added' | 'removed'] || {}).length)))

  // 外观三类（挂件/涂装/车库）各自独立判定是否两侧都有基线；单侧缺失时不比较，
  // 页面必须明确显示“未比较”，不能让它看起来像“零变化”。
  const appearanceAvailability = computed(() => summary.value?.appearanceAvailability || {})
  const appearanceMissing = computed(() => Object.entries(appearanceAvailability.value)
    .filter(([, state]) => !state.from || !state.to)
    .map(([kind, state]) => ({ kind, side: state.from ? 'to' as const : 'from' as const })))
  const appearanceResourceChanges = computed(() => Object.entries(summary.value?.appearanceResources || {})
    .map(([kind, tables]) => ({
      kind,
      tables: Object.entries(tables).filter(([, delta]) =>
        delta.added.length || delta.removed.length || delta.changed.length),
    }))
    .filter(row => row.tables.length))
  const hasAppearance = computed(() => Boolean(visibleAppearance.value.length || appearanceFileCounts.value.length
    || appearanceMissing.value.length || appearanceResourceChanges.value.length))
  const hasData = computed(() => Boolean(summary.value && (
    gameplayItems.value.length || techTreeChanged.value
    || summary.value.counts?.tanks?.technicalOnly || summary.value.meta?.pipelineChanged
    || unresolved.value.length || schemaEntries('added').length || schemaEntries('removed').length
    || itemSchemas.value.length || Object.values(presentation.value).some(Boolean)
    || Object.values(artifacts.value).some(value => Array.isArray(value) ? value.length : value)
  )))

  function preserveQuery(): Record<string, string> {
    const query: Record<string, string> = {}
    for (const key of ['assets', 'localuser', 'admin']) {
      const value = route.query[key]
      if (typeof value === 'string' && value) query[key] = value
    }
    return query
  }

  async function loadSummary(next: DiffPair | null) {
    if (!next) return
    const request = ++loadSummary.seq
    summaryState.value = 'loading'
    summaryError.value = ''
    summary.value = null
    releaseMismatch.value = []
    armorVerification.value = 'pending'
    paramFormat.value = null
    statDetails.value = {}
    statStates.value = {}
    topConfigs.value = {}
    tankProfiles.value = {}
    coverCrops.value = {}
    mapQuery.value = ''
    armorSelection.value = { tankId: null, configKey: '', keys: [] }
    try {
      const data = await fetchPairSummary(next)
      if (request !== loadSummary.seq) return
      summary.value = data
      releaseCheck = checkReleases(next, request)
      summaryState.value = 'ready'
      await releaseCheck
      if (request !== loadSummary.seq) return
      if (import.meta.env.MODE === 'windows-testing') comparisonLab?.summary(data, !releaseMismatch.value.length)
      if (changedTanks.value.length && !releaseMismatch.value.some(identity => identity.side === 'to')) {
        void fetchDatasetParamsFormat(next.to.dataset).then(format => {
          if (request === loadSummary.seq) paramFormat.value = format
        }).catch(() => {})
      }
      const sides: Array<'from' | 'to'> = ['from', 'to']
      for (const side of sides) {
        if (!releaseMismatch.value.some(identity => identity.side === side)) {
          void loadCrops(next[side].dataset, request)
        }
      }
    } catch (error) {
      if (request !== loadSummary.seq) return
      summaryError.value = error instanceof Error ? error.message : String(error)
      summaryState.value = 'error'
      if (import.meta.env.MODE === 'windows-testing') comparisonLab?.failed('comparison-summary')
    }
  }
  loadSummary.seq = 0
  onScopeDispose(() => {
    loadSummary.seq++
    cancelVersionComparison()
  })

  async function checkReleases(next: DiffPair, request: number) {
    const mismatches = await findComparisonReleaseMismatches(next)
    if (request !== loadSummary.seq) return
    releaseMismatch.value = mismatches
    armorVerification.value = mismatches.length ? 'mismatch' : 'verified'
  }

  watch(pair, next => {
    ++mapRequest
    mapDialog.value.open = false
    tankRequests = new Map()
    void loadSummary(next)
  })

  async function loadCrops(dataset: string, request: number) {
    try {
      const crops = await fetchDatasetTankCrops(dataset)
      if (request === loadSummary.seq) coverCrops.value[dataset] = crops
    } catch {
      // Older datasets can omit crop metadata. Keep the full cover visible.
    }
  }

  async function loadProfile(activePair: DiffPair, row: DiffTankRow, request: number) {
    const dataset = tankDataset(row, activePair)
    try {
      const data = await fetchDatasetTank(dataset, row.id)
      if (request === loadSummary.seq) tankProfiles.value[row.id] = data as TankProfile
    } catch {
      if (request === loadSummary.seq) tankProfiles.value[row.id] = null
    }
  }

  async function loadLineupProfile(row: DiffTankRow) {
    const activePair = pair.value
    if (!activePair || row.id in tankProfiles.value) return
    const request = loadSummary.seq
    tankProfiles.value[row.id] = null
    await releaseCheck.catch(() => {})
    if (request !== loadSummary.seq) return
    const side = row.status === 'removed' ? 'from' : 'to'
    if (!releaseMismatch.value.some(identity => identity.side === side)) await loadProfile(activePair, row, request)
  }

  async function loadParameterDetail(row: DiffTankRow) {
    const activePair = pair.value
    if (!activePair || !row.detail || statStates.value[row.id] === 'loading' || statStates.value[row.id] === 'ready') return
    const request = loadSummary.seq
    statStates.value[row.id] = 'loading'
    try {
      const detail = await tankDetail(activePair, row)
      if (request !== loadSummary.seq) return
      statDetails.value[row.id] = detail
      const onlyConfig = onlyPairedConfig(detail.configs)
      if (onlyConfig) topConfigs.value[row.id] = onlyConfig
      statStates.value[row.id] = 'ready'
      if (import.meta.env.MODE === 'windows-testing') comparisonLab?.detail('tank', detail)
      if (!onlyConfig && needsTopConfig(detail)) {
        await releaseCheck
        if (request !== loadSummary.seq || armorVerification.value !== 'verified') return
        const identity = await fetchMatchingTopConfig(activePair, row.id)
        if (request === loadSummary.seq && identity) topConfigs.value[row.id] = identity
      }
    } catch {
      if (request === loadSummary.seq && statStates.value[row.id] === 'loading') {
        statStates.value[row.id] = 'error'
        if (import.meta.env.MODE === 'windows-testing') comparisonLab?.failed('comparison-tank')
      }
    }
  }

  function tankDataset(row: DiffTankRow, activePair: DiffPair | null = pair.value): string {
    if (!activePair) return ''
    return row.status === 'removed' ? activePair.from.dataset : activePair.to.dataset
  }

  function tankDetail(activePair: DiffPair, row: DiffTankRow): Promise<DiffTankDetail> {
    const key = `${activePair.path}/${row.id}`
    const cache = tankRequests
    const existing = cache.get(key)
    if (existing) return existing
    const request = fetchTankDiff(activePair, row.id).then(detail => detail as DiffTankDetail).catch((error) => {
      cache.delete(key)
      throw error
    })
    cache.set(key, request)
    return request
  }

  function armorDetailFor(row: DiffTankRow): Promise<ArmorDiffDetail> {
    if (!pair.value) return Promise.reject(new Error('no active pair'))
    return tankDetail(pair.value, row)
  }

  function openMap(row: DiffMapRow) {
    const request = ++mapRequest
    mapDialog.value = { open: true, row, detail: null, status: row.status || 'changed', loading: false, error: '' }
    if (!row.detail) return
    mapDialog.value.loading = true
    if (!pair.value) return
    fetchMapDiff(pair.value, row.mapId)
      .then((detail) => {
        if (request !== mapRequest) return
        mapDialog.value = { ...mapDialog.value, detail: detail as Record<string, unknown>, loading: false }
        if (import.meta.env.MODE === 'windows-testing') comparisonLab?.detail('map', detail)
      })
      .catch((error) => {
        if (request !== mapRequest) return
        mapDialog.value = { ...mapDialog.value, loading: false, error: error instanceof Error ? error.message : String(error) }
        if (import.meta.env.MODE === 'windows-testing') comparisonLab?.failed('comparison-map')
      })
  }

  function setArmorSelection(row: DiffTankRow, selection: { configKey?: string; keys: string[] }) {
    const keys = selection.keys
    armorSelection.value = keys.length
      ? { tankId: row.id, configKey: selection.configKey || '', keys: [...keys] }
      : { tankId: null, configKey: '', keys: [] }
  }

  function armorSelectionKeys(row: DiffTankRow) {
    return armorSelection.value.tankId === row.id ? armorSelection.value.keys : []
  }

  function armorSelectionConfigKey(row: DiffTankRow) {
    return armorSelection.value.tankId === row.id ? armorSelection.value.configKey : ''
  }

  /** 版本相关跳转必须整页切换 dataset（assetBase 在页面生命周期内按加载时 dataset 缓存）。 */
  function goToPage(dataset: string, query: Record<string, string>) {
    const href = router.resolve({ path: '/', query: { ...preserveQuery(), ...query } }).href
    navigateToDataset(dataset, href)
  }

  function openMapVersion(dataset: string) {
    const row = mapDialog.value.row
    const detail = mapDialog.value.detail as {
      from?: { key?: string; variantIds?: number[] }
      to?: { key?: string; variantIds?: number[] }
    } | null
    // 两侧 key/variant 可能不同：按 dataset 取对应侧的身份，避免旧版按新版的 key 打开。
    const side = pair.value && dataset === pair.value.from.dataset ? detail?.from : detail?.to
    const key = side?.key || row?.key
    const variant = side?.variantIds?.[0] ?? row?.mapId
    if (!key) return
    goToPage(dataset, { view: 'map-preview', map: key, variant: String(variant ?? '') })
  }

  async function retryCatalog() {
    if (await refreshSelection({ force: true }) === 'unchanged') {
      cancelVersionComparison()
      void loadSummary(pair.value)
    }
  }

  function schemaEntries(kind: 'added' | 'removed'): Array<[string, number]> {
    const bucket = kind === 'added' ? schemaCounts.value.added : schemaCounts.value.removed
    return Object.entries(bucket || {})
      .sort((a, b) => b[1] - a[1])
  }

  return {
    catalog, versions, summary, summaryState, summaryError, releaseMismatch, armorVerification,
    equalizerRows, equalizerMeta,
    paramFormat, statDetails, statStates, topConfigs, coverCrops, tankProfiles, mapQuery,
    armorSelection, mapDialog,
    pair, tankRows, armorTanks, lineup, parameterTanks, synopsis, visibleAppearance, modelIds,
    allMaps, mapRows, itemFiles, techTree, schemaCounts, presentation, artifacts, unresolved,
    gameplayItems, techTreeChanged, itemSchemas, hasData,
    appearanceAvailability, appearanceMissing, appearanceResourceChanges, appearanceFileCounts, hasAppearance,
    selectVersion, swapVersions, tankDataset, loadSummary, loadLineupProfile, loadParameterDetail, tankDetail, armorDetailFor, openMap,
    setArmorSelection, armorSelectionKeys, armorSelectionConfigKey, openMapVersion,
    retryCatalog, schemaEntries,
  }
}
