<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { usePageScrollScope } from '../composables/usePageScrollScope.js'
import { useI18n } from 'vue-i18n'
import { BookOpen } from 'lucide-vue-next'
import { fetchTankEncyclopedia, loadTankIconCrops, tankImageUrl } from '../scene/agentData.js'
import { tankIconCropTransform } from '../utils/tankIconCrop.js'
import { tankNationLabel } from '../scene/tankMeta.js'
import { loadTechTree } from '../utils/researchCatalog.js'
import { techTreeGrid, techTreeNations } from '../utils/techTreeLayout.js'
import { locationForView } from '../app/navigation'
import AppButton from './AppButton.vue'
import TankCatalogIcon from './TankCatalogIcon.vue'
import AgentTechTreeCanvas from './AgentTechTreeCanvas.vue'
import { useTableFill } from '../composables/useDesktopFill.js'

const VIEW = 'agent-techtree'
const NATIONS = techTreeNations()

const { t, te } = useI18n()
const route = useRoute()
const router = useRouter()

const urlNation = computed(() => (NATIONS.includes(String(route.query.nation)) ? String(route.query.nation) : NATIONS[0]))
function writeState(patch) {
  const next = { ...route.query, view: VIEW, ...patch }
  if (patch.nation != null && !NATIONS.includes(String(patch.nation))) next.nation = NATIONS[0]
  router.replace({ query: next })
}

const nationLabel = nation => tankNationLabel(t, te, nation)

const nationTabs = ref(null)
const focusedNation = ref(urlNation.value)
function revealNation(tab) {
  const strip = nationTabs.value
  if (!strip || !tab) return
  const bounds = strip.getBoundingClientRect()
  const item = tab.getBoundingClientRect()
  if (item.left < bounds.left) strip.scrollLeft += item.left - bounds.left
  else if (item.right > bounds.right) strip.scrollLeft += item.right - bounds.right
}
watch([urlNation, nationTabs], ([nation, tabs]) => {
  focusedNation.value = nation
  revealNation(tabs?.querySelector('[aria-selected="true"]'))
}, { flush: 'post' })

function onNationKeydown(event) {
  const tabs = [...event.currentTarget.querySelectorAll('[role="tab"]')]
  const index = tabs.indexOf(event.target)
  const offsets = { ArrowRight: 1, ArrowLeft: -1 }
  let target
  if (event.key in offsets) target = tabs[(index + offsets[event.key] + tabs.length) % tabs.length]
  if (event.key === 'Home') target = tabs[0]
  if (event.key === 'End') target = tabs.at(-1)
  if (!target) return
  event.preventDefault()
  focusedNation.value = target.dataset.nation
  target.focus({ preventScroll: true })
  revealNation(target)
}

const tree = ref(null)
const treeState = ref('loading')
const treeError = ref('')
let treeRequest = 0

async function loadTree(nation) {
  const request = ++treeRequest
  treeState.value = 'loading'
  treeError.value = ''
  tree.value = null
  try {
    const data = await loadTechTree(nation)
    if (request !== treeRequest) return
    tree.value = data
    treeState.value = 'ready'
  } catch (e) {
    if (request !== treeRequest) return
    console.error('tech tree load failed:', e)
    treeError.value = String(e?.message || e)
    treeState.value = 'error'
  }
}
watch(urlNation, nation => loadTree(nation), { immediate: true })

const cache = ref({})
const cacheState = ref('loading')
async function loadCache() {
  cacheState.value = 'loading'
  try {
    cache.value = await fetchTankEncyclopedia()
    cacheState.value = 'ready'
  } catch (e) {
    console.error('tank cache load failed:', e)
    cacheState.value = 'error'
  }
}
onMounted(loadCache)

const ICON_ASPECT = 97 / 60
const iconCrops = ref(null)
onMounted(() => {
  loadTankIconCrops().then((crops) => { iconCrops.value = crops })
})
function iconCropStyle(tankId) {
  const transform = tankIconCropTransform(iconCrops.value?.[String(tankId)], ICON_ASPECT)
  return transform ? { transform } : null
}

const costByStem = computed(() => {
  const out = new Map()
  for (const edge of tree.value?.edges || []) {
    const xp = Number(edge?.cost?.xp)
    if (!Number.isFinite(xp)) continue
    const prev = out.get(edge.to)
    if (prev == null || xp < prev) out.set(edge.to, xp)
  }
  return out
})

const grid = computed(() => (tree.value ? techTreeGrid(tree.value) : null))

const PORTRAIT_QUERY = '(width < 768px) and (orientation: portrait)'
const portraitQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia(PORTRAIT_QUERY)
  : null
const portrait = ref(!!portraitQuery?.matches)
const syncPortrait = () => { portrait.value = !!portraitQuery?.matches }
onMounted(() => {
  portraitQuery?.addEventListener?.('change', syncPortrait)
  syncPortrait()
})
onBeforeUnmount(() => portraitQuery?.removeEventListener?.('change', syncPortrait))

