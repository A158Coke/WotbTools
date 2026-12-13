<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Search, SlidersHorizontal, X } from 'lucide-vue-next'
import { useEventListener } from '@vueuse/core'
import AppButton from './AppButton.vue'
import SegmentedControl from './SegmentedControl.vue'
import TankCatalogChoice from './TankCatalogChoice.vue'

export type FilterKey = 'q' | 'tier' | 'nation' | 'type' | 'category' | 'sort'
export type ChoiceMode = 'inline' | 'menu'

export interface CatalogFilters {
  q: string
  tier: string
  nation: string
  type: string
  category: string
  sort: string
}

export interface CatalogOption {
  value: string
  label: string
}

export interface FilterChip {
  key: Exclude<FilterKey, 'q' | 'sort'>
  label: string
}

const props = defineProps<{
  title: string
  countText: string
  multiple: boolean
  draftCount: number
  selectedHere: number
  filteredCount: number
  isCompact: boolean
  filtersOpen: boolean
  hasFilters: boolean
  chips: FilterChip[]
  filters: CatalogFilters
  choiceMode: ChoiceMode
  layout: 'page' | 'dialog'
  autofocus: boolean
  nationOptions: CatalogOption[]
  tierOptions: CatalogOption[]
  typeOptions: CatalogOption[]
  categoryOptions: CatalogOption[]
  sortOptions: CatalogOption[]
}>()

const emit = defineEmits<{
  'query-input': [value: string]
  'update:filtersOpen': [value: boolean]
  'set-filter': [key: FilterKey, value: string]
  'clear-filters': []
  'select-filtered': [selected: boolean]
  'confirm-selection': []
  close: []
}>()

const { t } = useI18n()
const moreFiltersId = `tp-more-filters-${useId()}`
const queryModel = computed({
  get: () => props.filters.q,
  set: (value: string) => emit('query-input', value),
})
const toolbar = ref<HTMLElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)
const toggleButton = ref<HTMLButtonElement | null>(null)

watch(() => props.isCompact, async (compact) => {
  if (compact || !props.filtersOpen) return
  emit('update:filtersOpen', false)
  await nextTick()
  searchInput.value?.focus()
})

function toggleMore() {
  if (props.filtersOpen) return closeMore()
  emit('update:filtersOpen', true)
}

function closeMore() {
  emit('update:filtersOpen', false)
  nextTick(() => toggleButton.value?.isConnected && toggleButton.value.focus({ preventScroll: true }))
}

useEventListener(window, 'keydown', (event: KeyboardEvent) => {
  if (event.key !== 'Escape' || !props.isCompact || !props.filtersOpen) return
  if (!(event.target instanceof Element)) return
  if (event.target.closest('.catalog-select, [role="listbox"]')) return
  const scope = toolbar.value?.closest('[role="dialog"]') ?? toolbar.value
  if (!scope?.contains(event.target)) return
  event.preventDefault()
  event.stopPropagation()
  closeMore()
}, { capture: true })

function onTierChange(event: Event) {
  if (event.currentTarget instanceof HTMLSelectElement) emit('set-filter', 'tier', event.currentTarget.value)
}

function onSortChange(event: Event) {
  if (event.currentTarget instanceof HTMLSelectElement) emit('set-filter', 'sort', event.currentTarget.value)
}

function updateFilter(key: FilterKey, value: string) {
  emit('set-filter', key, value)
}

function removeChip(key: string) {
  if (['tier', 'nation', 'type', 'category'].includes(key)) updateFilter(key as Exclude<FilterKey, 'q' | 'sort'>, '')
}

if (props.autofocus) nextTick(() => searchInput.value?.focus())
</script>

