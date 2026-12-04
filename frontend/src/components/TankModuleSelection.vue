<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { moduleIconUrl } from '../utils/researchCatalog.js'
import { configIndexFor, pickGun, pickTurret } from '../replay-local/compute/tankSetup'
import { fmtNum } from '../scene/tankMeta.js'
import { romanLevel } from '../utils/tierFormat.js'
import type { SetupSelection } from '../replay-local/compute/tankSetupTypes'

interface TankModule { stem?: string; localId?: number; level?: number; guns?: TankModule[]; stats?: Record<string, number | undefined> }
interface ModuleOption { value: number | null; level?: number; name: string; key?: string | number; disabled?: boolean; testId?: string; title?: string; reason?: string }
interface ModuleRow { key: string; icon: string | null; selected: number; options: ModuleOption[]; select: (value: number | null) => void }

const props = defineProps<{
  detail: { configs?: unknown[] }; modules: { turrets?: TankModule[]; engines?: TankModule[]; chassis?: TankModule[] }
  selection: SetupSelection; itemName: (item: TankModule) => string
}>()
const emit = defineEmits(['update'])
const { t } = useI18n()
const currentTurret = computed(() => props.modules?.turrets?.[props.selection.turret] || null)
const moduleRows = computed<ModuleRow[]>(() => {
  const turrets = props.modules?.turrets || []
  const guns = currentTurret.value?.guns || []
  return [
    {
      key: 'turret',
      icon: moduleIconUrl('turret'),
      selected: props.selection.turret,
      options: turrets.map((turret, index) => ({ key: turret.stem || turret.localId, value: index, level: turret.level, name: props.itemName(turret) })),
      select: value => { if (value != null) emit('update', pickTurret(props.selection, props.modules, props.detail, value)) },
    },
    {
      key: 'gun',
      icon: moduleIconUrl('gun'),
      selected: props.selection.gun,
      options: (() => {
        const seen = new Set()
        const all = []
        for (const turret of props.modules?.turrets || []) {
          for (const gun of turret.guns || []) {
            const id = gun.stem || gun.localId
            if (seen.has(id)) continue
            seen.add(id)
            all.push(gun)
          }
        }
        const currentTurretId = currentTurret.value?.localId
        return all.map(gun => {
          const index = guns.findIndex(item => item.stem === gun.stem)
          const currentGun = index >= 0 ? guns[index] : null
          const hasConfig = currentGun != null && currentTurretId != null
            && configIndexFor(props.detail?.configs || [], currentTurretId, currentGun.localId ?? null) >= 0
          const disabled = !hasConfig
          const reason = t('agentTanks.configurator.gun_unavailable')
          return {
            key: gun.stem || gun.localId,
            value: index >= 0 ? index : null,
            level: gun.level,
            name: props.itemName(gun),
            disabled,
            testId: index >= 0 ? undefined : `tank-gun-unavailable-${gun.stem || gun.localId}`,
            title: disabled
              ? `${props.itemName(gun)} — ${reason}`
              : t('agentTanks.configurator.gun_option', { name: props.itemName(gun), reload: fmtNum(gun?.stats?.reloadTime, 1) }),
            reason: disabled ? reason : undefined,
          }
        })
      })(),
      select: value => {
        if (value != null) emit('update', pickGun(props.selection, props.modules, props.detail, value))
      },
    },
    {
      key: 'engine',
      icon: moduleIconUrl('engine'),
      selected: props.selection.engine,
      options: (props.modules?.engines || []).map((engine, index) => ({
        key: engine.stem || engine.localId,
        value: index,
        level: engine.level,
        name: props.itemName(engine),
        title: t('agentTanks.configurator.engine_option', { name: props.itemName(engine), power: fmtNum(engine?.stats?.power, 0) }),
      })),
      select: value => { if (value != null) emit('update', { engine: value }) },
    },
    {
      key: 'track',
      icon: moduleIconUrl('chassis'),
      selected: props.selection.track,
      options: (props.modules?.chassis || []).map((track, index) => ({
        key: track.stem || track.localId,
        value: index,
        level: track.level,
        name: props.itemName(track),
        title: t('agentTanks.configurator.track_option', {
          name: props.itemName(track),
          rotation: fmtNum(track?.stats?.rotationSpeed, 1),
          load: Number(track?.stats?.maxLoad) > 0 ? fmtNum(Number(track.stats?.maxLoad) / 1000, 1) : '—',
        }),
      })),
      select: value => { if (value != null) emit('update', { track: value }) },
    },
  ]
})

const moduleGroups = computed(() => moduleRows.value.filter(row => row.options.length > 0))
// One shared heading row followed by the longest family of options.
const matrixRows = computed(() => 1 + Math.max(0, ...moduleGroups.value.map(row => row.options.length)))

</script>

