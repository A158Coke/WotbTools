<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { SlidersHorizontal, X } from 'lucide-vue-next'
import SegmentedControl from './SegmentedControl.vue'
import type { FilterChip, HofBoardLayout } from './hofBoardShared.js'

const props = withDefaults(defineProps<{
  chips?: readonly FilterChip[]
  collapsible?: boolean
  showLayoutToggle?: boolean
  layout?: HofBoardLayout
  toolbarClass?: string
  moreActiveCount?: number
}>(), {
  chips: () => [],
  collapsible: false,
  showLayoutToggle: false,
  layout: 'table',
  toolbarClass: '',
})

const emit = defineEmits<{
  'remove-chip': [key: string]
  'update:layout': [value: HofBoardLayout]
}>()

const { t } = useI18n()
const moreOpen = ref(false)
const morePanelId = `hof-more-${useId()}`

watch(() => props.collapsible, (collapsible) => {
  if (!collapsible) moreOpen.value = false
})

const badgeCount = computed(() => props.moreActiveCount ?? props.chips.length)
const layoutOptions = computed(() => [
  { value: 'table', label: t('workspace.layout_table'), testid: 'hof-layout-table' },
  { value: 'cards', label: t('workspace.layout_cards'), testid: 'hof-layout-cards' },
])

function toggleMore() {
  moreOpen.value = !moreOpen.value
}

function onLayoutUpdate(value: string) {
  emit('update:layout', value === 'cards' ? 'cards' : 'table')
}
</script>

<template>
  <section class="hof-filter-bar" data-testid="hof-filter-bar" data-tour="hof-filters">
    <div v-if="!collapsible" class="lb-toolbar" :class="toolbarClass" data-tour="hof-filter-options">
      <slot name="primary" />
      <slot name="secondary" />
      <slot name="actions" />
    </div>
    <div v-else class="lb-toolbar hof-toolbar-primary" :class="toolbarClass" data-testid="hof-primary-filters">
      <slot name="primary" />
    </div>

    <div v-if="collapsible || showLayoutToggle || chips.length" class="hof-filter-controls">
      <button
        v-if="collapsible"
        type="button"
        class="hof-more-toggle"
        data-testid="filter-toggle"
        :aria-expanded="moreOpen"
        :aria-controls="morePanelId"
        @click="toggleMore"
      >
        <SlidersHorizontal :size="16" aria-hidden="true" />
        <span>{{ t(moreOpen ? 'filters.less' : 'filters.more') }}</span>
        <span v-if="badgeCount" class="hof-more-badge">{{ badgeCount }}</span>
      </button>

      <ul v-if="chips.length" class="hof-chip-list" data-testid="filter-chips">
        <li v-for="chip in chips" :key="chip.key">
          <button
            type="button"
            class="hof-chip"
            data-testid="filter-chip"
            :data-key="chip.key"
            :aria-label="t('filters.remove', { label: chip.label })"
            @click="emit('remove-chip', chip.key)"
          >
            <span>{{ chip.label }}</span>
            <X :size="14" aria-hidden="true" />
          </button>
        </li>
      </ul>

      <SegmentedControl
        v-if="showLayoutToggle"
        class="hof-layout-toggle"
        :model-value="layout"
        :options="layoutOptions"
        :ariaLabel="t('workspace.layout')"
        data-testid="hof-layout"
        @update:model-value="onLayoutUpdate"
      />
    </div>

    <div
      v-if="collapsible && moreOpen"
      :id="morePanelId"
      class="lb-toolbar hof-toolbar-more"
      data-testid="hof-more-filters"
      data-tour="hof-filter-options"
    >
      <slot name="secondary" />
      <slot name="actions" />
    </div>

    <slot name="footer" />
  </section>
</template>

<style scoped>
.hof-filter-bar {
  position: relative;
  z-index: var(--table-z-row);
  display: grid;
  gap: var(--space-2);
  margin-block: var(--space-3) var(--space-2);
}

.hof-filter-bar > .lb-toolbar {
  margin: 0;
}

.hof-filter-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  min-inline-size: 0;
}

.hof-more-toggle,
.hof-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-inline-size: var(--hit-min);
  min-block-size: max(var(--control-h-sm), var(--hit-min));
  border-radius: var(--radius-full);
  corner-shape: round;
  font: var(--type-body);
  cursor: pointer;
}

.hof-more-toggle {
  padding: 0 var(--space-3);
  border: var(--border-width) solid var(--color-border-strong);
  background: var(--color-surface-1);
  color: var(--color-text-primary);
  font-weight: 600;
}

.hof-more-badge {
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

.hof-chip-list {
  display: contents;
  margin: 0;
  padding: 0;
  list-style: none;
}

.hof-chip {
  padding: 0 var(--space-2) 0 var(--space-3);
  border: var(--border-width) solid var(--color-border-subtle);
  background: var(--color-surface-2);
  color: var(--color-text-primary);
}

.hof-layout-toggle {
  margin-inline-start: auto;
}

.hof-more-toggle:focus-visible,
.hof-chip:focus-visible {
  outline: var(--focus-outline);
  outline-offset: var(--focus-outline-offset);
}

@media (hover: hover) {
  .hof-more-toggle:hover {
    border-color: var(--color-accent);
    color: var(--color-accent-text);
  }

  .hof-chip:hover {
    border-color: var(--color-border-strong);
    background: var(--color-surface-3);
  }
}

@media (width < 768px) {
  .hof-filter-bar {
    margin-block: var(--space-2);
  }
}
</style>
