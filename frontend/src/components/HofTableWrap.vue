<script setup lang="ts">
import { ref, useId } from 'vue'
import { useHorizontalOverflow } from '../composables/useHorizontalOverflow.js'

defineProps<{ loading?: boolean }>()

const tableWrap = ref<HTMLElement | null>(null)
const tableEl = ref<HTMLTableElement | null>(null)
const scrollHintId = useId()
const { hasHorizontalOverflow } = useHorizontalOverflow(tableWrap, tableEl)
</script>

<template>
  <p v-if="hasHorizontalOverflow" :id="scrollHintId" class="hof-scroll-hint" data-testid="hof-scroll-hint">{{ $t('tournament.scrollHint') }}</p>
  <div
    ref="tableWrap"
    class="tablewrap"
    tabindex="0"
    :aria-describedby="hasHorizontalOverflow ? scrollHintId : undefined"
    data-hof-board
    data-tour="hof-records"
    :class="{ 'is-stale': loading }"
    :aria-busy="loading"
  >
    <table ref="tableEl">
      <slot />
    </table>
  </div>
</template>
