<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { assetProvider } from '../scene/assetProvider.js'
import type { VehicleDamageState } from '../utils/shotComponentDamage.js'

const props = defineProps<{ states: readonly VehicleDamageState[], compact?: boolean }>()
const { t } = useI18n()

// Sprite names from the client's Battle/DamageInfo/DamageInfoMarker.styles.yaml.
const icons = new Map([
  ['ENGINE', 'engine'],
  ['AMMO_RACK', 'ammo-rack'],
  ['FUEL_TANK', 'fuel'],
  ['LEFT_TRACK', 'tracks'],
  ['RIGHT_TRACK', 'tracks'],
  ['GUN', 'gun'],
  ['TURRET_ROTATOR', 'tower'],
  ['OBSERVATION_DEVICE', 'triplex'],
  ['COMMANDER', 'crew'],
  ['DRIVER', 'crew'],
  ['GUNNER', 'crew'],
  ['LOADER', 'crew'],
  ['RADIOMAN', 'crew'],
])
const damageIconBackground = computed(() => {
  const url = assetProvider.imageUrl('/ui/battle-damage/bg_damage-info_icon-bg@2x.webp')
  return url ? `url("${url}")` : undefined
})
const failedIcons = ref(new Set<string>())
const items = computed(() => props.states.map(state => {
  const icon = icons.get(state.component)
  const url = icon ? assetProvider.imageUrl(`/ui/battle-damage/icon_shooting-fb_${icon}_m@2x.webp`) : null
  return { state, iconUrl: url && !failedIcons.value.has(url) ? url : null }
}))
const componentName = (component: string) => t(`recon.map.playback.module_component.${component}`)
const severe = (state: string) => ['CRITICAL_DISABLED', 'MODULE_CRITICAL', 'CREW_CRITICAL', 'CREW_SHELL_SHOCKED'].includes(state)
const description = ({ component, state, source }: VehicleDamageState) => [
  componentName(component),
  t(`recon.map.playback.module_value.${state}`),
  ...(source === 'hit' ? [t('recon.map.playback.module_hit_feedback')] : []),
].join(' · ')
</script>

<template>
  <ul v-if="states.length" class="vehicle-damage-badges" :class="{ 'is-compact': compact }"
    :style="{ '--damage-icon-background': damageIconBackground }"
    role="list" :aria-label="t('agentShots.component_damage')" data-test="vehicle-damage-badges">
    <li v-for="{ state: item, iconUrl } in items" :key="item.component" class="vehicle-damage-badge"
      :class="{ 'is-severe': severe(item.state) }" :data-component="item.component"
      :data-state="item.state" :data-source="item.source" :title="compact ? description(item) : undefined"
      :aria-label="compact ? description(item) : undefined">
      <span v-if="iconUrl" class="damage-sprite">
        <img :src="iconUrl" width="24" height="24" alt="" class="damage-icon"
          @error="failedIcons.add(iconUrl)" />
      </span>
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
.is-compact { justify-content: center; max-width: var(--pb-label-hp-bar-width); }
.is-compact .vehicle-damage-badge { white-space: nowrap; }
.damage-sprite { position: relative; flex: none; }
.damage-sprite::before {
  position: absolute;
  inset: 0;
  background: currentColor;
  mask: var(--damage-icon-background, none) center / contain no-repeat;
  content: '';
}
.damage-icon { position: relative; display: block; }
@media (hover: hover) {
  .is-compact .vehicle-damage-badge { pointer-events: auto; }
}
</style>
