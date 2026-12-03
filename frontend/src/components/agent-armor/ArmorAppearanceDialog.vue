<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check, ImageOff, Search } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import AppButton from '../AppButton.vue'
import AppDialog from '../AppDialog.vue'
import { useIncrementalList } from '../../composables/useIncrementalList.js'
import type { AppearanceOption } from '../../scene/tankViewer/appearance.js'

const props = defineProps<{
  open: boolean
  title: string
  selected: string
  options: AppearanceOption[]
}>()
const emit = defineEmits<{ close: []; select: [value: string] }>()
const { t } = useI18n()
const query = ref('')
const failed = ref(new Set<string>())
const pane = ref<HTMLElement | null>(null)

function normalized(text: string) {
  return text.normalize('NFKC').toLocaleLowerCase().trim()
}
const filtered = computed(() => {
  const search = normalized(query.value)
  return search ? props.options.filter(item => normalized(item.search).includes(search)) : props.options
})
const { visible, hasMore, loadMore, sentinel } = useIncrementalList(filtered, {
  pageSize: 32,
  resetKey: () => [props.open, props.title, query.value].join('|'),
  rootMargin: '240px 0px',
})
const cards = computed(() => visible.value as AppearanceOption[])

watch(() => props.open, () => {
  query.value = ''
  failed.value = new Set()
})
watch(query, () => { pane.value?.scrollTo(0, 0) })

function markImageFailed(source: string) {
  failed.value.add(source)
}
</script>

<template>
  <AppDialog :open="open" :title="title" size="xl" data-testid="armor-appearance-dialog" @close="emit('close')">
    <div class="appearance-catalog">
      <label class="appearance-search">
        <Search :size="18" aria-hidden="true" />
        <input
          v-model="query"
          type="search"
          data-autofocus
          data-testid="armor-appearance-search"
          :aria-label="t('armor.appearance_search')"
          :placeholder="t('armor.appearance_search')"
        >
      </label>
      <div ref="pane" class="appearance-results">
        <p v-if="!cards.length" data-testid="armor-appearance-empty">{{ t('armor.appearance_empty') }}</p>
        <ul v-else class="appearance-grid">
          <li v-for="item in cards" :key="item.value">
            <button
              type="button"
              class="appearance-card"
              :class="{ 'appearance-card-stock': item.value === 'stock' }"
              :aria-pressed="selected === item.value"
              :disabled="item.unavailable"
              :data-appearance-key="item.value"
              data-testid="armor-appearance-card"
              @click="emit('select', item.value)"
            >
              <span v-if="item.value !== 'stock'" class="appearance-media">
                <ImageOff v-if="!item.preview || failed.has(item.preview)" :size="22" aria-hidden="true" />
                <img
                  v-else
                  :key="item.preview"
                  :src="item.preview"
                  :class="{ 'is-scene': item.scene }"
                  alt=""
                  loading="lazy"
                  decoding="async"
                  @error="markImageFailed(item.preview!)"
                >
                <Check v-if="selected === item.value" class="appearance-check" :size="18" aria-hidden="true" />
              </span>
              <span class="appearance-card-label">
                <Check v-if="item.value === 'stock' && selected === item.value" :size="16" aria-hidden="true" />
                {{ item.label }}
              </span>
              <small v-if="item.unavailable" class="appearance-unavailable">{{ t('armor.appearance_unsupported') }}</small>
            </button>
          </li>
        </ul>
        <div v-if="hasMore" :ref="sentinel" class="appearance-more">
          <AppButton @click="loadMore">{{ t('armor.appearance_more', { n: filtered.length - cards.length }) }}</AppButton>
        </div>
      </div>
    </div>
  </AppDialog>
</template>

<style scoped>
.appearance-catalog {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  gap: var(--space-3);
  height: min(42rem, 68dvh);
  min-width: 0;
}

.appearance-search {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--control-h-md);
  padding-inline: var(--space-1);
  border-block-end: 1px solid var(--color-border-subtle);
  color: var(--color-text-secondary);
}

.appearance-search:focus-within {
  outline: var(--focus-outline);
}

.appearance-search input {
  flex: 1;
  min-width: 0;
  min-height: var(--control-h-md);
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--color-text-primary);
  font: var(--type-body);
}

.appearance-results {
  container: armor-appearance / inline-size;
  overflow: auto;
  overscroll-behavior: contain;
  padding: var(--space-1);
}

.appearance-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 8.75rem), 1fr));
  align-items: stretch;
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.appearance-card {
  display: grid;
  grid-template-rows: auto 1fr auto;
  gap: var(--space-2);
  width: 100%;
  height: 100%;
  padding: var(--space-1);
  border: 0;
  background: transparent;
  color: var(--color-text-primary);
  text-align: center;
  cursor: pointer;
}

.appearance-card:hover:not(:disabled) .appearance-card-label {
  text-decoration: underline;
  text-underline-offset: 0.2em;
}

.appearance-card[aria-pressed="true"] .appearance-card-label { font-weight: 650; }
.appearance-card-stock { display: flex; align-items: center; justify-content: center; }

.appearance-card:focus-visible { outline: var(--focus-outline); }
.appearance-card:disabled { cursor: default; opacity: 0.66; }

.appearance-media {
  position: relative;
  display: grid;
  place-items: center;
  overflow: hidden;
  width: min(100%, 8rem);
  margin-inline: auto;
  aspect-ratio: 1;
  color: var(--color-text-secondary);
}

.appearance-media img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.appearance-media img.is-scene { object-fit: cover; }
.appearance-card-label { overflow-wrap: anywhere; font: var(--type-body); }
.appearance-card-label svg { vertical-align: text-bottom; }
.appearance-unavailable { color: var(--color-text-secondary); font: var(--type-caption); }

.appearance-check {
  position: absolute;
  inset-block-start: var(--space-1);
  inset-inline-end: var(--space-1);
  box-sizing: content-box;
  padding: var(--space-1);
  color: var(--color-text-primary);
  filter: drop-shadow(0 1px 2px var(--color-scrim));
}

.appearance-more {
  display: flex;
  justify-content: center;
  margin-block: var(--space-3);
}

@container armor-appearance (inline-size <= 26rem) {
  .appearance-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
