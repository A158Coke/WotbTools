<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Search } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import type { DiffTankRow } from '../../composables/useVersionDiffPage.js'
import AppButton from '../AppButton.vue'

const props = defineProps<{ items: DiffTankRow[]; gridClass: string }>()
const { t } = useI18n()
const pageSize = 12
const page = ref(1)
const query = ref('')
const matches = computed(() => {
  const text = query.value.trim().toLowerCase()
  if (!text) return props.items
  return props.items.filter(row => row.name?.toLowerCase().includes(text) || String(row.id) === text)
})
const pages = computed(() => Math.ceil(matches.value.length / pageSize))
const rows = computed(() => matches.value.slice((page.value - 1) * pageSize, page.value * pageSize))
const selected = ref<number | null>(null)

watch(query, () => {
  page.value = 1
  selected.value = null
})

function toggle(id: number, open: boolean) {
  if (open) selected.value = id
  else if (selected.value === id) selected.value = null
}

function go(target: number) {
  if (target < 1 || target > pages.value) return
  selected.value = null
  page.value = target
}
</script>

<template>
  <div v-if="items.length > pageSize" class="vd-pages">
    <label class="vd-search">
      <Search :size="16" aria-hidden="true" />
      <input v-model="query" type="search" :placeholder="t('versionDiff.filters.search')" :aria-label="t('versionDiff.filters.search')">
    </label>
    <div v-if="pages > 1" class="vd-page-buttons">
      <AppButton size="sm" :disabled="page === 1" @click="go(page - 1)">{{ t('hundred.prev') }}</AppButton>
      <span aria-live="polite">{{ t('hofPager.pages', { page, total: pages }) }}</span>
      <AppButton size="sm" :disabled="page === pages" @click="go(page + 1)">{{ t('hundred.next') }}</AppButton>
    </div>
    <span v-else-if="!matches.length" class="vd-muted" role="status">{{ t('versionDiff.empty') }}</span>
  </div>
  <div :class="gridClass">
    <slot :rows="rows" :selected="selected" :toggle="toggle" />
  </div>
</template>

<style scoped>
.vd-pages, .vd-page-buttons {
  display: flex;
  justify-content: center;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.vd-pages {
  justify-content: space-between;
  padding-block-end: var(--space-2);
  color: var(--color-text-secondary);
  font: var(--type-caption);
}
</style>
