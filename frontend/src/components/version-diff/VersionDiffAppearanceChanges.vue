<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { datasetAssetUrl } from '../../composables/useVersionDiff.js'
import { appearanceFieldLabel, appearanceKind } from './versionDiffAppearance.js'
import type { AppearanceChangeRow } from './versionDiffAppearance.js'

const props = defineProps<{ items: AppearanceChangeRow[]; from: string; to: string }>()
const { t, te, locale } = useI18n()
const families = ['camouflage', 'attachments', 'garages', 'voiceover'] as const

function familyOf(row: AppearanceChangeRow) {
  if (row.kind === 'attachments' || row.kind === 'garages') return row.kind
  return appearanceKind(row.item) === 'voiceover' ? 'voiceover' : 'camouflage'
}

function itemName(row: AppearanceChangeRow) {
  const lang = locale.value.split('-')[0]
  return String(row.item[`name_${lang}`] || row.item.name_en || row.item.stem || row.id)
}

function iconUrl(row: AppearanceChangeRow) {
  if (!row.item.icon) return ''
  const dataset = row.status === 'removed' ? props.from : props.to
  return datasetAssetUrl(dataset, '/' + row.item.icon.replace(/^\/+/, ''))
}

function changeLabel(row: AppearanceChangeRow) {
  if (row.field === 'previews' || row.field === 'previewStates') return t('versionDiff.appearanceList.preview')
  if (row.field === 'registration') return t('versionDiff.appearanceList.settings')
  return appearanceFieldLabel(row.field, t, te)
}

function vehicleScope(rows: AppearanceChangeRow[]) {
  const [first] = rows
  const availability = rows.find(row => row.field === 'vehicles')
  if (availability?.vehicles) {
    const { added, removed } = availability.vehicles
    return [added.length && t('versionDiff.appearanceList.gained', { count: added.length }),
      removed.length && t('versionDiff.appearanceList.lost', { count: removed.length })].filter(Boolean).join(' / ')
  }

  const affected = new Set(rows.flatMap(row => row.affectedVehicles || []))
  if (!affected.size && first.status !== 'changed') {
    for (const vehicle of first.item.vehicles || []) affected.add(String(vehicle.id))
  }
  if (affected.size === 1) {
    const vehicle = first.item.vehicles?.find(item => affected.has(String(item.id)))
    if (vehicle?.name) return vehicle.name
  }
  return affected.size ? t('versionDiff.appearanceList.vehicleCount', { count: affected.size }) : ''
}

const sections = computed(() => {
  const grouped = new Map<string, AppearanceChangeRow[]>()
  for (const row of props.items) {
    const key = `${row.kind}:${row.id}`
    const rows = grouped.get(key) ?? []
    rows.push(row)
    grouped.set(key, rows)
  }
  const entries = [...grouped.entries()].map(([key, rows]) => {
    const [item] = rows
    return {
      key, family: familyOf(item), name: itemName(item), icon: iconUrl(item), status: item.status,
      changes: [...new Set(rows.filter(row => row.field).map(changeLabel))],
      scope: vehicleScope(rows),
    }
  })
  return families.filter(family => entries.some(entry => entry.family === family)).map(family => ({
    family,
    lists: [
      { changed: false, items: entries.filter(entry => entry.family === family && entry.status !== 'changed') },
      { changed: true, items: entries.filter(entry => entry.family === family && entry.status === 'changed') },
    ].filter(list => list.items.length),
  }))
})
</script>

<template>
  <section v-for="section in sections" :key="section.family" :data-appearance-family="section.family" class="vd-appearance-family">
    <h3 class="vd-block-title">{{ t('versionDiff.appearanceList.' + section.family) }}</h3>
    <component :is="list.changed ? 'details' : 'div'" v-for="list in section.lists" :key="String(list.changed)" class="vd-cosmetic-group">
      <summary v-if="list.changed">{{ t('versionDiff.appearanceList.changedCount', { count: list.items.length }) }}</summary>
      <ul class="vd-cosmetic-items">
        <li v-for="item in list.items" :key="item.key" class="vd-cosmetic-entry">
          <img v-if="item.icon" :src="item.icon" alt="" :loading="section.family === 'garages' ? 'eager' : 'lazy'"
            :class="section.family === 'garages' ? 'vd-garage-thumbnail' : 'vd-item-icon'"
            :width="section.family === 'garages' ? 480 : undefined" :height="section.family === 'garages' ? 270 : undefined">
          <div>
            <div class="vd-cosmetic-heading">
              <strong>{{ item.name }}</strong>
              <span v-if="!list.changed" class="vd-cosmetic-status" :class="'is-' + item.status">
                {{ t('versionDiff.' + item.status) }}
              </span>
            </div>
            <p v-if="item.changes.length || item.scope" class="vd-muted">
              {{ [...item.changes, item.scope].filter(Boolean).join(' · ') }}
            </p>
          </div>
        </li>
      </ul>
    </component>
  </section>
</template>

<style scoped>
.vd-appearance-family { min-inline-size: 0; }
.vd-cosmetic-group summary { padding-block: var(--space-2); cursor: pointer; }
.vd-cosmetic-items { padding: 0; margin: 0; list-style: none; }
.vd-cosmetic-entry {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-3);
  padding-block: var(--space-2);
  border-block-end: 1px solid var(--color-border-subtle);
  overflow-wrap: anywhere;
}
.vd-cosmetic-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--space-2); }
.vd-garage-thumbnail {
  inline-size: min(100%, 15rem);
  block-size: auto;
  aspect-ratio: 16 / 9;
  object-fit: cover;
  border-radius: var(--radius-md);
}
.vd-cosmetic-status { color: var(--color-text-secondary); }
.vd-cosmetic-status.is-added { color: var(--color-success); }
.vd-cosmetic-status.is-removed { color: var(--color-danger); }
.vd-cosmetic-entry .vd-muted { margin: 0; }
</style>