<template>
  <div v-if="title" class="tc-dialog-head">
    <span id="tp-title">{{ title }}</span>
    <span id="tp-count" class="tp-count" data-testid="tank-count" aria-live="polite">{{ countText }}</span>
    <button id="tp-close" type="button" :title="t('armor.close')" :aria-label="t('armor.close')" @click="emit('close')">
      <X :size="20" aria-hidden="true" />
    </button>
  </div>

  <div v-if="multiple" class="tc-bulk-bar">
    <span aria-live="polite">{{ t('mobBulk.selected', { count: draftCount, hidden: draftCount - selectedHere }) }}</span>
    <AppButton size="sm" :disabled="!filteredCount || selectedHere === filteredCount" @click="emit('select-filtered', true)">{{ t('mobBulk.selectFilter') }}</AppButton>
    <AppButton size="sm" :disabled="!selectedHere" @click="emit('select-filtered', false)">{{ t('mobBulk.clearFilter') }}</AppButton>
    <AppButton variant="primary" size="sm" :disabled="!draftCount" @click="emit('confirm-selection')">{{ t('mobBulk.addN', { count: draftCount }) }}</AppButton>
  </div>

  <div ref="toolbar" class="tp-toolbar surface-glass-1" :class="{ 'is-dialog': layout === 'dialog', 'is-compact': isCompact }">
    <div class="tp-search-row">
      <label class="tp-search">
        <Search :size="16" class="tp-search-icon" aria-hidden="true" />
        <input
          ref="searchInput"
          v-model="queryModel"
          id="tp-search"
          type="search"
          data-testid="tank-search"
          data-tour="tankopedia-search"
          :aria-label="t('agentTanks.search_label')"
          :placeholder="t('agentTanks.search_ph')"
          autocomplete="off"
          enterkeyhint="search"
        >
      </label>
      <button
        v-if="isCompact"
        ref="toggleButton"
        type="button"
        class="tp-more-toggle"
        data-testid="filter-toggle"
        data-tour="tankopedia-filters"
        :aria-expanded="filtersOpen"
        :aria-controls="moreFiltersId"
        @click="toggleMore"
      >
        <SlidersHorizontal :size="16" aria-hidden="true" />
        <span>{{ t(filtersOpen ? 'filters.less' : 'filters.more') }}</span>
        <span v-if="chips.length" class="tp-more-badge">{{ chips.length }}</span>
      </button>
      <span v-if="!title" id="tp-count" class="tp-count" data-testid="tank-count" aria-live="polite">{{ countText }}</span>
      <AppButton v-if="hasFilters" size="sm" data-testid="catalog-clear" @click="emit('clear-filters')">{{ t('agentTanks.clear_filters') }}</AppButton>
    </div>

    <template v-if="isCompact">
      <div class="tp-filters-primary" data-testid="tank-filters-primary" data-tour="tankopedia-filters">
        <div class="tp-field tp-field-tier">
          <span class="tp-field-label">{{ t('agentTanks.tier') }}</span>
          <select id="tp-tier" data-testid="filter-tier" :value="filters.tier" :aria-label="t('agentTanks.tier')" @change="onTierChange">
            <option v-for="option in tierOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
        </div>
        <div class="tp-field">
          <span class="tp-field-label">{{ t('agentTanks.nation') }}</span>
          <TankCatalogChoice id="tp-nation" data-testid="filter-nation" :model-value="filters.nation" :options="nationOptions" :label="t('agentTanks.nation')" kind="nation" mode="menu" @update:model-value="value => updateFilter('nation', value)" />
        </div>
        <div class="tp-field">
          <span class="tp-field-label">{{ t('agentTanks.type') }}</span>
          <TankCatalogChoice id="tp-type" data-testid="filter-type" :model-value="filters.type" :options="typeOptions" :label="t('agentTanks.type')" kind="type" mode="menu" @update:model-value="value => updateFilter('type', value)" />
        </div>
      </div>

      <ul v-if="chips.length" class="tp-active-chips" data-testid="filter-chips" data-tour="tankopedia-filters">
        <li v-for="chip in chips" :key="chip.key">
          <button
            type="button"
            class="tp-chip"
            data-testid="filter-chip"
            :data-key="chip.key"
            :aria-label="t('filters.remove', { label: chip.label })"
            @click="removeChip(chip.key)"
          >
            <span>{{ chip.label }}</span>
            <X :size="14" aria-hidden="true" />
          </button>
        </li>
      </ul>

      <div
        v-if="filtersOpen"
        :id="moreFiltersId"
        class="tp-filters is-more"
        data-testid="tank-filters"
        data-tour="tankopedia-filters"
      >
        <div class="tp-field">
          <span class="tp-field-label">{{ t('agentTanks.category') }}</span>
          <TankCatalogChoice id="tp-category" data-testid="filter-category" :model-value="filters.category" :options="categoryOptions" :label="t('agentTanks.category')" kind="category" mode="menu" @update:model-value="value => updateFilter('category', value)" />
        </div>
        <div class="tp-field">
          <span class="tp-field-label">{{ t('agentTanks.sort') }}</span>
          <select id="tp-sort" data-testid="filter-sort" :value="filters.sort || 'name'" :aria-label="t('agentTanks.sort')" @change="onSortChange">
            <option v-for="option in sortOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
        </div>
      </div>
    </template>

    <div
      v-else
      class="tp-filters"
      :class="{ 'is-flat': choiceMode === 'inline' }"
      data-testid="tank-filters"
      data-tour="tankopedia-filters"
    >
      <div class="tp-field tp-nations">
        <span class="tp-field-label">{{ t('agentTanks.nation') }}</span>
        <TankCatalogChoice id="tp-nation" data-testid="filter-nation" :model-value="filters.nation" :options="nationOptions" :label="t('agentTanks.nation')" kind="nation" :mode="choiceMode" @update:model-value="value => updateFilter('nation', value)" />
      </div>
      <div class="tp-field tp-tiers">
        <span class="tp-field-label">{{ t('agentTanks.tier') }}</span>
        <select v-if="choiceMode !== 'inline'" id="tp-tier" data-testid="filter-tier" :value="filters.tier" :aria-label="t('agentTanks.tier')" @change="onTierChange">
          <option v-for="option in tierOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
        </select>
        <SegmentedControl v-else id="tp-tier" data-testid="filter-tier" :model-value="filters.tier" :options="tierOptions" :ariaLabel="t('agentTanks.tier')" presentation="chips" @update:model-value="value => updateFilter('tier', value)" />
      </div>
      <div class="tp-field">
        <span class="tp-field-label">{{ t('agentTanks.type') }}</span>
        <TankCatalogChoice id="tp-type" data-testid="filter-type" :model-value="filters.type" :options="typeOptions" :label="t('agentTanks.type')" kind="type" :mode="choiceMode" @update:model-value="value => updateFilter('type', value)" />
      </div>
      <div class="tp-field">
        <span class="tp-field-label">{{ t('agentTanks.category') }}</span>
        <TankCatalogChoice id="tp-category" data-testid="filter-category" :model-value="filters.category" :options="categoryOptions" :label="t('agentTanks.category')" kind="category" :mode="choiceMode" @update:model-value="value => updateFilter('category', value)" />
      </div>
      <div class="tp-field">
        <span class="tp-field-label">{{ t('agentTanks.sort') }}</span>
        <SegmentedControl
          id="tp-sort"
          data-testid="filter-sort"
          :model-value="filters.sort || 'name'"
          :options="sortOptions"
          presentation="chips"
          :ariaLabel="t('agentTanks.sort')"
          @update:model-value="value => updateFilter('sort', value)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.tc-bulk-bar { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2); padding-block: var(--space-2); }
