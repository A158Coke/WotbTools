<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ScanEye } from 'lucide-vue-next'

defineOptions({ name: 'Replay3DDisplayOptions' })

interface DisplayStore {
  treadAllowed?: boolean
  treadOn?: boolean
}

interface LastKnownPrefs {
  showLastKnown: boolean
}

interface MarkerPrefs {
  battleMarkers: boolean
  classIcons3d: boolean
  showStatus: boolean
}

interface UiPrefs {
  showTopbar: boolean
  showRoster: boolean
  showKillfeed: boolean
  showBaseStatus: boolean
}

interface LabelPrefs {
  showPlayerName: boolean
  showTankName: boolean
  showReload: boolean
}

interface HpPrefs {
  showHp: boolean
}

defineProps<{
  store: DisplayStore
  lastKnownPrefs: LastKnownPrefs
  markerPrefs: MarkerPrefs
  uiPrefs: UiPrefs
  labelPrefs: LabelPrefs
  hpPrefs: HpPrefs
  declutterActive?: boolean
  qualityBadge?: string
}>()

const emit = defineEmits<{
  close: []
  'set-tread-marks': [checked: boolean]
  'toggle-declutter': []
  'hide-all-ui': []
}>()
const { t } = useI18n()

function checkedOf(event: Event): boolean {
  return (event.target as HTMLInputElement).checked
}
</script>

<template>
  <button
    type="button"
    class="tool-btn dp-close"
    data-testid="display-close"
    @click="emit('close')"
  >{{ t('app.close') }}</button>
  <p class="dp-title">{{ t('agentReplay.display_battlefield') }}</p>
  <label class="toggle" :title="store.treadAllowed ? '' : t('agentReplay.tread_gate_hint')">
    <input type="checkbox" data-testid="disp-tread" :checked="store.treadOn" :disabled="!store.treadAllowed" @change="emit('set-tread-marks', checkedOf($event))"> {{ t('agentReplay.tread_marks') }}
  </label>
  <label class="toggle">
    <input type="checkbox" data-testid="disp-last-known" :checked="lastKnownPrefs.showLastKnown" @change="lastKnownPrefs.showLastKnown = checkedOf($event)"> {{ t('agentReplay.display_last_known') }}
  </label>
  <p class="dp-note" data-testid="replay3d-visibility-note">{{ t('agentReplay.visibility_note') }}</p>
  <label class="toggle">
    <input type="checkbox" data-testid="disp-battle-markers" :checked="markerPrefs.battleMarkers" @change="markerPrefs.battleMarkers = checkedOf($event)"> {{ t('agentReplay.display_battle_markers') }}
  </label>
  <label class="toggle"><input type="checkbox" data-testid="disp-topbar" :checked="uiPrefs.showTopbar" @change="uiPrefs.showTopbar = checkedOf($event)"> {{ t('agentReplay.display_topbar') }}</label>
  <label class="toggle"><input type="checkbox" data-testid="disp-roster" :checked="uiPrefs.showRoster" @change="uiPrefs.showRoster = checkedOf($event)"> {{ t('agentReplay.display_roster') }}</label>
  <label class="toggle"><input type="checkbox" data-testid="disp-killfeed" :checked="uiPrefs.showKillfeed" @change="uiPrefs.showKillfeed = checkedOf($event)"> {{ t('agentReplay.display_killfeed') }}</label>
  <button type="button" class="tool-btn dp-declutter" data-test="pb-declutter" :aria-pressed="declutterActive" :title="t('recon.map.playback.declutter_hint_3d')" @click="emit('toggle-declutter')">
    <ScanEye :size="18" aria-hidden="true" /> {{ t('recon.map.playback.declutter') }}
  </button>
  <label class="toggle"><input type="checkbox" data-testid="disp-base" :checked="uiPrefs.showBaseStatus" @change="uiPrefs.showBaseStatus = checkedOf($event)"> {{ t('agentReplay.display_base') }}</label>
  <p class="dp-title">{{ t('agentReplay.display_labels') }}</p>
  <label class="toggle"><input type="checkbox" data-testid="disp-class-icons" :checked="markerPrefs.classIcons3d" @change="markerPrefs.classIcons3d = checkedOf($event)"> {{ t('recon.map.playback.class_icons') }}</label>
  <label class="toggle"><input type="checkbox" data-testid="disp-status" :checked="markerPrefs.showStatus" @change="markerPrefs.showStatus = checkedOf($event)"> {{ t('recon.map.playback.show_status_3d') }}</label>
  <label class="toggle"><input type="checkbox" data-testid="disp-player" :checked="labelPrefs.showPlayerName" @change="labelPrefs.showPlayerName = checkedOf($event)"> {{ t('recon.map.playback.show_player_name') }}</label>
  <label class="toggle"><input type="checkbox" data-testid="disp-tank" :checked="labelPrefs.showTankName" @change="labelPrefs.showTankName = checkedOf($event)"> {{ t('recon.map.playback.show_tank_name') }}</label>
  <label class="toggle"><input type="checkbox" data-testid="disp-hp" :checked="hpPrefs.showHp" @change="hpPrefs.showHp = checkedOf($event)"> {{ t('recon.map.playback.show_hp') }}</label>
  <label class="toggle"><input type="checkbox" data-testid="disp-reload" :checked="labelPrefs.showReload" @change="labelPrefs.showReload = checkedOf($event)"> {{ t('agentReplay.display_reload') }}</label>
  <p class="q-badge dp-quality" :title="t('agentReplay.q_title')">{{ qualityBadge }}</p>
  <p class="dp-shortcuts" data-testid="replay3d-shortcuts">{{ t('agentReplay.shortcuts_hint') }}</p>
  <button
    type="button"
    class="tool-btn dp-hide"
    data-testid="hide-all-ui"
    @click="emit('hide-all-ui')"
  >{{ t('agentReplay.hide_all_ui') }}</button>
</template>

<style scoped>
.toggle {
  display: flex;
  gap: var(--space-1);
  align-items: center;
  min-height: var(--hit-min);
  color: var(--color-text-secondary);
  cursor: pointer;
}
.toggle input[type="checkbox"] {
  flex: none;
  width: auto;
  min-width: 0;
  margin: 0;
}
.tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-height: var(--control-h-sm);
  padding: 0 var(--space-2);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  color: var(--color-text-secondary);
  font: var(--type-caption);
  font-weight: 600;
  cursor: pointer;
}
.tool-btn[aria-pressed="true"] {
  border-color: var(--color-accent);
  background: var(--color-accent);
  color: var(--color-on-accent);
}
.tool-btn:focus-visible {
  outline: var(--focus-outline);
  outline-offset: var(--focus-outline-offset);
}
.q-badge {
  color: var(--color-text-secondary);
  font: var(--type-caption);
}
.dp-close {
  inline-size: 100%;
  min-inline-size: var(--hit-min);
  min-block-size: var(--hit-min);
}
.dp-title {
  margin: var(--space-1) 0 0;
  color: var(--color-text-secondary);
  font: var(--type-caption);
  font-weight: 600;
}
.dp-shortcuts,
.dp-note {
  margin: var(--space-1) 0 0;
  color: var(--color-text-secondary);
  font: var(--type-caption);
  overflow-wrap: anywhere;
}
.dp-declutter {
  inline-size: 100%;
}
.dp-hide {
  margin-block-start: var(--space-2);
  inline-size: 100%;
}

@media (hover: hover) {
  .tool-btn:hover { color: var(--color-text-primary); }
}

@media (pointer: coarse) {
  .tool-btn { min-height: var(--hit-min); }
}
</style>
