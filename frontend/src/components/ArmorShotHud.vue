<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from 'reka-ui'
import { Crosshair, MoveVertical, Shield } from 'lucide-vue-next'
import { fetchTankData } from '../scene/agentData.js'
import { loadDevices, shellIconUrl, itemIconUrl } from '../utils/researchCatalog.js'
import { shellLabel } from '../scene/tankMeta.js'
import { calibratedPenMul, shellTypeOf, rolledPenetration } from '../scene/viewer/armorPlateModel.js'
import { trayShellDamage, trayShellFor } from '../scene/tankMechanics'

const props = defineProps({
  distanceState: { type: Object, default: null },
  shooterId: { type: Number, default: null },
  scfg: { type: [Number, String], default: null },
  config: { type: [Number, String], default: null },
  upgrade: { type: String, default: null },
  abilities: { type: [String, Array], default: null },
  shell: { type: [Number, String], default: null },
  eqcal: { type: [Number, String], default: null },
  eqenh: { type: [Number, String], default: null },
  eqpitch: { type: [Number, String], default: null },
  equalize: { type: Boolean, default: false },
  calibratedDefault: { type: Boolean, default: false },
  enhancedDefault: { type: Boolean, default: false },
  pitchDefault: { type: Boolean, default: false },
  pitchAvailable: { type: Boolean, default: false },
})
const emit = defineEmits(['shell', 'calibrated', 'enhanced', 'pitch', 'ready'])

const { t } = useI18n()
const details = ref(null)
const devices = ref({ calibrated: null, enhanced: null, pitch: null })
let request = 0
onBeforeUnmount(() => { request++ })

async function load(shooterId) {
  const seq = ++request
  details.value = null
  devices.value = { calibrated: null, enhanced: null, pitch: null }
  if (!(shooterId > 0)) return
  try {
    const upgrade = props.upgrade === 'stock' ? 'stock'
      : props.upgrade === 'custom' ? 'custom' : 'top'
    const detailRequest = fetchTankData(shooterId, { upgrade, abilities: props.abilities })
    const [detail, catalog] = await Promise.all([detailRequest, loadDevices()])
    if (seq !== request) return
    details.value = detail
    const list = catalog?.devices || []
    devices.value = {
      calibrated: list.find(item => item.id === 103) || null,
      enhanced: list.find(item => item.id === 110) || null,
      pitch: list.find(item => item.id === 122) || null,
    }
  } catch {
    if (seq === request) details.value = null
  }
}
watch(() => [props.shooterId, props.upgrade, props.abilities], ([id]) => load(id), { immediate: true })

