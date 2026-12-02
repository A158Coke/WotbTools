<script setup lang="ts">
import { Box, CircleGauge, Cog, Crosshair, Droplet, Eye, Link2Off, Medal, Package, RotateCw, ScanLine, UserRound } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import { trackSide, type VehicleDamageState } from '../utils/shotComponentDamage.js'

defineProps<{ states: readonly VehicleDamageState[], compact?: boolean }>()
const { t } = useI18n()

const icons = {
  ENGINE: Cog,
  AMMO_RACK: Box,
  FUEL_TANK: Droplet,
  LEFT_TRACK: Link2Off,
  RIGHT_TRACK: Link2Off,
  GUN: Crosshair,
  TURRET_ROTATOR: RotateCw,
  OBSERVATION_DEVICE: Eye,
  COMMANDER: Medal,
  DRIVER: CircleGauge,
  GUNNER: ScanLine,
  LOADER: Package,
}
const iconFor = (component: string) => icons[component as keyof typeof icons] ?? UserRound
const severe = (state: string) => ['CRITICAL_DISABLED', 'MODULE_CRITICAL', 'CREW_CRITICAL', 'CREW_SHELL_SHOCKED'].includes(state)
const trackText = ({ component, state }: VehicleDamageState) => {
  const side = trackSide(component)
  if (side === null || state !== 'CRITICAL_DISABLED') return side
  return t(side === 'L' ? 'recon.map.playback.track_broken_left' : 'recon.map.playback.track_broken_right')
}
const description = ({ component, state, source }: VehicleDamageState) => [
  t(`recon.map.playback.module_component.${component}`),
  t(`recon.map.playback.module_value.${state}`),
  ...(source === 'hit' ? [t('recon.map.playback.module_hit_feedback')] : []),
].join(' · ')
</script>

<template>
  <ul v-if="states.length" class="vehicle-damage-badges" :class="{ 'is-compact': compact }"
    role="list" :aria-label="t('agentShots.component_damage')" data-test="vehicle-damage-badges">
    <li v-for="item in states" :key="item.component" class="vehicle-damage-badge"
      :class="{ 'is-severe': severe(item.state) }" :data-component="item.component"
      :data-state="item.state" :data-source="item.source" :title="compact ? description(item) : undefined"
      :aria-label="compact ? description(item) : undefined">
      <component :is="iconFor(item.component)" :size="14" aria-hidden="true" />
      <span v-if="compact && trackSide(item.component)" class="damage-side" aria-hidden="true">{{ trackText(item) }}</span>
      <span v-if="!compact">{{ description(item) }}</span>
    </li>
  </ul>
</template>

<style scoped>
.vehicle-damage-badges { display: flex; flex-wrap: wrap; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }
.vehicle-damage-badge {
  display: inline-flex; align-items: center; gap: var(--space-1); padding: 0 var(--space-1);
  border: 1px dashed currentColor; border-radius: var(--radius-sm);
  color: var(--color-warning); background: var(--color-canvas);
  font: var(--type-caption);
}
.vehicle-damage-badge.is-severe { color: var(--color-danger); border-style: solid; }
.is-compact { justify-content: center; max-width: var(--pb-label-hp-bar-width); }
.is-compact .vehicle-damage-badge { padding: 0 calc(var(--space-1) / 2); white-space: nowrap; }
.damage-side { color: var(--color-playback-label-text); }
@media (hover: hover) {
  .is-compact .vehicle-damage-badge { pointer-events: auto; }
}
</style>
