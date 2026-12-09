<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useBreakpoint } from '../composables/useBreakpoint.js'
import { fmtDuration, mapLabel } from '../utils/helpers.js'
import { battleWinnerText, filterSeriesBattles, type SeriesOverview, type SeriesRow, type SeriesSort } from '../utils/replaySeries.js'
import AppButton from './AppButton.vue'
import AppSwitch from './AppSwitch.vue'
import SearchableSelect from './SearchableSelect.vue'

const props = defineProps<{
  series: SeriesOverview
  keyMomentBatchId?: number | null
  selectedSourceId?: string | null
}>()
const emit = defineEmits<{
  'select-battle': [sourceId: string]
  'open-key-moment': [moment: { sourceId: string; accountId: number | null }]
}>()
const { t, locale } = useI18n()
const { isCompact } = useBreakpoint()
const id = useId()
const overviewSection = ref<HTMLElement | null>(null)
const heading = ref<HTMLElement | null>(null)

const filtersOpen = ref(false)
const DEFAULT_DEATH_SECONDS = '60'
const tank = ref('')
const map = ref('')
const minDamageInput = ref<string | null>('')
const earlyOnly = ref(false)
const deathSecondsInput = ref<string | null>(DEFAULT_DEATH_SECONDS)
const sort = ref<SeriesSort>('import')
const keyMomentsEnabled = computed(() => props.keyMomentBatchId != null)
const sortLabels: Record<SeriesSort, string> = {
  import: 'workspace.sort_default',
  'damage-desc': 'workspace.series_damage_desc',
  'damage-asc': 'workspace.series_damage_asc',
  'survival-asc': 'workspace.series_survival_asc',
  'survival-desc': 'workspace.series_survival_desc',
}

function setBound(event: Event): string | null {
  const input = event.target as HTMLInputElement
  return input.validity.badInput ? null : input.value
}

