<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { assetProvider } from '../scene/assetProvider.js'
import type { VehicleDamageState } from '../utils/shotComponentDamage.js'

const props = defineProps<{ states: readonly VehicleDamageState[], compact?: boolean }>()
const { t } = useI18n()

// Sprites exported from the client's DamagedModules module and crew atlases.
const icons = new Map([
  ['ENGINE', 'engine'],
  ['AMMO_RACK', 'ammo-rack'],
  ['FUEL_TANK', 'fuel'],
  ['LEFT_TRACK', 'tracks'],
  ['RIGHT_TRACK', 'tracks'],
  ['GUN', 'gun'],
  ['TURRET_ROTATOR', 'tower'],
  ['OBSERVATION_DEVICE', 'triplex'],
  ['COMMANDER', 'commander'],
  ['DRIVER', 'driver'],
  ['GUNNER', 'gunner'],
  ['LOADER', 'loader'],
  ['RADIOMAN', 'radioman'],
])
const disabledStates = new Set(['CRITICAL_DISABLED', 'MODULE_CRITICAL', 'CREW_CRITICAL'])
const failedIcons = ref(new Set<string>())
const items = computed(() => props.states.map(state => {
  const icon = icons.get(state.component)
  const disabled = disabledStates.has(state.state)
  const variant = disabled ? 'destroyed' : 'damaged'
  const url = icon ? assetProvider.imageUrl(`/ui/battle-damage/${icon}-${variant}.webp`) : null
  return { state, disabled, iconUrl: url && !failedIcons.value.has(url) ? url : null }
}))
const componentName = (component: string) => t(`recon.map.playback.module_component.${component}`)
const description = ({ component, state, source }: VehicleDamageState) => [
  componentName(component),
  t(`recon.map.playback.module_value.${state}`),
  ...(source === 'hit' ? [t('recon.map.playback.module_hit_feedback')] : []),
].join(' · ')
</script>

<template>
  <ul v-if="states.length" class="vehicle-damage-badges" :class="{ 'is-compact': compact }"
    role="list" :aria-label="t('agentShots.component_damage')" data-test="vehicle-damage-badges">
    <li v-for="{ state: item, disabled, iconUrl } in items" :key="item.component" class="vehicle-damage-badge"
      :class="{ 'is-severe': disabled }" :data-component="item.component"
      :data-state="item.state" :data-source="item.source" :title="compact ? description(item) : undefined"
      :aria-label="compact ? description(item) : undefined">
      <img v-if="iconUrl" :src="iconUrl" width="16" height="16" alt="" class="damage-icon"
        @error="failedIcons.add(iconUrl)" />
      <span v-else-if="compact" aria-hidden="true">{{ componentName(item.component) }}</span>
      <span v-if="!compact">{{ description(item) }}</span>
    </li>
  </ul>
</template>

<style scoped>
.vehicle-damage-badges { display: flex; flex-wrap: wrap; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }
.vehicle-damage-badge {
  display: inline-flex; align-items: center; gap: var(--space-1);
  color: var(--color-warning);
  font: var(--type-caption);
}
.vehicle-damage-badge.is-severe { color: var(--color-danger); }
.is-compact {
  justify-content: center;
  gap: calc(var(--space-1) / 2);
  max-width: var(--pb-label-hp-bar-width);
}
.is-compact .vehicle-damage-badge { max-width: 100%; overflow-wrap: anywhere; }
.damage-icon { display: block; flex: none; object-fit: contain; }
.is-compact .damage-icon {
  width: calc(var(--space-3) + var(--space-1) / 2);
  height: calc(var(--space-3) + var(--space-1) / 2);
}
@media (hover: hover) {
  .is-compact .vehicle-damage-badge { pointer-events: auto; }
}
</style>
