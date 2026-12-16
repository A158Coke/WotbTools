<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ArrowLeftRight, ChevronDown, ChevronRight, RefreshCw, Search } from 'lucide-vue-next'
import AppButton from './AppButton.vue'
import AppSelectMenu from './AppSelectMenu.vue'
import VersionDiffReading from './version-diff/VersionDiffReading.vue'
import VersionDiffTankPage from './version-diff/VersionDiffTankPage.vue'
import VersionDiffVehicle from './version-diff/VersionDiffVehicle.vue'
import VersionDiffDisclosure from './version-diff/VersionDiffDisclosure.vue'
import VersionDiffTankParameters from './version-diff/VersionDiffTankParameters.vue'
import VersionDiffEqualizerChanges from './version-diff/VersionDiffEqualizerChanges.vue'
import VersionDiffAppearanceChanges from './version-diff/VersionDiffAppearanceChanges.vue'
import VersionDiffItemChanges from './version-diff/VersionDiffItemChanges.vue'
import ArmorComparisonViewport from './version-diff/ArmorComparisonViewport.vue'
import MapDiffDialog from './version-diff/MapDiffDialog.vue'
import { datasetTankImageUrl } from '../composables/useVersionDiff.js'
import { useVersionDiffPage } from '../composables/useVersionDiffPage.js'
import type { DiffMapRow, DiffTankRow } from '../composables/useVersionDiffPage.js'
import { dataFieldLabel } from './version-diff/versionDiffDataFields.js'
import { formatArmorThickness, fmtDiffValue, statusLabel } from './version-diff/versionDiffFormat.js'
import { tankIconCropTransform } from '../utils/tankIconCrop.js'
import { defaultShellIndex, gunCycleOf } from '../replay-local/compute/tankSetupHelpers.js'
import { calculateGunDamageRate } from '../replay-local/compute/gunCharacteristics.js'
import './version-diff/version-diff.css'

const { t, te } = useI18n()
const {
  catalog, versions, summary, summaryState, summaryError, releaseMismatch, armorVerification,
  paramFormat, statDetails, statStates, topConfigs, coverCrops, tankProfiles, mapQuery, mapDialog,
  pair, lineup, parameterTanks, armorTanks, equalizerRows, equalizerMeta, synopsis, allMaps, mapRows, visibleAppearance, modelIds,
  techTree, presentation, artifacts, unresolved, gameplayItems, techTreeChanged, itemSchemas, hasData,
  appearanceMissing, appearanceResourceChanges, appearanceFileCounts, hasAppearance,
  selectVersion, swapVersions, tankDataset, loadLineupProfile, loadParameterDetail, armorDetailFor, openMap,
  setArmorSelection, armorSelectionKeys, armorSelectionConfigKey, openMapVersion,
  retryCatalog, schemaEntries, gunHealth, missingGunHealth,
} = useVersionDiffPage()

function tankIcon(row: DiffTankRow | null): string {
  const dataset = row?.status === 'removed' ? pair.value?.from?.dataset : pair.value?.to?.dataset
  if (!dataset || row?.id == null) return ''
  return datasetTankImageUrl(dataset, row.id)
}

function mapInstanceSummary(row: DiffMapRow): string[] {
  const counts = {
    instancesAdded: row.counts?.destructibleInstancesAdded,
    instancesRemoved: row.counts?.destructibleInstancesRemoved,
    healthChanged: row.counts?.destructibleHealthChanged,
  }
  const lines = Object.entries(counts).filter(([, n]) => n)
    .map(([key, n]) => t('versionDiff.map.' + key, { n }))
  // 场景物件/草地实例计数（diff 侧逐实例统计，权威来自导出器契约）。
  if (row.counts?.sceneryOld != null &&
    (row.counts.sceneryOld !== row.counts.sceneryNew || row.counts.sceneryAdded || row.counts.sceneryRemoved)) {
    lines.push(t('versionDiff.map.sceneryChange', {
      old: row.counts.sceneryOld, new: row.counts.sceneryNew,
    }) + (row.counts.sceneryAdded || row.counts.sceneryRemoved
      ? `（+${row.counts.sceneryAdded || 0} / −${row.counts.sceneryRemoved || 0}）` : ''))
  }
  if (row.counts?.grassOld != null && row.counts.grassOld !== row.counts.grassNew) {
    lines.push(t('versionDiff.map.grassChange', {
      old: row.counts.grassOld, new: row.counts.grassNew,
    }))
  }
  return lines
}