function nonNegativeBound(value: string | null): number | undefined {
  if (value === null || value === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

const minDamage = computed(() => minDamageInput.value === '' ? null : nonNegativeBound(minDamageInput.value))
const earlyDeath = computed(() => earlyOnly.value ? nonNegativeBound(deathSecondsInput.value) : null)
const invalidFilters = computed(() => minDamage.value === undefined || earlyDeath.value === undefined)
const filteredBattles = computed(() => {
  if (!keyMomentsEnabled.value) return props.series.battles
  if (minDamage.value === undefined || earlyDeath.value === undefined) return []
  return filterSeriesBattles(props.series.battles, {
    tank: tank.value, map: map.value, minDamage: minDamage.value, earlyDeath: earlyDeath.value, sort: sort.value,
  })
})
const activeFilterCount = computed(() => [tank.value !== '', map.value !== '', minDamageInput.value !== '', earlyOnly.value].filter(Boolean).length)

const filterOptions = computed(() => {
  const tanks = new Map<string, string>()
  const maps = new Map<string, string>()
  for (const row of props.series.battles) {
    if (row.recorder?.tankId != null && row.recorder.tankName) tanks.set(String(row.recorder.tankId), row.recorder.tankName)
    if (row.mapName) maps.set(row.mapName, mapLabel(row.mapName, locale.value))
  }
  // 删除场次后仍显示会话中的筛选值，用户可以清除没有结果的条件。
  if (tank.value && !tanks.has(tank.value)) tanks.set(tank.value, '#' + tank.value)
  if (map.value && !maps.has(map.value)) maps.set(map.value, mapLabel(map.value, locale.value))
  const options = (labels: Map<string, string>) => Array.from(labels, ([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, locale.value))
  return { tanks: options(tanks), maps: options(maps) }
})

function clearFilters() {
  tank.value = ''
  map.value = ''
  minDamageInput.value = ''
  earlyOnly.value = false
  deathSecondsInput.value = DEFAULT_DEATH_SECONDS
}

watch(() => props.keyMomentBatchId, () => {
  clearFilters()
  sort.value = 'import'
  filtersOpen.value = false
})

function teamName(team: { name: string | null }) {
  return team.name || t('league.team_name_pending')
}

function survivalText(row: SeriesRow) {
  const recorder = row.recorder
  if (!recorder || recorder.survivalSeconds === null || recorder.survived === null) return t('workspace.series_unknown')
  return t(recorder.survived ? 'workspace.series_survived_for' : 'workspace.series_destroyed_at', {
    time: fmtDuration(recorder.survivalSeconds, t),
  })
}

function focusKeyMoment(sourceId: string | null) {
  const target = Array.from(overviewSection.value?.querySelectorAll<HTMLButtonElement>('button.series-key-moment') ?? [])
    .find(button => button.dataset.sourceId === sourceId) ?? heading.value
  if (!target?.isConnected) return false
  target.focus({ preventScroll: true })
  return true
}

defineExpose({ focusKeyMoment })
</script>

<template>
  <section ref="overviewSection" class="series" data-testid="series-overview" :aria-label="t('workspace.series_results')">
    <div v-if="series.teams" class="series-score" data-testid="series-score">
      <span class="series-team">{{ teamName(series.teams[0]) }}</span>
      <span class="series-digits">
        <span>{{ series.teams[0].wins }}</span>
        <span class="series-colon" aria-hidden="true">:</span>
        <span>{{ series.teams[1].wins }}</span>
      </span>
      <span class="series-team">{{ teamName(series.teams[1]) }}</span>
    </div>
    <p v-if="series.unresolved" class="series-note" data-testid="series-unresolved">
      {{ t('workspace.series_unresolved', { count: series.unresolved }) }}
    </p>

    <h3 ref="heading" class="series-heading" tabindex="-1">{{ t('workspace.series_results') }}</h3>
    <template v-if="keyMomentsEnabled">
      <AppButton v-if="isCompact" size="sm" data-testid="series-filter-toggle" :aria-expanded="filtersOpen"
        :aria-controls="`${id}-filters`" @click="filtersOpen = !filtersOpen">
        {{ t(filtersOpen ? 'filters.less' : 'filters.title') }}
        <span v-if="activeFilterCount">({{ activeFilterCount }})</span>
      </AppButton>
      <p v-if="isCompact && !filtersOpen && invalidFilters" class="series-filter-error" role="alert">
        {{ t('workspace.series_invalid_bound') }}
      </p>
      <div v-show="!isCompact || filtersOpen" :id="`${id}-filters`" class="series-filters">
        <div class="series-filter-field">
          <label :for="`${id}-tank`">{{ t('workspace.series_recorder_tank') }}</label>
          <SearchableSelect v-model="tank" :input-id="`${id}-tank`" :label="t('workspace.series_recorder_tank')"
            :options="filterOptions.tanks" :empty-label="t('workspace.series_all')" :inline="isCompact" />
        </div>
        <div class="series-filter-field">
          <label :for="`${id}-map`">{{ t('metric.map') }}</label>
          <SearchableSelect v-model="map" :input-id="`${id}-map`" :label="t('metric.map')"
            :options="filterOptions.maps" :empty-label="t('workspace.series_all')" :inline="isCompact" />
        </div>
        <label class="series-filter-field">
          <span>{{ t('workspace.series_min_damage') }}</span>
          <input type="number" inputmode="decimal" min="0" step="any" data-testid="series-min-damage"
            :value="minDamageInput ?? ''" :aria-invalid="minDamage === undefined"
            :aria-describedby="minDamage === undefined ? `${id}-damage-error` : undefined"
            @input="minDamageInput = setBound($event)" />
          <span v-if="minDamage === undefined" :id="`${id}-damage-error`" class="series-filter-error" role="alert">
            {{ t('workspace.series_invalid_bound') }}
          </span>
        </label>
        <label class="series-filter-field">
          <span>{{ t('workspace.sort_by') }}</span>
          <select v-model="sort" data-testid="series-sort">
            <option v-for="(label, value) in sortLabels" :key="value" :value="value">{{ t(label) }}</option>
          </select>
        </label>
        <AppSwitch v-model="earlyOnly" :label="t('workspace.series_early_death')" data-testid="series-early-death" />
        <label class="series-filter-field">
          <span>{{ t('workspace.series_death_seconds') }}</span>
          <input type="number" inputmode="decimal" min="0" step="any" data-testid="series-death-seconds"
            :disabled="!earlyOnly" :value="deathSecondsInput ?? ''" :aria-invalid="earlyDeath === undefined"
            :aria-describedby="earlyDeath === undefined ? `${id}-death-error` : undefined"
            @input="deathSecondsInput = setBound($event)" />
          <span v-if="earlyDeath === undefined" :id="`${id}-death-error`" class="series-filter-error" role="alert">
            {{ t('workspace.series_invalid_bound') }}
          </span>
        </label>
        <AppButton variant="ghost" size="sm" data-testid="series-clear-filters" @click="clearFilters">
          {{ t('workspace.series_clear_filters') }}
        </AppButton>
      </div>
    </template>
    <p v-if="!invalidFilters && !filteredBattles.length" class="series-empty" data-testid="series-no-results" role="status">
      {{ t('workspace.battle_search_empty') }}
    </p>
    <ol v-else-if="!invalidFilters" class="series-strip">
      <li v-for="battle in filteredBattles" :key="battle.sourceId" class="series-item"
        :data-source-id="battle.sourceId" :data-selected="battle.sourceId === selectedSourceId || undefined">
        <button
          type="button"
          class="series-battle"
          :class="{
            'is-lead': series.teams && battle.winnerKey === series.teams[0].key,
            'is-trail': series.teams && battle.winnerKey === series.teams[1].key,
          }"
          data-testid="series-battle"
          :data-source-id="battle.sourceId"
          :aria-current="battle.sourceId === selectedSourceId ? 'true' : undefined"
          @click="emit('select-battle', battle.sourceId)"
        >
          <span class="series-index">{{ t('workspace.battle_n', { n: battle.index + 1 }) }}</span>
          <span class="series-map">{{ battle.mapName ? mapLabel(battle.mapName, locale) : t('workspace.series_unknown') }}</span>
          <span class="series-winner">{{ battleWinnerText(battle, t) }}</span>
          <span v-if="battle.durationS != null" class="series-duration">{{ fmtDuration(battle.durationS, t) }}</span>
          <template v-if="keyMomentsEnabled">
            <span class="series-recorder">{{ t('workspace.series_tank_value', { value: battle.recorder?.tankName ?? t('workspace.series_unknown') }) }}</span>
            <span class="series-recorder">{{ t('workspace.series_damage_value', { value: battle.recorder?.damage ?? t('workspace.series_unknown') }) }}</span>
            <span class="series-recorder">{{ t('workspace.series_survival_value', { value: survivalText(battle) }) }}</span>
          </template>
        </button>
        <AppButton v-if="keyMomentsEnabled" class="series-key-moment" size="sm" data-testid="series-key-moment"
          :data-source-id="battle.sourceId" :aria-label="t('workspace.series_key_moment_for', { n: battle.index + 1 })"
          @click="emit('open-key-moment', { sourceId: battle.sourceId, accountId: battle.recorder?.accountId ?? null })">
          {{ t('workspace.series_key_moment') }}
        </AppButton>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.series {
  display: grid;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
  padding: var(--space-4);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
  background: var(--color-surface-1);
}

.series-score {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: var(--space-4);
}

.series-team { overflow: hidden; color: var(--color-text-primary); font: var(--type-h3); text-overflow: ellipsis; white-space: nowrap; }
.series-team:first-child { text-align: end; }
.series-digits { display: inline-flex; gap: var(--space-2); color: var(--color-text-primary); font: var(--type-display); font-variant-numeric: tabular-nums; }
.series-colon { color: var(--color-text-tertiary); }
.series-note { margin: 0; color: var(--color-text-secondary); font: var(--type-caption); text-align: center; }

.series-heading { margin: 0; color: var(--color-text-secondary); font: var(--type-caption); font-weight: 600; }
.series-empty { margin: 0; color: var(--color-text-secondary); font: var(--type-body); }

.series-filters {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, var(--form-field-min)), 1fr));
  align-items: start;
  gap: var(--space-3);
}

