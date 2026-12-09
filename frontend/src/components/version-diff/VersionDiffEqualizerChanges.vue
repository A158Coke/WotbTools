<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { DiffEqualizerRow } from '../../composables/useVersionDiffPage.js'
import VersionDiffReading from './VersionDiffReading.vue'
import { fmtDiffValue } from './versionDiffFormat.js'

defineProps<{
  rows: DiffEqualizerRow[]
}>()

const { t } = useI18n()
const FACTOR_ORDER = ['health', 'penetration', 'module_health', 'damage', 'armor'] as const

function factors(row: DiffEqualizerRow) {
  return FACTOR_ORDER.filter(field => row.factors[field])
}
</script>

<template>
  <div class="vd-equalizer-list" data-testid="version-diff-equalizer">
    <article v-for="row in rows" :key="row.id" class="vd-equalizer-row ui-card" :data-tank-id="row.id">
      <div class="vd-equalizer-identity">
        <strong>{{ row.name || row.id }}</strong>
        <span class="vd-muted">
          <template v-if="row.tier">{{ t('agentTanks.tier') }} {{ row.tier }}</template>
          <template v-if="row.nation"> · {{ t('nations.' + row.nation, row.nation) }}</template>
        </span>
      </div>
      <dl class="vd-equalizer-factors">
        <div v-for="field in factors(row)" :key="field">
          <dt>{{ t('versionDiff.equalizer.' + field) }}</dt>
          <dd>
            <VersionDiffReading
              :before="row.factors[field].old == null ? undefined : fmtDiffValue(row.factors[field].old)"
              :value="fmtDiffValue(row.factors[field].new)" />
          </dd>
        </div>
      </dl>
    </article>
  </div>
</template>