function mapCategorySummary(row: DiffMapRow): string {
  if (row.status !== 'changed') return statusLabel(row.status ?? 'changed', t, te)
  return (row.categories || []).map(category => {
    const key = 'versionDiff.map.' + category
    return te(key) ? t(key) : category
  }).join(' · ')
}

function iconCropStyle(row: DiffTankRow): { transform: string } | null {
  const crop = coverCrops.value[tankDataset(row)]?.[String(row.id)]
  const transform = tankIconCropTransform(crop, 8 / 5)
  return transform ? { transform } : null
}

function vehicleIdentity(row: DiffTankRow) {
  return {
    name: row.name || '',
    nation: row.nation,
    tier: row.tier,
    type: row.type,
    image: tankIcon(row),
    cropStyle: iconCropStyle(row),
    premium: row.premium === true,
    collector: row.collector === true,
  }
}

function profileStats(row: DiffTankRow): Array<{ key: string; value: unknown; unit?: string }> {
  const data = tankProfiles.value[row.id]
  const config = data?.configs?.length === 1 ? data.configs[0] : null
  const shell = config?.shells?.[defaultShellIndex(config)]
  const hull = data?.armor?.hull
  const cycle = gunCycleOf(config)
  const dpm = cycle && typeof shell?.damage === 'number' && Number.isFinite(shell.damage)
    ? calculateGunDamageRate(cycle, cycle.reload, shell.damage, true, 1, cycle.intraClip, 1).dpm
    : config?.dpm
  const stats = [
    { key: 'agentTanks.hp', value: data?.hp, unit: 'HIT_POINTS' },
    { key: 'agentTanks.params.gunCommonDamagePerMin', value: dpm },
    { key: 'agentTanks.pen', value: shell?.penetration, unit: 'MILLIMETER' },
    { key: 'versionDiff.log.hullArmor', value: hull && [hull.front, hull.sides, hull.rear].every(Number.isFinite)
      ? [hull.front, hull.sides, hull.rear].map(formatArmorThickness).join(' / ') : null, unit: 'MILLIMETER' },
    { key: 'versionDiff.log.speed', value: data?.speed_forward != null && data?.speed_reverse != null
      ? [data.speed_forward, data.speed_reverse].join(' / ') : null, unit: 'KILOMETER_PER_HOUR' },
    { key: 'agentTanks.view_range', value: config?.view_range, unit: 'METER' },
  ]
  return stats.filter(stat => stat.value != null)
}

function cardTopics(row: DiffTankRow, includeArmor = true): string {
  const topics = row.parameterCategories ? [...row.parameterCategories] : [...(row.categories || [])]
  if (includeArmor && row.categories?.includes('armor') && !topics.includes('armor')) topics.push('armor')
  const labels = topics
    .filter(category => !['research', 'geometry', 'other'].includes(category) && (includeArmor || category !== 'armor'))
    .map(category => {
      const key = 'versionDiff.categories.' + category
      return te(key) ? t(key) : ''
    }).filter(Boolean)
  if (row.parameterContent === 'model' || modelIds.value.has(row.id) || statDetails.value[row.id]?.artifacts?.glb) {
    labels.push(t('versionDiff.vehicleCard.model'))
  }
  return labels.join(' · ')
}

function itemFileLabel(name: string): string {
  return te(`versionDiff.items.${name}`) ? t(`versionDiff.items.${name}`) : name
}
</script>

