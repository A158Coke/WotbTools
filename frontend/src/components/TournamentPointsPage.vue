<script setup lang="ts">
import { onScopeDispose, ref, watch, computed } from 'vue'
import { usePageScrollScope } from '../composables/usePageScrollScope.js'
import { useI18n } from 'vue-i18n'
import ShowcaseHero from './ShowcaseHero.vue'
import AppButton from './AppButton.vue'
import MenuButton from './MenuButton.vue'
import Banner from './Banner.vue'
import TournamentEventSelect from './TournamentEventSelect.vue'
import TournamentPointsTable from './TournamentPointsTable.vue'
import { getTournamentStandings, getTournamentDataSource, listTournamentEvents, TOURNAMENT_REGIONS, TOURNAMENT_SEASONS } from '../api/tournament-points.js'
import type { TournamentEvent, TournamentStandings, TournamentDataSource } from '../api/tournament-points.js'
import { apiErrorLabel } from '../utils/display.js'
import { Feature } from '../app/featureCapabilities.js'
import { useFeatureGate } from '../composables/useFeatureGate.js'
import { isAndroidApp } from '../composables/usePlatformBridge.js'
import { downloadBlob } from '../utils/exportReplayPng.js'
import { projectTournamentPoints, createTournamentPointsXlsx, printTournamentPoints } from '../utils/tournamentPointsExport.js'
import '../styles/tournament-points.css'
import { useTableFill } from '../composables/useDesktopFill.js'
const { t, te, locale } = useI18n()
const { availability } = useFeatureGate()
const network = computed(() => availability(Feature.TOURNAMENT_POINTS))
const events = ref<TournamentEvent[]>([])
const pageScroll = usePageScrollScope<{ eventId: number }>('tournament:standings', {
  accept: q => Number.isSafeInteger(q.eventId) && q.eventId > 0,
})
const eventId = ref<number | null>(pageScroll.initial?.eventId ?? null)
const standings = ref<TournamentStandings | null>(null)
const dataSource = ref<TournamentDataSource | null>(null)
const dataSourceError = ref<unknown>(null)
const loading = ref(false)
const error = ref<unknown>(null)
const noInitialStandings = ref(false)
const exporting = ref(false)
const exportMessage = ref('')
const exportDisabled = computed(() => exporting.value || loading.value || !!error.value || !standings.value?.rows.length || standings.value.event.id !== eventId.value)
const exportItems = computed(() => [
  { key: 'xlsx', label: t('tournament.exportExcel'), testid: 'tournament-export-xlsx' },
  { key: 'pdf', label: t('tournament.exportPdf'), testid: 'tournament-export-pdf' },
])
async function exportBoard(format: string) {
  if (exportDisabled.value || !standings.value) return
  exportMessage.value = ''
  if (format === 'pdf' && isAndroidApp()) { exportMessage.value = t('tournament.exportPdfBrowser'); return }
  const source = standings.value
  const table = projectTournamentPoints(source, locale.value, t)
  exporting.value = true
  try {
    if (format === 'xlsx' && table) {
      const file = await createTournamentPointsXlsx(table)
      await downloadBlob(file.blob, file.filename)
    } else if (format === 'pdf' && table) await printTournamentPoints(table)
  } catch { exportMessage.value = t('tournament.exportFailed') }
  finally { exporting.value = false }
}
let controller = new AbortController(), generation = 0, initialSelectionDone = false
async function loadDataSource(id: number, gen: number, signal: AbortSignal) {
  const ownsSource = () => gen === generation && eventId.value === id && !signal.aborted && network.value.available
  try {
    const source = await getTournamentDataSource(id, signal)
    if (ownsSource()) dataSource.value = source
  } catch (value) { if (ownsSource()) dataSourceError.value = value }
}
async function findInitialStandings(values: TournamentEvent[], signal: AbortSignal): Promise<TournamentStandings | null> {
  const cnEvents = values.filter(event => event.region === 'CN')
  const candidates = [...(cnEvents.length ? cnEvents : values)].sort((a, b) => b.year - a.year
    || TOURNAMENT_SEASONS.indexOf(b.season) - TOURNAMENT_SEASONS.indexOf(a.season)
    || TOURNAMENT_REGIONS.indexOf(a.region) - TOURNAMENT_REGIONS.indexOf(b.region))
  for (const event of candidates) {
    const result = await getTournamentStandings(event.id, signal)
    if (signal.aborted) return null
    if (result.days.some(day => day.published)) return result
  }
  return null
}
async function loadEvents(selectInitial = !initialSelectionDone) {
  if (!network.value.available) return
  controller.abort()
  controller = new AbortController()
  const gen = ++generation
  loading.value = true
  error.value = null
  dataSource.value = null
  dataSourceError.value = null
  try {
    const values = await listTournamentEvents(false, controller.signal)
    if (gen !== generation) return
    events.value = values
    if (eventId.value !== null && !values.some(event => event.id === eventId.value)) eventId.value = null
    if (selectInitial && eventId.value === null) {
      noInitialStandings.value = false
      const initial = await findInitialStandings(values, controller.signal)
      if (gen !== generation || eventId.value !== null) return
      standings.value = initial
      if (initial) pageScroll.request({ eventId: initial.event.id }).commit()
      eventId.value = initial?.event.id ?? null
      initialSelectionDone = true
      noInitialStandings.value = eventId.value === null && values.length > 0
      if (initial) void loadDataSource(initial.event.id, gen, controller.signal)
    } else if (eventId.value !== null) {
      await loadBoard()
    }
  } catch (value) { if (gen === generation) error.value = value }
  finally { if (gen === generation) loading.value = false }
}
async function loadBoard() {
  controller.abort()
  controller = new AbortController()
  const gen = ++generation
  standings.value = null
  dataSource.value = null
  dataSourceError.value = null
  noInitialStandings.value = false
  error.value = null
  loading.value = false
  if (!eventId.value || !network.value.available) return
  const id = eventId.value
  const scrollRequest = pageScroll.request({ eventId: id })
  loading.value = true
  void loadDataSource(id, gen, controller.signal)
  try {
    const result = await getTournamentStandings(id, controller.signal)
    if (gen === generation) { standings.value = result; scrollRequest.commit() }
  } catch (value) { if (gen === generation) error.value = value }
  finally { if (gen === generation) loading.value = false }
}
watch(eventId, id => {
  if (id !== null && standings.value?.event.id !== id) void loadBoard()
})
watch(() => network.value.available, available => {
  if (available) void loadEvents(!initialSelectionDone || noInitialStandings.value)
  else { generation++; controller.abort(); loading.value = false; dataSource.value = null; dataSourceError.value = null; standings.value = null }
}, { immediate: true })
onScopeDispose(() => { generation++; controller.abort() })
const fillRoot = ref<HTMLElement | null>(null)
const { desktop: fill, mode } = useTableFill(fillRoot, 'tournament:standings')
</script>
<template>
  <div class="tournament-page tournament-stack" ref="fillRoot" :data-scroll-mode="mode" :class="{ 'page-fill': mode === 'pane' }">
    <ShowcaseHero :height-mode="fill ? 'content' : 'showcase'" :compact="fill" section="events" :kicker="$t('nav.groups.events')" :title="$t('tournament.title')" :description="$t('tournament.heroDescription')"><template #actions>
      <MenuButton :label="$t(exporting ? 'tournament.exporting' : 'tournament.export')" :items="exportItems" :disabled="exportDisabled" data-testid="tournament-export" data-tour="tournament-export" @select="exportBoard" />
      <AppButton :disabled="loading || !network.available" @click="eventId ? loadBoard() : loadEvents(true)">{{ $t('tournament.refresh') }}</AppButton>
    </template></ShowcaseHero>
    <Banner v-if="!network.available">{{ $t(network.messageKey || 'featureOffline.tournamentPoints') }}</Banner>
    <Banner v-if="error" tone="danger">{{ apiErrorLabel(t, te, error) }}</Banner>
    <Banner v-if="exportMessage" role="status">{{ exportMessage }}</Banner>
    <TournamentEventSelect data-tour="tournament-event" v-model="eventId" :events="events" :disabled="loading" />
    <Banner v-if="dataSourceError" tone="warning" data-testid="tournament-data-source-error">{{ $t('tournament.dataSourceLoadFailed') }} {{ apiErrorLabel(t, te, dataSourceError) }}</Banner>
    <div v-if="dataSource?.csvImported && dataSource.attribution" class="tournament-actions" data-testid="tournament-data-source">
      <span>{{ $t('tournament.dataSource') }}</span><AppButton :href="dataSource.attribution.url" target="_blank" rel="noopener noreferrer" size="sm">{{ dataSource.attribution.name }}</AppButton>
    </div>
    <div v-if="!standings" data-scroll-id="tournament:standings">
      <p v-if="loading" role="status">{{ $t('tournament.loading') }}</p>
      <p v-else-if="!events.length" class="tournament-muted">{{ $t('tournament.noEvents') }}</p>
      <p v-else-if="!eventId" class="tournament-muted">{{ $t(noInitialStandings ? 'tournament.empty' : 'tournament.selectEvent') }}</p>
    </div>
    <p v-else-if="loading" role="status">{{ $t('tournament.loading') }}</p>
    <TournamentPointsTable data-tour="tournament-standings" v-if="standings" :standings="standings" public-view />
  </div>
</template>
