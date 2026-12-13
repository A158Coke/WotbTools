import { computed, onMounted, ref, watch } from 'vue'
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router'
import { compareDatasetVersionDesc, orderDatasetsForDisplay } from '../utils/datasetOrder.js'
import { createDiffPair, loadVersionDiffCatalog, versionDiffCatalogState } from './useVersionDiff.js'
import type { CatalogState, DiffPair } from './useVersionDiff.js'

export function resolveComparisonVersions(catalog: CatalogState, from?: unknown, to?: unknown) {
  if (catalog.status !== 'ready' || catalog.versions.length < 2) return null
  const available = orderDatasetsForDisplay(catalog.versions)
  const mainline = available.find(version => version.id === catalog.defaultId && !version.variant)
    ?? available.find(version => !version.variant)
  const preview = available.find(version => version.variant)
  const explicitFrom = available.find(version => version.id === from)
  const explicitTo = available.find(version => version.id === to)
  if (mainline && preview && (!explicitFrom || explicitFrom === mainline) && (!explicitTo || explicitTo.variant)) {
    return { from: mainline, to: explicitTo ?? preview }
  }
  const target = explicitTo ?? mainline ?? available[0]
  const alternatives = available.filter(version => version.id !== target.id)
  const baseline = alternatives.find(version => version.id === from)
    ?? alternatives.filter(version => !version.variant && compareDatasetVersionDesc(version, target) > 0).sort(compareDatasetVersionDesc)[0]
    ?? alternatives.find(version => !version.variant) ?? alternatives[0]
  return { from: baseline, to: target }
}

export function useVersionDiffSelection(route: RouteLocationNormalizedLoaded, router: Router) {
  const catalog = versionDiffCatalogState
  const pair = ref<DiffPair | null>(null)
  const versions = computed(() => orderDatasetsForDisplay(catalog.value.versions))

  function selectPair(from: string, to: string) {
    const baseline = versions.value.find(version => version.id === from)
    const target = versions.value.find(version => version.id === to)
    if (!baseline || !target || baseline.id === target.id) return
    const next = createDiffPair(baseline, target)
    const changed = pair.value?.path !== next.path || pair.value.from.manifestSha256 !== next.from.manifestSha256
      || pair.value.to.manifestSha256 !== next.to.manifestSha256
    if (changed) pair.value = next
    if (changed || route.query.from !== from || route.query.to !== to) {
      void router.replace({ query: { ...route.query, view: 'agent-version-diff', from, to } })
    }
  }

  function selectInitialPair() {
    const selection = resolveComparisonVersions(catalog.value, route.query.from, route.query.to)
    if (selection) selectPair(selection.from.id, selection.to.id)
  }

  function selectVersion(side: 'from' | 'to', dataset: string) {
    const current = pair.value
    if (!current) return
    if (side === 'from') selectPair(dataset, current.to.dataset)
    else selectPair(current.from.dataset, dataset)
  }

  function swapVersions() {
    const current = pair.value
    if (current) selectPair(current.to.dataset, current.from.dataset)
  }

  async function refreshSelection(options?: { force?: boolean }) {
    const result = await loadVersionDiffCatalog(options)
    if (result.status !== 'ready') return 'unavailable'
    const previous = pair.value
    selectInitialPair()
    return pair.value === previous ? 'unchanged' : 'changed'
  }

  watch(() => [route.query.from, route.query.to], selectInitialPair)

  onMounted(() => { void refreshSelection() })

  return { catalog, pair, versions, selectVersion, swapVersions, refreshSelection }
}
