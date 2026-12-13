<script setup lang="ts">
import SegmentedControl from './SegmentedControl.vue'
import { UI_PROFILES, setUiProfile, useUiProfile } from '../composables/useUiProfile.js'

defineProps<{ ariaLabel: string }>()
const { uiProfile } = useUiProfile()
type ThemeOption = { value: string, label: string }
const themeOption = (option: unknown) => option as ThemeOption
const tileStyle = ({ value }: ThemeOption) => ({
  '--tile-canvas': `var(--theme-preview-${value}-canvas)`,
  '--tile-accent': `var(--theme-preview-${value}-accent)`,
  '--tile-image': `var(--theme-preview-${value}-image)`,
})
</script>

<template>
  <div class="theme-picker-host">
    <SegmentedControl
      class="theme-picker"
      presentation="tiles"
      :model-value="uiProfile"
      :options="UI_PROFILES.map(value => ({ value, label: $t(`uiProfile.${value}`), testid: `theme-${value}` }))"
      :ariaLabel="ariaLabel"
      @update:model-value="setUiProfile"
    >
      <template #option="{ option }">
        <span class="theme-tile" :style="tileStyle(themeOption(option))">
          <span class="theme-thumb" aria-hidden="true" />
          <span class="theme-name"><span class="theme-dot" aria-hidden="true" />{{ themeOption(option).label }}</span>
        </span>
      </template>
    </SegmentedControl>
  </div>
</template>

<style scoped>
.theme-picker-host {
  inline-size: 100%;
  min-inline-size: 0;
  container: theme-picker / inline-size;
}

.theme-tile { display: grid; gap: var(--space-1); justify-items: stretch; width: 100%; }

.theme-thumb {
  display: block;
  aspect-ratio: 5 / 2;
  border: var(--border-width) solid var(--color-border-subtle);
  border-radius: var(--radius-sm);
  background: var(--tile-image) right center / cover, var(--tile-canvas);
}

.theme-name {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  font: var(--type-caption);
  font-weight: 600;
  text-align: center;
  overflow-wrap: break-word;
}

.theme-dot { flex: none; width: var(--space-2); height: var(--space-2); border-radius: var(--radius-full); corner-shape: round; background: var(--tile-accent); }

.theme-picker :deep(.segmented-option.is-active) .theme-thumb { border-color: var(--color-accent); outline: var(--border-width) solid var(--color-accent); }

@container theme-picker (inline-size < 420px) {
  .theme-picker-host > :deep(.segmented.is-tiles) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-auto-flow: row;
  }
}
</style>