<template>
  <div class="vd-page">
    <header class="vd-hero ui-card">
      <div>
        <h1 class="vd-title">{{ pair ? t('versionDiff.log.title', { version: pair.to.dataset }) : t('versionDiff.title') }}</h1>
      </div>
      <div v-if="pair" class="vd-pair-picker">
        <div v-for="side in (['from', 'to'] as const)" :key="side" class="vd-pair-side">
          <span :id="`vd-${side}-label`" class="vd-pair-label">{{ t(`versionDiff.${side}Version`) }}</span>
          <AppSelectMenu class="vd-pair-trigger" :data-side="side" :aria-labelledby="`vd-${side}-label vd-${side}-value`"
            :model-value="pair[side].dataset"
            :options="versions.filter(version => version.id !== pair?.[side === 'from' ? 'to' : 'from'].dataset)
              .map(version => ({ value: version.id, label: version.label }))"
            @update:model-value="id => selectVersion(side, id)">
            <span :id="`vd-${side}-value`" class="vd-pair-value" :title="pair[side].label || pair[side].dataset">
              {{ pair[side].label || pair[side].dataset }}
            </span>
            <ChevronDown :size="16" aria-hidden="true" />
          </AppSelectMenu>
        </div>
        <AppButton class="vd-swap-versions" variant="secondary" :aria-label="t('versionDiff.swapVersions')" @click="swapVersions">
          <ArrowLeftRight :size="16" aria-hidden="true" />
        </AppButton>
      </div>
    </header>

    <section v-if="catalog.status === 'loading'" class="vd-state ui-card">
      <p class="vd-muted">{{ t('versionDiff.loading') }}</p>
    </section>
    <section v-else-if="catalog.status === 'error'" class="vd-state ui-card">
      <p class="vd-error">{{ t('versionDiff.loadFailed') }}</p>
      <p class="vd-muted">{{ catalog.error }}</p>
      <AppButton variant="secondary" @click="retryCatalog"><RefreshCw :size="16" />{{ t('versionDiff.retry') }}</AppButton>
    </section>
    <section v-else-if="versions.length < 2" class="vd-state ui-card">
      <p class="vd-muted">{{ t('versionDiff.empty') }}</p>
    </section>

    <template v-else-if="pair">
      <p v-if="releaseMismatch.length" class="vd-warning ui-card" role="status">
        {{ t('versionDiff.releaseMismatch') }}
        <span v-for="identity in releaseMismatch" :key="identity.side"> · {{ pair[identity.side].dataset }}</span>
      </p>
      <p v-if="summaryState === 'loading'" class="vd-muted vd-state ui-card" role="status">{{ t('versionDiff.loading') }}</p>
      <div v-else-if="summaryState === 'error'" class="vd-state ui-card">
        <p class="vd-error">{{ summaryError }}</p>
        <AppButton variant="secondary" @click="retryCatalog">{{ t('versionDiff.retry') }}</AppButton>
      </div>

      <p v-else-if="summary && !synopsis.length && !hasData && !hasAppearance" class="vd-muted vd-state ui-card">{{ t('versionDiff.empty') }}</p>
      <div v-else-if="summary" :key="pair.path" class="vd-changes">
        <p v-if="synopsis.length" class="vd-synopsis ui-card">
          {{ synopsis.map(item => t(item.key) + ' ' + item.count).join(' · ') }}
        </p>

        <VersionDiffDisclosure v-for="section in lineup" :id="'vd-section-' + section.id" :key="section.id" class="vd-disclosure ui-section">
          <template #summary>
            <span>{{ t(section.title) }} <small>{{ section.rows.length }}</small></span>
            <ChevronRight :size="16" aria-hidden="true" />
          </template>
          <VersionDiffTankPage :items="section.rows" grid-class="vd-lineup vd-section-content" v-slot="{ rows, expanded, toggle }">
            <article v-for="row in rows" :key="row.id" class="vd-lineup-card ui-card">
              <VersionDiffDisclosure class="vd-card-disclosure" summary-class="vd-card-summary" :expanded="expanded.has(row.id)" @update:expanded="value => toggle(row.id, value)" @open="loadLineupProfile(row)">
                <template #summary>
                  <VersionDiffVehicle v-bind="vehicleIdentity(row)" compact />
                  <ChevronRight :size="16" class="vd-card-chevron" aria-hidden="true" />
                  <span class="vd-card-topics">{{ statusLabel(row.status, t, te) }}</span>
                </template>
                <div class="vd-card-content">
                  <dl v-if="tankProfiles[row.id]" class="vd-stats">
                    <div v-for="{ key, value, unit } in profileStats(row)" :key="key">
                      <dt>{{ t(key) }}</dt><dd><VersionDiffReading :value="fmtDiffValue(value)" :unit="unit ? t('agentTanks.units.' + unit) : undefined" /></dd>
                    </div>
                  </dl>
                </div>
              </VersionDiffDisclosure>
            </article>
          </VersionDiffTankPage>
        </VersionDiffDisclosure>

        <details v-if="allMaps.length" id="vd-section-maps" class="vd-disclosure ui-card">
          <summary>
            <span>{{ t('versionDiff.summary.mapsChanged') }} <small>{{ allMaps.length }}</small></span>
            <ChevronRight :size="16" aria-hidden="true" />
          </summary>
          <div class="vd-map-content">
            <label class="vd-search">
              <Search :size="16" aria-hidden="true" />
              <input v-model="mapQuery" type="search" :aria-label="t('versionDiff.filters.searchMap')" :placeholder="t('versionDiff.filters.searchMap')">
            </label>
            <p v-if="!mapRows.length" class="vd-muted">{{ t('versionDiff.empty') }}</p>
            <ul v-else class="vd-map-list">
              <li v-for="row in mapRows" :key="`${row.status}-${row.mapId}`">
                <button type="button" class="vd-map-row" :data-map-id="row.mapId" @click="openMap(row)">
                  <span>
                    <strong>{{ row.display || row.key }}</strong>
                    <span class="vd-muted">
                      {{ mapInstanceSummary(row).join(' · ') || mapCategorySummary(row) }}
                    </span>
                  </span>
                  <ChevronRight :size="16" aria-hidden="true" />
                </button>
              </li>
            </ul>
          </div>
        </details>

        <VersionDiffDisclosure v-if="armorTanks.length" id="vd-section-armor" class="vd-disclosure ui-section">
          <template #summary>
            <span>{{ t('versionDiff.summary.armorChanged') }} <small>{{ armorTanks.length }}</small></span>
            <ChevronRight :size="16" aria-hidden="true" />
          </template>
          <VersionDiffTankPage :items="armorTanks" grid-class="vd-armor-previews vd-section-content" v-slot="{ rows, expanded, toggle }">
            <article v-for="row in rows" :key="row.id" class="vd-armor-preview ui-card"
              :data-tank-id="row.id" :data-has-detail="row.detail ? true : undefined">
              <VersionDiffDisclosure class="vd-card-disclosure" summary-class="vd-card-summary"
                :expanded="expanded.has(row.id)" @update:expanded="value => toggle(row.id, value)">
                <template #summary>
                  <VersionDiffVehicle v-bind="vehicleIdentity(row)" compact />
                  <ChevronRight :size="16" class="vd-card-chevron" aria-hidden="true" />
                  <span v-if="cardTopics(row)" class="vd-card-topics" :title="cardTopics(row)">{{ cardTopics(row) }}</span>
                </template>
                <div class="vd-card-content">
                  <ArmorComparisonViewport
                    :tank-id="row.id"
                    :tank-name="row.name"
                    :pair="pair"
                    :verification="armorVerification"
                    :load-detail="() => armorDetailFor(row)"
                    :isolate-keys="armorSelectionKeys(row)" :isolate-config-key="armorSelectionConfigKey(row)"
                    @select="keys => setArmorSelection(row, keys)"
                  />
                </div>
              </VersionDiffDisclosure>
            </article>
          </VersionDiffTankPage>
        </VersionDiffDisclosure>

        <VersionDiffDisclosure v-if="equalizerRows.length" id="vd-section-equalizer" class="vd-disclosure ui-section">
          <template #summary>
            <span>{{ t('versionDiff.summary.equalizerChanged') }} <small>{{ equalizerRows.length }}</small></span>
            <ChevronRight :size="16" aria-hidden="true" />
          </template>
          <VersionDiffEqualizerChanges class="vd-section-content" :rows="equalizerRows" />
        </VersionDiffDisclosure>
        <p v-else-if="equalizerMeta?.comparable === true" class="vd-synopsis ui-card" data-testid="vd-equalizer-unchanged">{{ t('versionDiff.equalizer.unchanged') }}</p>
        <p v-else-if="equalizerMeta" class="vd-synopsis ui-card" data-testid="vd-equalizer-incomparable">{{ t('versionDiff.equalizer.incomparable') }}</p>

        <VersionDiffDisclosure v-if="parameterTanks.length" id="vd-section-tanks" class="vd-disclosure ui-section">
          <template #summary>
            <span>{{ t('versionDiff.log.stats') }} <small>{{ parameterTanks.length }}</small></span>
            <ChevronRight :size="16" aria-hidden="true" />
          </template>
          <div id="vd-section-parameters" class="vd-section-content">
            <VersionDiffTankPage :items="parameterTanks" grid-class="vd-stat-grid" v-slot="{ rows, expanded, toggle }">
              <article v-for="row in rows" :key="row.id" class="vd-vehicle ui-card"
                :data-tank-id="row.id" :data-has-detail="row.detail ? true : undefined">
                <div v-if="row.parameterContent === 'model' && !gunHealth.some(change => change.id === row.id)" class="vd-card-summary vd-model-summary">
                  <VersionDiffVehicle v-bind="vehicleIdentity(row)" compact />
                  <span class="vd-card-topics">{{ t('versionDiff.vehicleCard.model') }}</span>
                </div>
                <VersionDiffDisclosure v-else class="vd-card-disclosure" summary-class="vd-card-summary"
                  :expanded="expanded.has(row.id)" @update:expanded="value => toggle(row.id, value)" @open="loadParameterDetail(row)">
                  <template #summary>
                    <VersionDiffVehicle v-bind="vehicleIdentity(row)" compact />
                    <ChevronRight :size="16" class="vd-card-chevron" aria-hidden="true" />
                    <span v-if="cardTopics(row, false)" class="vd-card-topics" :title="cardTopics(row, false)">{{ cardTopics(row, false) }}</span>
                  </template>
                  <div class="vd-card-content">
                    <p v-if="statStates[row.id] === 'loading'" class="vd-muted" role="status">{{ t('versionDiff.loading') }}</p>
                    <div v-else-if="statStates[row.id] === 'error'">
                      <span class="vd-error">{{ t('versionDiff.loadFailed') }}</span>
                      <AppButton variant="secondary" @click="loadParameterDetail(row)">{{ t('versionDiff.retry') }}</AppButton>
                    </div>
                    <VersionDiffTankParameters v-else :row="row" :detail="statDetails[row.id]" :top-config="topConfigs[row.id]"
                      :format="paramFormat" :gun-health="gunHealth.filter(change => change.id === row.id)" />
                  </div>
                </VersionDiffDisclosure>
              </article>
            </VersionDiffTankPage>
          </div>
        </VersionDiffDisclosure>

        <VersionDiffDisclosure v-if="hasAppearance" id="vd-section-appearance" class="vd-disclosure ui-section">
          <template #summary>
            <span>{{ t('versionDiff.vehicleCard.globalAppearance') }}</span>
            <ChevronRight :size="16" aria-hidden="true" />
          </template>
          <div class="vd-section-content vd-appearance-content">
          <VersionDiffAppearanceChanges v-if="visibleAppearance.length" :items="visibleAppearance"
            :from="pair.from.dataset" :to="pair.to.dataset" />
          <ul v-if="appearanceFileCounts.length" class="vd-list">
            <li v-for="file in appearanceFileCounts" :key="file.name">
              {{ itemFileLabel(file.name) }}
              <span v-if="file.added"> · {{ t('versionDiff.added') }} {{ file.added }}</span>
              <span v-if="file.removed"> · {{ t('versionDiff.removed') }} {{ file.removed }}</span>
              <span v-if="file.changed"> · {{ t('versionDiff.vehicleCard.updated') }} {{ file.changed }}</span>
            </li>
          </ul>
          <section v-if="appearanceMissing.length || appearanceResourceChanges.length"
            class="vd-block vd-appearance">
            <p v-for="item in appearanceMissing" :key="`${item.kind}-${item.side}`" class="vd-muted">
              {{ t('versionDiff.items.appearanceBaselineMissing', {
                kind: itemFileLabel(item.kind),
                side: t(`versionDiff.items.baseline${item.side === 'from' ? 'From' : 'To'}`),
              }) }}
            </p>
            <div v-for="row in appearanceResourceChanges" :key="`res-${row.kind}`" class="vd-chips">
              <strong>{{ itemFileLabel(row.kind) }}</strong>
              <span v-for="[table, delta] in row.tables" :key="table" class="vd-chip">
                {{ t(`versionDiff.items.resourceTables.${table}`) }}
                +{{ delta.added.length }} / −{{ delta.removed.length }} / ~{{ delta.changed.length }}
              </span>
            </div>
          </section>
          </div>
        </VersionDiffDisclosure>

        <VersionDiffDisclosure v-if="hasData" id="vd-section-data" class="vd-disclosure ui-card">
          <template #summary><span>{{ t('versionDiff.log.moreChanges') }}</span><ChevronRight :size="16" aria-hidden="true" /></template>
          <div class="vd-data-body">
            <p v-if="missingGunHealth" class="vd-muted">{{ t('versionDiff.fields.missingGunHealth', { count: missingGunHealth }) }}</p>
            <section v-if="gameplayItems.length || techTreeChanged" class="vd-block">
              <h3 class="vd-block-title">{{ t('versionDiff.items.title') }}</h3>
              <ul v-if="gameplayItems.length" class="vd-list">
                <li v-for="file in gameplayItems" :key="file.name">
                  <span>{{ itemFileLabel(file.name) }}</span>
                  <VersionDiffItemChanges v-if="summary.itemChanges?.[file.name]?.length"
                    :kind="file.name" :changes="summary.itemChanges[file.name]" />
                  <template v-else>
                    · <span v-if="file.added">{{ t('versionDiff.added') }} {{ file.added }}</span>
                    <span v-if="file.removed">{{ t('versionDiff.removed') }} {{ file.removed }}</span>
                    <span v-if="file.changed">{{ t('versionDiff.log.changedFields', { n: file.changed }) }}</span>
                  </template>
                </li>
              </ul>
              <p v-if="techTreeChanged" class="vd-muted">
                {{ t('versionDiff.items.techTree') }}
                +{{ techTree.addedNodes || 0 }} / −{{ techTree.removedNodes || 0 }} / ~{{ techTree.changedNodes || 0 }}
                · {{ t('versionDiff.items.edges') }}
                +{{ techTree.addedEdges || 0 }} / −{{ techTree.removedEdges || 0 }} / ~{{ techTree.changedEdges || 0 }}
              </p>
            </section>
            <p v-if="summary.counts?.tanks?.technicalOnly" class="vd-muted">
              {{ t('versionDiff.summary.technicalOnly') }} · {{ summary.counts?.tanks?.technicalOnly }}
            </p>
            <div v-if="schemaEntries('added').length || schemaEntries('removed').length || itemSchemas.length" class="vd-block">
              <h3 class="vd-block-title">{{ t('versionDiff.data.schema') }}</h3>
              <div class="vd-chips">
                <span v-for="[key, count] in schemaEntries('added')" :key="`sa-${key}`" class="vd-chip">{{ dataFieldLabel(key, t, te) }} ×{{ count }}</span>
                <span v-for="[key, count] in schemaEntries('removed')" :key="`sr-${key}`" class="vd-chip is-warn">-{{ dataFieldLabel(key, t, te) }} ×{{ count }}</span>
              </div>
              <div v-for="file in itemSchemas" :key="file.name" class="vd-chips">
                <strong>{{ itemFileLabel(file.name) }}</strong>
                <span v-for="[key, count] in Object.entries(file.schema?.added || {})" :key="`a-${key}`" class="vd-chip">+ {{ dataFieldLabel(key, t, te) }} ×{{ count }}</span>
                <span v-for="[key, count] in Object.entries(file.schema?.removed || {})" :key="`r-${key}`" class="vd-chip">− {{ dataFieldLabel(key, t, te) }} ×{{ count }}</span>
              </div>
            </div>
            <div v-if="Object.values(presentation).some(Boolean)" class="vd-block">
              <h3 class="vd-block-title">{{ t('versionDiff.data.presentation') }}</h3>
              <div class="vd-chips">
                <span class="vd-chip">{{ t('versionDiff.data.tankImages') }} {{ presentation.tankImagesChanged || 0 }}</span>
                <span class="vd-chip">{{ t('versionDiff.data.map2d') }} {{ presentation.map2dChanged || 0 }}</span>
                <span class="vd-chip">{{ t('versionDiff.data.cover') }} {{ presentation.coverChanged || 0 }}</span>
                <span class="vd-chip">{{ t('versionDiff.data.ground') }} {{ presentation.groundChanged || 0 }}</span>
              </div>
            </div>
            <div v-if="Object.values(artifacts).some(value => Array.isArray(value) ? value.length : value)" class="vd-block">
              <h3 class="vd-block-title">{{ t('versionDiff.data.artifacts') }}</h3>
              <div class="vd-chips">
                <span class="vd-chip">{{ t('versionDiff.data.models') }} {{ artifacts.modelChanged || 0 }}</span>
                <span class="vd-chip">{{ t('versionDiff.data.suspension') }} {{ artifacts.suspensionChanged || 0 }}</span>
                <span class="vd-chip">{{ t('versionDiff.data.tread') }} {{ artifacts.treadChanged || 0 }}</span>
                <span v-for="file in artifacts.dataFilesAdded || []" :key="file" class="vd-chip is-warn">+ {{ file }}</span>
              </div>
            </div>
            <div v-if="summary.meta?.pipelineChanged || unresolved.length" class="vd-block">
              <h3 class="vd-block-title">{{ t('versionDiff.data.notes') }}</h3>
              <p v-if="summary.meta?.pipelineChanged" class="vd-warning">{{ t('versionDiff.data.pipelineChanged') }}</p>
              <p v-if="unresolved.length" class="vd-warning">{{ t('versionDiff.tank.unresolved') }}: {{ unresolved.join(', ') }}</p>
            </div>
          </div>
        </VersionDiffDisclosure>
      </div>
    </template>

    <MapDiffDialog
      :open="mapDialog.open"
      :row="mapDialog.row"
      :detail="mapDialog.detail"
      :pair="pair"
      :status="mapDialog.status"
      :loading="mapDialog.loading"
      :error="mapDialog.error"
      @retry="mapDialog.row && openMap(mapDialog.row)"
      @close="mapDialog.open = false"
      @open-map="openMapVersion"
    />
  </div>
</template>
