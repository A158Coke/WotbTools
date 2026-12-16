<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { displayModuleName } from '../../version-compare/moduleNames.js'
import { shellLabel } from '../../scene/tankMeta.js'
import type { DiffTankDetail, DiffTankRow } from '../../composables/useVersionDiffPage.js'
import { diffPathLabel, diffStatValues, researchModuleChangeLabel } from './versionDiffFormat.js'
import type { DiffChange } from './versionDiffFormat.js'
import VersionDiffReading from './VersionDiffReading.vue'
import { comparableGunHealth, encyclopediaParameterRows } from './versionDiffParameterRows.js'

const props = defineProps<{
  row: DiffTankRow
  detail?: DiffTankDetail
  topConfig?: string
  format: Record<string, unknown> | null
  gunHealth?: Array<{ gun?: string; turret?: string; old?: unknown; new?: unknown }>
}>()
const { t, te, locale } = useI18n()
const barrelHp = /^research\.gun:.+\.stats\.maxHealth$/

function reading(change: DiffChange) {
  const path = change.displayPath || change.changePath || change.path || ''
  if (change.scope === 'research-module' || change.scope === 'config-change') {
    // 研发模块/配置组合增删：与 loadout 行同一方向语义——标签承载新增/移除，值是可读名。
    const added = path.endsWith('Added') || path.endsWith('added')
    const raw = (added ? change.new : change.old) ?? {}
    const isCombo = change.scope === 'config-change'
    const combo = (isCombo ? raw : {}) as { turret?: string; gun?: string; gunLocal?: number }
    const kind = /^module:(engines|chassis)\//.exec(String(raw))?.[1] || String(raw).split(':')[0]
    const name = isCombo
      ? [combo.turret, combo.gun].filter(Boolean).join(' · ')
        || (combo.gunLocal != null ? `#${combo.gunLocal}` : '')
      : researchModuleChangeLabel(displayModuleName(String(raw), kind, props.row.moduleNames, locale.value), t, te)
    return {
      path, unit: '', delta: '', good: null, icon: undefined,
      label: isCombo
        ? t(added ? 'versionDiff.tank.configAdded' : 'versionDiff.tank.configRemoved')
        : t(added ? 'versionDiff.tank.moduleAdded' : 'versionDiff.tank.moduleRemoved'),
      hint: '',
      old: undefined,
      new: name,
    }
  }
  function displayValue(value: unknown) {
    if (path.startsWith('engines.') && value && typeof value === 'object' && 'name' in value && typeof value.name === 'string') {
      return { ...value, name: displayModuleName(value.name, 'engines', props.row.moduleNames, locale.value) }
    }
    return value
  }
  const values = diffStatValues(path, displayValue(change.old), displayValue(change.new), t, props.format, te, locale.value)
  const gunHp = barrelHp.test(path)
  const hintKey = 'versionDiff.vehicleCard.hints.' + (gunHp ? 'gunHealth' : path.split('.')[0])
  const hint = te(hintKey) ? t(hintKey) : ''
  const label = values.label || diffPathLabel(path, t, te, type => shellLabel({ type }))
  return {
    ...values, path, label, hint,
  }
}

const changes = computed(() => encyclopediaParameterRows(props.row, props.detail, props.topConfig))

const groups = computed(() => {
  const groups = new Map<string, { name: string; rows: ReturnType<typeof reading>[] }>()
  for (const change of changes.value) {
    const config = change.config
    const key = config ? JSON.stringify([config.turretLocal ?? config.turret, config.gunLocal ?? config.gun])
      : change.path?.startsWith('loadout.') ? 'loadout' : ''
    const name = config ? [config.turret, config.gun].filter(Boolean).join(' · ')
      : key === 'loadout' ? t('versionDiff.vehicleCard.loadout') : ''
    if (!groups.has(key)) groups.set(key, { name, rows: [] })
    groups.get(key)!.rows.push(reading(change))
  }
  if (!props.detail && props.gunHealth?.length && !changes.value.some(change => barrelHp.test(change.path || ''))) {
    groups.set('gunHealth', { name: '', rows: props.gunHealth.filter(comparableGunHealth).map(change => reading({
      path: `research.gun:${change.turret || ''}/${change.gun || ''}.stats.maxHealth`, old: change.old, new: change.new,
    })) })
  }
  return groups
})

</script>

<template>
  <div v-for="[key, group] in groups" :key="key" class="vd-stat-group">
    <p v-if="group.name" class="vd-config-label">{{ group.name }}</p>
    <dl class="vd-comparison">
      <div v-for="(change, index) in group.rows" :key="`${change.path}:${index}`">
        <dt>
          <img v-if="change.icon" :src="change.icon" alt="" class="vd-item-icon" />
          {{ change.label }}
          <small v-if="change.hint" class="vd-field-hint">{{ change.hint }}</small>
        </dt>
        <dd><VersionDiffReading :before="change.old" :value="change.new" :unit="change.unit" :delta="change.delta" :good="change.good" /></dd>
      </div>
    </dl>
  </div>
</template>