.tc-bulk-bar span { margin-inline-end: auto; }

.tc-dialog-head { display: flex; align-items: center; gap: var(--space-3); flex: none; }
#tp-title { flex: 1; min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--type-h3); }
#tp-close {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  inline-size: var(--scene-hit);
  block-size: var(--scene-hit);
  padding: 0;
  border: var(--border-width) solid var(--color-border-subtle);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-primary);
  cursor: pointer;
}

.tp-count { color: var(--color-text-secondary); font: var(--type-caption); font-variant-numeric: tabular-nums; }

.tp-toolbar {
  position: relative;
  z-index: var(--table-z-row);
  display: grid;
  gap: var(--space-2);
  padding: var(--space-3);
  border: var(--border-width) solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
}
.tp-toolbar.is-dialog {
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  backdrop-filter: none;
}
.tp-search-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); flex: none; }
.tp-search { position: relative; flex: 1 1 var(--form-field-min); min-inline-size: 0; }
.tp-toolbar.is-compact .tp-search { flex: 1 1 0; min-inline-size: calc(var(--form-field-min) * 0.75); }
.tp-search-icon { position: absolute; inset-block-start: 50%; inset-inline-start: var(--space-3); color: var(--color-text-tertiary); transform: translateY(-50%); pointer-events: none; }
.tp-search input,
.tp-field select {
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: var(--control-h-md);
  border: var(--border-width) solid var(--color-border-strong);
  border-radius: var(--radius-md);
  background: var(--color-surface-1);
  color: var(--color-text-primary);
  font: var(--type-body);
}
.tp-search input { padding: 0 var(--space-3) 0 var(--space-8); }
.tp-field select { padding: 0 var(--space-2); }
.tp-search input:focus-visible,
.tp-field select:focus-visible,
.tp-more-toggle:focus-visible,
.tp-chip:focus-visible { outline: var(--focus-outline); outline-offset: var(--focus-outline-offset); }
.tp-search input::placeholder { color: var(--color-text-tertiary); }