const configs = computed(() => details.value?.configs || [])
const cfgIndex = computed(() => {
  if (!configs.value.length) return null
  const raw = props.scfg ?? props.config
  const wanted = raw == null || raw === '' ? NaN : Number(raw)
  return Number.isInteger(wanted) && wanted >= 0 && wanted < configs.value.length
    ? wanted
    : configs.value.length - 1
})
const shells = computed(() => {
  const configured = configs.value[cfgIndex.value]?.shells
  if (Array.isArray(configured) && configured.length) return configured
  return details.value?.shells || []
})
const hasShells = computed(() => shells.value.length > 0)
const detailIndex = ref(null)
watch(hasShells, value => {
  if (!value) detailIndex.value = null
  emit('ready', value)
}, { immediate: true })
const shellIndex = computed(() => {
  const n = Number(props.shell)
  return Number.isInteger(n) && n >= 0 && n < shells.value.length ? n : 0
})
const calibrated = computed(() => (props.eqcal == null ? props.calibratedDefault : String(props.eqcal) === '1'))
const enhanced = computed(() => (props.eqenh == null ? props.enhancedDefault : String(props.eqenh) === '1'))
const pitchDevice = computed(() => (props.eqpitch == null ? props.pitchDefault : String(props.eqpitch) === '1'))
// 并驾齐驱：系数取自射手车 tank JSON；缺该车 CSV 行时保持 1（fail-closed）。
const equalizerPenMul = computed(() => {
  const value = Number(details.value?.equalizer?.penetration)
  return props.equalize && Number.isFinite(value) && value > 0 ? value : 1
})
const equalizerDamageMul = computed(() => {
  const value = Number(details.value?.equalizer?.damage)
  return props.equalize && Number.isFinite(value) && value > 0 ? value : 1
})
const distance = computed(() => props.distanceState?.distance ?? null)
const exactDistance = computed(() => {
  const exact = props.distanceState?.exactDistance
  return typeof exact === 'number' && Number.isFinite(exact) ? exact : distance.value
})
const shellOptions = computed(() => shells.value.map(shell => {
  const penetration = exactDistance.value != null && typeof shell.penetration === 'number' && Number.isFinite(shell.penetration) && shell.penetration >= 0
    ? Math.round(rolledPenetration(shell.penetration, shell.penetration_far, exactDistance.value, shellTypeOf(shell) === 'he') * (calibrated.value ? calibratedPenMul(shellTypeOf(shell)) : 1) * equalizerPenMul.value)
    : null
  const name = (typeof shell.name === 'string' && shell.name.trim()) || shellLabel(shell) || shell.type || ''
  const tray = trayShellFor(details.value?.mechanics, shell)
  const rawDamage = typeof shell.damage === 'number' && Number.isFinite(shell.damage) ? shell.damage : null
  const baseDamage = rawDamage == null ? null : rawDamage * equalizerDamageMul.value
  const damage = tray && (exactDistance.value == null || !Number.isFinite(exactDistance.value))
    ? null
    : trayShellDamage(baseDamage, tray?.sectors, exactDistance.value)
  return {
    shell,
    name,
    penetration,
    damage,
    label: `${name} · ${penetration ?? '—'}mm · ${t('armor.shell_distance_basis', { distance: distance.value ?? '—' })}${damage == null ? '' : ` · ${Math.round(damage)}`}`,
  }
}))
function selectShell(index) {
  if (index !== shellIndex.value) emit('shell', index)
}
function onDetailOpen(index, open) {
  if (open) detailIndex.value = index
  else if (detailIndex.value === index) detailIndex.value = null
}
watch(() => [props.shooterId, props.scfg, props.config, props.upgrade, props.abilities], () => { detailIndex.value = null })
watch(() => props.shell, value => {
  if (detailIndex.value == null) return
  const index = Number(value)
  if (!Number.isInteger(index) || index !== detailIndex.value) detailIndex.value = null
})
</script>