<template>
    <div class="tp-module-container">
      <div class="tp-module-groups" :style="{ '--module-rows': matrixRows }">
        <section
          v-for="row in moduleGroups"
          :key="row.key"
          class="tp-module-group"
          :data-testid="`tank-module-group-${row.key}`"
        >
          <h3 class="tp-module-group-head">{{ t(`agentTanks.configurator.${row.key}`) }}</h3>
          <button
            v-for="option in row.options"
            :key="option.key ?? option.value ?? undefined"
            type="button"
            class="tp-module-tile"
            :class="{ 'is-on': row.selected === option.value, 'is-disabled': option.disabled }"
            :disabled="option.disabled"
            :aria-disabled="option.disabled ? 'true' : undefined"
            :aria-pressed="!option.disabled && row.selected === option.value"
            :aria-label="option.reason ? option.title : option.name"
            :title="option.title || option.name"
            :data-testid="option.testId || `tank-${row.key}-${option.value}`"
            @click="option.disabled ? null : row.select(option.value)"
          >
            <span class="tp-module-pic">
              <img v-if="row.icon" :src="row.icon" alt="" width="28" height="28" loading="lazy">
              <span v-else class="tp-module-pic-fallback">{{ option.name.slice(0, 1) }}</span>
            </span>
            <span v-if="option.level != null" class="tp-module-level">{{ romanLevel(option.level) }}</span>
            <span class="tp-module-name">
              {{ option.name }}
              <span v-if="option.reason" class="tp-module-reason">{{ option.reason }}</span>
            </span>
          </button>
        </section>
      </div>
    </div>
</template>

<style scoped>
.tp-module-container { container: modules / inline-size; min-inline-size: 0; }
.tp-module-groups { display: grid; gap: var(--space-2); }
.tp-module-group { display: grid; align-content: start; gap: var(--space-1); min-inline-size: 0; }
.tp-module-group-head { margin: 0; color: var(--color-text-secondary); font: var(--type-caption); font-weight: 600; overflow-wrap: anywhere; }

/* Four 96px columns and three 8px gaps. Share rows without replacing focused buttons. */
@container modules (width >= 408px) {
  .tp-module-groups { grid-template-columns: repeat(4, minmax(0, 1fr)); row-gap: var(--space-1); }
  .tp-module-group { grid-row: span var(--module-rows); grid-template-rows: subgrid; }
  .tp-module-group-head { text-align: center; }
}

.tp-module-tile {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-areas: "pic level" "name name";
  align-content: start;
  justify-items: center;
  gap: 2px;
  inline-size: 100%;
  min-inline-size: 0;
  padding: var(--space-1);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-md);
  background: var(--color-surface-2);
  color: var(--color-text-secondary);
  font: var(--type-caption);
  cursor: pointer;
}
.tp-module-tile:hover { border-color: var(--color-border-strong); color: var(--color-text-primary); }
.tp-module-tile.is-disabled { cursor: not-allowed; filter: grayscale(1); }
.tp-module-reason { display: block; font-weight: 600; }
.tp-module-tile.is-disabled:hover { border-color: var(--color-border-subtle); }
.tp-module-tile.is-on { border-color: var(--color-accent); background: color-mix(in oklab, var(--color-accent) 16%, var(--color-surface-1)); color: var(--color-accent-text); }
.tp-module-tile:focus-visible { outline: var(--focus-outline); outline-offset: var(--focus-outline-offset); }

.tp-module-pic { grid-area: pic; display: grid; place-items: center; inline-size: 40px; block-size: 40px; }
.tp-module-pic img { inline-size: 100%; block-size: 100%; object-fit: contain; }
.tp-module-pic-fallback { font: var(--type-h3); }
.tp-module-level {
  grid-area: level;
  align-self: center;
  min-inline-size: 16px;
  padding: 0 3px;
  border-radius: var(--radius-full);
  corner-shape: round;
  background: var(--color-surface-1);
  color: var(--color-text-secondary);
  font: var(--type-caption);
  font-weight: 700;
  text-align: center;
}
.tp-module-tile.is-on .tp-module-level { color: var(--color-accent-text); }
.tp-module-name { grid-area: name; inline-size: 100%; min-inline-size: 0; overflow-wrap: anywhere; white-space: normal; text-align: center; }

@container modules (width < 408px) {
  .tp-module-tile {
    grid-template-columns: 28px minmax(0, 1fr) auto;
    grid-template-areas: "pic name level";
    justify-items: stretch;
    align-items: center;
    column-gap: var(--space-2);
    min-block-size: var(--hit-min-comfortable);
    padding: var(--space-1) var(--space-2);
    text-align: start;
  }
  .tp-module-pic { inline-size: 28px; block-size: 28px; }
  .tp-module-name { inline-size: auto; text-align: start; }
  .tp-module-level { justify-self: end; }
}
</style>
