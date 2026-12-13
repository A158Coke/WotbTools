<script setup>
import { computed, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { stableSortRows } from '../utils/tableSort.js'
import { ratingTotalText } from '../utils/helpers.js'
import { CW_DIM_KEYS } from '../utils/playerSummaryMerge.js'
import { useHorizontalOverflow } from '../composables/useHorizontalOverflow.ts'

const props = defineProps({
  title: String,
  rows: { type: Array, default: () => [] },
  columns: { type: Array, default: () => [] },
  teamNames: { type: Object, default: () => ({}) },
})
const emit = defineEmits(['update-summary-team-name'])
const { t, locale } = useI18n()

const sortKey = ref('')
const sortReverse = ref(false)

const sortedRows = computed(() => {
  if (!sortKey.value) return props.rows
  const col = props.columns.find(c => c.key === sortKey.value)
  const isTeamName = sortKey.value === 'team_name'
  return stableSortRows(props.rows, {
    key: sortKey.value,
    direction: sortReverse.value ? -1 : 1,
    num: isTeamName ? false : !!col?.num,
    locale: locale.value,
    valueGetter: isTeamName ? teamDisplayName : (row) => summarySortValue(row, sortKey.value),
    tiebreakGetter: row => row.teamKey,
  })
})

function sortBy(col) {
  if (sortKey.value === col.key) sortReverse.value = !sortReverse.value
  else { sortKey.value = col.key; sortReverse.value = false }
}

function arrow(key) {
  return sortKey.value === key ? (sortReverse.value ? ' ▼' : ' ▲') : ''
}

function label(key) {
  return t('league.summary.' + key)
}

function cellValue(row, key) {
  if (key === 'team_name') return ''
  if (key === 'nickname') return row.nickname
  if (key === 'clan') return row.clan
  if (key === 'battles' || key === 'rated_battles') return row.ratedBattles ?? row.battles
  if (key === 'league_rating') return row.rating
  if (key === 'league_observed_mean') return row.observedMean
  if (key === 'mvp_count') return row.mvpCount
  if (key === 'wins') return row.wins
  if (key === 'damage_total') return row.damageTotal
  if (key === 'assist_total') return row.assistTotal
  if (key === 'kills_total') return row.killsTotal
  const dimIndex = CW_DIM_KEYS.indexOf(key)
  if (dimIndex >= 0) return (row.dimensionMeans || [])[dimIndex]
  return row[key]
}

function displayValue(value) {
  if (value == null || value === '') return '--'
  const n = Number(value)
  if (Number.isFinite(n)) return String(Math.round(n * 10) / 10)
  return String(value)
}

function summarySortValue(row, key) {
  if (key === 'league_rating') return row.rating
  if (key === 'league_observed_mean') return row.observedMean
  if (key === 'battles' || key === 'rated_battles') return row.ratedBattles ?? row.battles
  if (key === 'wins') return row.wins
  if (key === 'mvp_count') return row.mvpCount
  const dimIndex = CW_DIM_KEYS.indexOf(key)
  if (dimIndex >= 0) return (row.dimensionMeans || [])[dimIndex]
  return row[key]
}

function teamDisplayName(row) {
  const override = props.teamNames ? props.teamNames[row.teamKey] : undefined
  if (override) return override
  return row.autoName || t('league.team_name_pending')
}

function onTeamNameInput(row, event) {
  emit('update-summary-team-name', { teamKey: row.teamKey, name: event.target.value })
}

const tableWrap = ref(null)
const tableEl = ref(null)
const scrollHintId = useId()
const { hasHorizontalOverflow } = useHorizontalOverflow(tableWrap, tableEl, [
  () => props.columns,
  () => props.rows,
])
</script>

<template>
  <div class="league-summary">
    <div class="league-summary-head">
      <span class="league-summary-title">{{ title }}</span>
      <span class="league-summary-note">{{ $t('league.summary.battles_note') }}</span>
    </div>
    <div ref="tableWrap" class="tablewrap" tabindex="0" role="region"
         :aria-label="title || $t('league.summary.title_team')"
         :aria-describedby="hasHorizontalOverflow ? scrollHintId : undefined">
      <table ref="tableEl">
        <thead><tr>
          <th v-for="c in columns" :key="c.key" @click="sortBy(c)">{{ label(c.key) }}{{ arrow(c.key) }}</th>
        </tr></thead>
        <tbody>
          <tr v-for="(row, i) in sortedRows" :key="row.teamKey ?? row.accountId ?? i">
            <td v-for="c in columns" :key="c.key">
              <template v-if="c.key === 'team_name'">
                <input class="team-name-input" :value="teamDisplayName(row)"
                       :placeholder="t('league.team_name_pending')"
                       :title="t('league.edit_hint')"
                       @input="onTeamNameInput(row, $event)" />
              </template>
              <template v-else-if="c.key === 'league_rating'">{{ ratingTotalText(cellValue(row, c.key)) }}</template>
              <template v-else>{{ displayValue(cellValue(row, c.key)) }}</template>
            </td>
          </tr>
          <tr v-if="!rows.length"><td :colspan="Math.max(columns.length, 1)" class="league-summary-empty">{{ $t('league.summary.no_rateable') }}</td></tr>
        </tbody>
      </table>
    </div>
    <p v-if="hasHorizontalOverflow" :id="scrollHintId" class="scroll-hint">{{ $t('result.scroll_hint') }}</p>
    <p class="league-summary-note">{{ $t('league.summary.no_ranking_note') }}</p>
  </div>
</template>

<style scoped>
.league-summary { margin-bottom: 16px; }
.league-summary-head { display: flex; align-items: baseline; gap: 8px; margin-bottom: 6px; }
.league-summary-title { font-size: .9rem; font-weight: 800; color: var(--text-heading); }
.league-summary-note { font-size: .72rem; color: var(--text-sub); }
.team-name-input {
  min-width: 120px; padding: 3px 8px;
  border: 1px dashed var(--border); border-radius: 5px;
  background: transparent; color: var(--text-heading); font-size: .82rem; font-weight: 600; font-family: inherit;
}
.team-name-input:focus { border-color: var(--accent); outline: none; }
.league-summary-empty { text-align: center; color: var(--text-sub); }
@media (width < 768px) {
  .team-name-input { min-width: 0; inline-size: 100%; }
}
@media (pointer: coarse) {
  .team-name-input { min-block-size: var(--hit-min); }
}
</style>
