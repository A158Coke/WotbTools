<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { itemIconUrl } from '../../utils/researchCatalog.js'
import type { DiffCatalogItemChange } from '../../composables/useVersionDiffPage.js'
import { dataFieldLabel, structuredValue } from './versionDiffDataFields.js'
import { diffItemName, fmtDiffValue } from './versionDiffStatValues.js'
import VersionDiffReading from './VersionDiffReading.vue'

const props = defineProps<{ kind: string; changes: DiffCatalogItemChange[] }>()
const { t, te, locale } = useI18n()
const entries = computed(() => props.changes.map(change => ({
  ...change, image: itemIconUrl(props.kind, change.item.icon),
  name: diffItemName(change.item, locale?.value ?? 'en'),
})))
const vehicleSides = ['added', 'removed'] as const

function fieldLabel(field: string) {
  if (field === 'filter.include') return t('versionDiff.items.includeVehicles')
  if (field === 'filter.exclude') return t('versionDiff.items.excludeVehicles')
  const appearance = `versionDiff.items.appearanceFields.${field}`
  if (['attachments', 'camouflageAppearance', 'garages'].includes(props.kind) && te(appearance)) return t(appearance)
  return dataFieldLabel(field, t, te)
}

function valueText(field: string, value: unknown) {
  const text = structuredValue(field, value, t)
  if (text !== undefined) return text
  return value != null && typeof value === 'object' ? JSON.stringify(value) : fmtDiffValue(value)
}
</script>

<template>
  <ul class="vd-item-changes">
    <li v-for="change in entries" :key="`${change.id}:${change.field}`">
      <div class="vd-item-heading">
        <img v-if="change.image" :src="change.image" alt="" class="vd-item-icon" />
        <strong>{{ change.name }}</strong>
        <span v-if="change.status !== 'changed'" class="vd-muted">{{ t(`versionDiff.${change.status}`) }}</span>
      </div>
      <div v-if="change.field" class="vd-item-field">
        <span class="vd-muted">{{ fieldLabel(change.field) }}</span>
        <template v-if="change.vehicles">
          <template v-for="side in vehicleSides" :key="side">
            <span v-if="change.vehicles[side].length">
              {{ t(`versionDiff.${side}`) }} {{ change.vehicles[side].map(vehicle => vehicle.name).join(', ') }}
            </span>
          </template>
        </template>
        <VersionDiffReading v-else-if="change.old !== undefined || change.new !== undefined" :before="valueText(change.field, change.old)" :value="valueText(change.field, change.new)" />
      </div>
    </li>
  </ul>
</template>

<style scoped>
.vd-item-changes { list-style: none; margin: var(--space-2) 0; padding: 0; }
.vd-item-changes > li { padding-block: var(--space-2); border-block-end: 1px solid var(--color-border-subtle); }
.vd-item-heading, .vd-item-field { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.vd-item-field { overflow-wrap: anywhere; }
</style>