.tp-more-toggle,
.tp-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-inline-size: var(--hit-min);
  min-block-size: max(var(--control-h-md), var(--hit-min));
  border-radius: var(--radius-full);
  corner-shape: round;
  font: var(--type-body);
  cursor: pointer;
}
.tp-more-toggle {
  flex: none;
  padding: 0 var(--space-3);
  border: var(--border-width) solid var(--color-border-strong);
  background: var(--color-surface-1);
  color: var(--color-text-primary);
  font-weight: 600;
  white-space: nowrap;
}
.tp-more-badge {
  display: inline-grid;
  place-items: center;
  min-inline-size: var(--space-5);
  block-size: var(--space-5);
  padding: 0 var(--space-1);
  border-radius: var(--radius-full);
  corner-shape: round;
  background: var(--color-accent);
  color: var(--color-on-accent);
  font: var(--type-caption);
  font-weight: 600;
}

.tp-filters-primary {
  display: grid;
  grid-template-columns: minmax(0, 0.72fr) minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--space-2);
  align-items: end;
}
.tp-filters-primary .tp-field,
.tp-filters.is-more .tp-field { min-inline-size: 0; }
.tp-filters-primary :deep(button),
.tp-filters-primary select,
.tp-filters.is-more :deep(button),
.tp-filters.is-more select { min-block-size: max(var(--control-h-md), var(--hit-min)); }

.tp-active-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.tp-chip {
  padding: 0 var(--space-2) 0 var(--space-3);
  border: var(--border-width) solid var(--color-border-subtle);
  background: var(--color-surface-2);
  color: var(--color-text-primary);
}

.tp-filters { display: flex; flex-wrap: wrap; align-items: start; gap: var(--space-3); flex: none; padding-block-start: var(--space-3); border-block-start: var(--border-width) solid var(--color-border-subtle); }
.tp-filters.is-more { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-2); padding-block-start: var(--space-2); }
.tp-field { display: grid; gap: var(--space-1); min-inline-size: min(100%, var(--form-field-min)); flex: 1; }
.tp-filters.is-flat .tp-nations, .tp-filters.is-flat .tp-tiers { flex-basis: 100%; }
.tp-field-label { color: var(--color-text-secondary); font: var(--type-caption); }

@media (hover: hover) {
  .tp-more-toggle:hover { border-color: var(--color-accent); color: var(--color-accent-text); }
  .tp-chip:hover { border-color: var(--color-border-strong); background: var(--color-surface-3); }
}

@media (width < 768px) {
  .tp-toolbar:not(.is-dialog) { padding: var(--space-2); }
}

@media (pointer: coarse) and (orientation: landscape) and (height <= 520px) {
  .tp-toolbar.is-compact:not(.is-dialog) {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    padding: var(--space-2);
  }

  .tp-toolbar.is-compact:not(.is-dialog) .tp-search-row { flex: 5 1 22rem; min-inline-size: 0; }
  .tp-toolbar.is-compact:not(.is-dialog) .tp-filters-primary { flex: 4 1 17rem; min-inline-size: 0; }
  .tp-toolbar.is-compact:not(.is-dialog) :is(.tp-active-chips, .tp-filters.is-more) { flex-basis: 100%; }
}
</style>