.series-filter-field {
  display: grid;
  gap: var(--space-1);
  min-inline-size: 0;
  color: var(--color-text-secondary);
  font: var(--type-caption);
}

.series-filter-field input,
.series-filter-field select {
  min-inline-size: 0;
  min-block-size: var(--control-h-md);
  padding-inline: var(--space-3);
  border: var(--border-width) solid var(--color-border-strong);
  border-radius: var(--radius-md);
  background: var(--color-surface-1);
  color: var(--color-text-primary);
  font: var(--type-body);
}

.series-filter-field input:disabled { color: var(--color-text-tertiary); }
.series-filter-field input[aria-invalid="true"] { border-color: var(--color-danger); }
.series-filter-error { color: var(--color-danger); }
.series-heading:focus-visible,
.series-filter-field :is(input, select):focus-visible { outline: var(--focus-outline); outline-offset: var(--focus-outline-offset); }

.series-strip {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.series-item { display: flex; flex-direction: column; min-inline-size: 0; gap: var(--space-1); }
.series-key-moment { min-block-size: var(--hit-min-comfortable); white-space: normal; }

.series-battle {
  display: grid;
  flex: 1;
  gap: var(--space-0);
  width: 100%;
  min-height: var(--control-h-lg);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border-subtle);
  border-inline-start: 3px solid var(--color-border-strong);
  border-radius: var(--radius-md);
  background: var(--color-surface-2);
  color: var(--color-text-primary);
  font: var(--type-body);
  text-align: start;
  cursor: pointer;
}

.series-battle.is-lead { border-inline-start-color: var(--color-accent); }
.series-battle.is-trail { border-inline-start-color: var(--color-info); }
.series-battle[aria-current="true"] { border-block-end-color: var(--color-accent); }
.series-battle:focus-visible { outline: var(--focus-outline); outline-offset: var(--focus-outline-offset); }

.series-index,
.series-duration { color: var(--color-text-secondary); font: var(--type-caption); }
.series-map { overflow: hidden; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.series-winner { font: var(--type-caption); }
.series-recorder { color: var(--color-text-primary); font: var(--type-caption); overflow-wrap: anywhere; }

@media (hover: hover) {
  .series-battle:hover { background: var(--color-surface-3); }
}

@media (width < 768px) {
  .series { padding: var(--space-3); }
  .series-digits { font: var(--type-h1); }
  .series-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