const pageScroll = usePageScrollScope('techtree:canvas')
watch(tree, (data) => {
  if (data) pageScroll.request({ nation: urlNation.value }).commit()
}, { flush: 'sync' })
function openResearch(node) {
  if (!node?.tankId) return
  const dest = locationForView('agent-tankopedia', route)
  const query = { ...dest.query, view: 'agent-tankopedia', tank: String(node.tankId) }
  for (const key of ['nation', 'config', 'engine', 'track', 'shell']) delete query[key]
  router.push({ path: dest.path, query })
}
function openTankopedia() {
  const dest = locationForView('agent-tankopedia', route)
  router.push({ path: dest.path, query: { ...dest.query, view: 'agent-tankopedia' } })
}

onMounted(() => {
  const id = Number(route.query.tank)
  if (!Number.isInteger(id) || id <= 0) return
  const dest = locationForView('agent-tankopedia', route)
  const query = { ...dest.query, view: 'agent-tankopedia', tank: String(id) }
  delete query.nation
  router.replace({ path: dest.path, query })
})
const fillRoot = ref(null)
const { mode } = useTableFill(fillRoot, 'techtree:canvas')
</script>

<template>
  <section class="techtree" ref="fillRoot" :data-scroll-mode="mode" :class="{ 'page-fill': mode === 'pane' }" data-testid="techtree">
    <header class="tt-header ui-card">
      <h1>{{ t('research.title') }}</h1>
      <AppButton variant="secondary" size="sm" data-testid="techtree-tankopedia" @click="openTankopedia">
        <BookOpen :size="16" aria-hidden="true" />
        {{ t('nav.tankopedia') }}
      </AppButton>
    </header>

    <p v-if="cacheState === 'error'" class="tt-status" role="status">{{ t('research.cache_unavailable') }}</p>

    <div ref="nationTabs" class="tt-tabs" role="tablist" @keydown="onNationKeydown" :aria-label="t('research.nation_tabs')">
      <button
        v-for="nation in NATIONS"
        :key="nation"
        type="button"
        role="tab"
        class="tt-tab"
        :class="{ 'is-on': nation === urlNation }"
        :tabindex="nation === focusedNation ? 0 : -1"
        :data-nation="nation"
        @focus="focusedNation = nation"
        :aria-selected="nation === urlNation ? 'true' : 'false'"
        :data-testid="`techtree-nation-${nation}`"
        @click="writeState({ nation, tank: null })"
      >
        <TankCatalogIcon kind="nation" :value="nation" />{{ nationLabel(nation) }}
      </button>
    </div>

    <AgentTechTreeCanvas
      :state="treeState"
      :error="treeError"
      :grid="grid"
      :nation="urlNation"
      :portrait="portrait"
      :summaries="cache"
      :cost-by-stem="costByStem"
      :image-url="tankImageUrl"
      :icon-style="iconCropStyle"
      @retry="loadTree(urlNation)"
      @select-node="openResearch"
    />
  </section>
</template>

<style scoped>
.techtree {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3) var(--gutter) var(--space-4);
  color: var(--color-text-primary);
  min-inline-size: 0;
}

.tt-header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-3);
}

.tt-header h1 { margin: 0; min-inline-size: 0; font: var(--type-h2); overflow-wrap: anywhere; }
.tt-header :deep(.app-button) { flex: none; min-block-size: var(--hit-min-comfortable); }

.tt-status { margin: 0; color: var(--color-text-secondary); font: var(--type-body); }

.tt-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-block-size: var(--hit-min);
  padding: var(--space-1) var(--space-3);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-full);
  corner-shape: round;
  background: var(--color-surface-1);
  color: var(--color-text-secondary);
  font: var(--type-body);
  cursor: pointer;
}
.tt-tabs { display: flex; flex: none; flex-wrap: wrap; gap: var(--space-1); }
.tt-tab.is-on { border-color: var(--color-accent); color: var(--color-accent-text); background: color-mix(in oklab, var(--color-accent) 14%, var(--color-surface-1)); }
.tt-tab:focus-visible { outline: var(--focus-outline); outline-offset: var(--focus-outline-offset); }

@media (hover: hover) {
  .tt-tab:hover { border-color: var(--color-border-strong); color: var(--color-text-primary); }
}
@media (width < 768px) {
  .techtree {
    gap: var(--space-2);
    padding-block: var(--space-3);
  }
}

@media (height <= 520px) {
  .techtree {
    gap: var(--space-1);
    padding-block: var(--space-1) var(--space-2);
  }
  .tt-header { padding-block: 0; }
}

@media (width < 768px), (height <= 520px) {
  .tt-tabs {
    flex-wrap: nowrap;
    overflow-x: auto;
    overscroll-behavior-inline: contain;
    scrollbar-width: none;
  }
  .tt-tabs::-webkit-scrollbar { display: none; }
  .tt-tab { flex: 0 0 auto; white-space: nowrap; }
}
</style>