<template>
  <div v-if="shells.length" class="shot-hud" data-testid="armor-shot-hud">
    <div class="hud-controls">
      <div class="hud-row hud-shells" role="group" :aria-label="t('armor.shell')">
        <template v-for="(option, index) in shellOptions" :key="`hud-shell-${index}`">
          <PopoverRoot :open="detailIndex === index" @update:open="open => onDetailOpen(index, open)">
            <PopoverTrigger as-child>
              <button
                type="button"
                class="hud-shell"
                :class="{ 'is-on': index === shellIndex }"
                :aria-pressed="index === shellIndex"
                :aria-label="option.label"
                :title="option.label"
                :data-testid="`hud-shell-${index}`"
                @click="selectShell(index)"
              >
                <img :src="shellIconUrl(option.shell.type)" alt="" width="28" height="28" loading="eager">
              </button>
            </PopoverTrigger>
            <PopoverPortal>
              <PopoverContent
                class="hud-shell-detail"
                side="left"
                align="center"
                :side-offset="8"
                :collision-padding="8"
                :aria-label="t('armor.shell')"
                data-testid="armor-shell-detail"
              >
                <span class="hud-shell-detail-name">{{ option.name }}</span>
                <span class="hud-shell-detail-reading">{{ option.penetration ?? '—' }}<span class="hud-shell-detail-unit"> mm</span></span>
                <span class="hud-shell-detail-damage">{{ t('armor.estimated_damage') }}
                  <b>{{ option.damage == null ? '—' : Math.round(option.damage) }}</b><span class="hud-shell-detail-unit"> HP</span>
                </span>
                <span class="hud-shell-detail-basis">{{ t('armor.shell_distance_basis', { distance: distance ?? '—' }) }}</span>
              </PopoverContent>
            </PopoverPortal>
          </PopoverRoot>
        </template>
      </div>
      <div class="hud-row hud-equipment" role="group" :aria-label="t('armor.equip')">
        <button
          type="button"
          class="hud-eq"
          :class="{ 'is-on': calibrated }"
          :aria-pressed="calibrated"
          :aria-label="t('armor.calibrated')"
          :title="t('armor.calibrated')"
          data-testid="hud-calibrated"
          @click="emit('calibrated', !calibrated)"
        >
          <img v-if="devices.calibrated?.icon" :src="itemIconUrl('devices', devices.calibrated.icon)" alt="" width="28" height="28" loading="lazy">
          <Crosshair v-else :size="22" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="hud-eq"
          :class="{ 'is-on': enhanced }"
          :aria-pressed="enhanced"
          :aria-label="t('armor.enhanced')"
          :title="t('armor.enhanced')"
          data-testid="hud-enhanced"
          @click="emit('enhanced', !enhanced)"
        >
          <img v-if="devices.enhanced?.icon" :src="itemIconUrl('devices', devices.enhanced.icon)" alt="" width="28" height="28" loading="lazy">
          <Shield v-else :size="22" aria-hidden="true" />
        </button>
        <button
          v-if="pitchAvailable"
          type="button"
          class="hud-eq"
          :class="{ 'is-on': pitchDevice }"
          :aria-pressed="pitchDevice"
          :aria-label="t('armor.pitch_device')"
          :title="t('armor.pitch_device')"
          data-testid="hud-pitch-device"
          @click="emit('pitch', !pitchDevice)"
        >
          <img v-if="devices.pitch?.icon" :src="itemIconUrl('devices', devices.pitch.icon)" alt="" width="28" height="28" loading="lazy">
          <MoveVertical v-else :size="22" aria-hidden="true" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.shot-hud,
.hud-controls { display: grid; gap: var(--space-2); }
.hud-row { display: grid; gap: var(--space-1); justify-items: center; }
.hud-shells { border-radius: var(--radius-lg); background: var(--color-surface-2); }
.hud-shell,
.hud-eq { display: grid; place-items: center; flex-shrink: 0; inline-size: var(--hit-min-comfortable); block-size: var(--hit-min-comfortable); padding: 0; border: 1px solid transparent; border-radius: var(--radius-md); background: var(--color-surface-2); color: var(--color-text-secondary); cursor: pointer; }
.hud-shell { background: transparent; }
.hud-shell img,
.hud-eq img { inline-size: var(--armor-shot-icon-size); block-size: var(--armor-shot-icon-size); object-fit: contain; }
.hud-shell.is-on,
.hud-eq.is-on { border-color: var(--color-accent); background: color-mix(in oklab, var(--color-accent) 16%, var(--color-surface-1)); color: var(--color-accent-text); }
.hud-shell:focus-visible,
.hud-eq:focus-visible { outline: var(--focus-outline); outline-offset: var(--focus-outline-offset); }

:deep(.hud-shell-detail) {
  z-index: var(--z-tooltip);
  display: grid;
  gap: 0;
  inline-size: max-content;
  max-inline-size: min(16rem, var(--reka-popover-content-available-width));
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-md);
  background: var(--color-surface-3);
  box-shadow: var(--elevation-2);
  color: var(--color-text-primary);
  font: var(--type-caption);
  font-variant-numeric: tabular-nums;
}
:deep(.hud-shell-detail-name) { font-weight: 600; }
:deep(.hud-shell-detail-reading) { color: var(--color-accent-text); font-size: var(--font-size-body); font-weight: 700; }
:deep(.hud-shell-detail-damage) { color: var(--color-text-secondary); }
:deep(.hud-shell-detail-damage b) { color: var(--color-text-primary); font-weight: 700; }
:deep(.hud-shell-detail-unit) { color: var(--color-text-secondary); font-weight: 400; }
:deep(.hud-shell-detail-basis) { color: var(--color-text-secondary); }

@media (pointer: coarse) and (orientation: landscape) and (height <= 500px) {
    .hud-shell img,
    .hud-eq img {
        inline-size: 24px;
        block-size: 24px;
    }

}
</style>
