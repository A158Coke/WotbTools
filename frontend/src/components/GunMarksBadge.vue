<script setup>
import { computed, onScopeDispose, ref, watch } from 'vue'
import { gunMarksCount } from '../utils/gunMarks.js'
import { cachedGunMarksAtlas, loadGunMarksAtlas } from '../utils/gunMarksAtlas.js'

const props = defineProps({ marks: { default: null }, showCount: Boolean })
const count = computed(() => gunMarksCount(props.marks))
const CELL_LEFT = [173, 898, 1589]
const CELL_TOP = [175.5, 134, 94]
const ATLAS_WIDTH = 2172
const ATLAS_HEIGHT = 724
const hasMarks = computed(() => count.value != null && count.value > 0)
const atlas = ref(cachedGunMarksAtlas())
let disposed = false
onScopeDispose(() => { disposed = true })

watch(hasMarks, active => {
  if (!active || atlas.value) return
  void loadGunMarksAtlas().then(url => {
    if (!disposed) atlas.value = url
  }).catch(() => {})
}, { immediate: true })

const viewBox = computed(() => {
  const index = Math.max(1, count.value ?? 1) - 1
  return `${CELL_LEFT[index] - 4} ${CELL_TOP[index]} 384 501`
})
</script>

<template>
  <span v-if="hasMarks || showCount" class="gun-marks-badge" :data-gun-marks="count" :title="count == null ? undefined : $t('player_labels.gun_marks_tip')">
    <svg v-if="hasMarks" :viewBox="viewBox" role="img" :aria-label="$t('player_labels.gun_marks_count', { count })" focusable="false">
      <image v-if="atlas" :href="atlas" :width="ATLAS_WIDTH" :height="ATLAS_HEIGHT" />
    </svg>
    <span v-if="showCount">{{ count == null ? '—' : $t('player_labels.gun_marks_count', { count }) }}</span>
  </span>
</template>

<style scoped>
.gun-marks-badge { display: inline-flex; align-items: center; gap: var(--space-1); flex: none; vertical-align: middle; white-space: nowrap; }
.gun-marks-badge svg { inline-size: var(--gun-marks-width, var(--space-4)); block-size: var(--gun-marks-height, var(--space-5)); flex: none; }
</style>
