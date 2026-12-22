<script setup>
import { computed, inject, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { ONBOARDING_KEY } from '../shared/onboarding.js'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, List, MousePointer2 } from 'lucide-vue-next'
import { formatShotBattleClock } from '../utils/playbackClock.js'
import ArmorEqualizerCard from './agent-armor/ArmorEqualizerCard.vue'
import { useArmorEqualizer } from '../composables/useArmorEqualizer'
import { initTankViewer } from '../scene/tankViewer.js'
import { recordedTargetMatchesShot } from '../replay-local/compute/tankSetup'
import { detectWebGL } from '../scene/webglSupport.js'
import { usePlaybackPhoneForm } from '../composables/usePlaybackPhoneForm.js'
import { usePlaybackPortraitViewport } from '../composables/usePlaybackPortraitViewport.js'
import { SHELL_CHROME_KEY } from '../shared/shellChrome.js'
import { useForcedLandscape } from '../composables/useForcedLandscape.js'
import { usePointer } from '../composables/useBreakpoint.js'
import Scene3DStatus from './Scene3DStatus.vue'
import RotatePrompt from './RotatePrompt.vue'
import TankCatalogMenu from './TankCatalogMenu.vue'
import ArmorShotHud from './ArmorShotHud.vue'
import VehicleDamageBadges from './VehicleDamageBadges.vue'
import { shotComponentDamage } from '../utils/shotComponentDamage.js'
import ArmorToolsPanel from './agent-armor/ArmorToolsPanel.vue'
import ArmorSideCard from './agent-armor/ArmorSideCard.vue'
import ArmorViewModes from './agent-armor/ArmorViewModes.vue'
import ArmorCategoryFilters from './agent-armor/ArmorCategoryFilters.vue'
import ArmorSideConfig from './ArmorSideConfig.vue'
import ArmorAppearanceControls from './agent-armor/ArmorAppearanceControls.vue'
import { useArmorShotPage } from './agent-armor/useArmorShotPage.ts'
import { useArmorSetupQuery } from './agent-armor/useArmorSetupQuery.ts'
import { useArmorSceneSync } from './agent-armor/useArmorSceneSync.ts'
import { useArmorTankPicker } from './agent-armor/useArmorTankPicker.ts'
import { useArmorPitchAvailability } from './agent-armor/useArmorPitchAvailability.ts'
import { armorViewerLabels } from './agent-armor/armorViewerLabels.ts'
import { shellLabel } from '../scene/tankMeta.js'
import { itemIconUrl } from '../utils/researchCatalog.js'
import './agent-armor-view.css'
import './agent-armor-view-responsive.css'
import './agent-armor-view-hud-responsive.css'
import './agent-armor-view-layout.css'
const { t, te } = useI18n()
const dynamicArmorIcon = itemIconUrl('consumables', 'armorMover')
const route = useRoute()
const {
    isShotPage, armorUpgrade, shotSnapshot, battleStartRaw, activeShot, shotPosition,
    recordedResult, navigating, navigationError, readShotSnapshot, shotTankName,
    backToShots, backOrTankopedia, adjacentShot, hint, shotGestures,
    bumpNavSeq, currentNavSeq, requestSeqNext, dispose: disposeShots,
} = useArmorShotPage()
const { coarse } = usePointer()
const activeComponentDamage = computed(() => shotComponentDamage(activeShot.value))

const tankList = ref([])
const tankListState = ref('loading')
const selectedShooterId = ref(null)
const selectedTargetId = ref(null)
const openSide = ref(null)
const shooterReady = ref(false)
const targetReady = ref(false)
const hudReady = ref(false)
const editorsReady = computed(() => shooterReady.value && targetReady.value)
const loadoutActive = ref(false)
function toggleSide(side) {
    openSide.value = openSide.value === side ? null : side
    if (openSide.value) loadoutActive.value = true
}
watch([editorsReady, hudReady], ([editors, hud]) => {
  viewer?.setConfigUiVisible?.(!editors)
  viewer?.setShellUiVisible?.(!hud)
}, { flush: 'sync' })
const loadoutTankId = computed(() => selectedTargetId.value ?? (Number(route.query.tank) || null))
const cleanQuery = computed(() => route.query.clean === '1')
const shooterSetupId = computed(() => (selectedShooterId.value ?? Number(route.query.shooter)) || loadoutTankId.value)
const targetSetupId = computed(() => selectedTargetId.value ?? loadoutTankId.value)
const findTank = id => tankList.value.find(tank => Number(tank.id) === Number(id))
const shooterTank = computed(() => findTank(shooterSetupId.value))
const targetTank = computed(() => findTank(targetSetupId.value))
function queryValue(value) {
    return (Array.isArray(value) ? value[0] : value) ?? undefined
}
function tankIdValue(value) {
    return value == null ? undefined : Number(value)
}
const { pitchFromModules, pitchFromModulesKnown, pitchDeviceBonusValue } = useArmorPitchAvailability(targetSetupId)
const recordedPitchDevice = computed(
  () => recordedTargetMatchesShot(activeShot.value, targetSetupId.value)
    && !!activeShot.value?.target_equipment?.improved_pitch_limits,
)
const pitchDeviceAvailable = computed(() => pitchFromModules.value || recordedPitchDevice.value)
const shooterConfigValue = computed(() => {
  const scfg = route.query.scfg
  return scfg != null && scfg !== '' ? scfg : null
})
const {
  replaceArmorSetupQuery, syncNativeTargetConfig, syncNativeShell, syncNativeEquipment, applyShotSetup, applySide,
} = useArmorSetupQuery({
  viewer: () => viewer,
  targetSetupId: () => targetSetupId.value,
  shooterSetupId: () => shooterSetupId.value,
  onUpgradesChanged: () => { preserveSideOnRebuild = true },
})

let viewer = null
let preserveSideOnRebuild = false
const armorSceneSync = useArmorSceneSync(route, replaceArmorSetupQuery)
const {
  pickerOpen, pickerMode, pickerFilters, openPicker, closePicker, onPickerSelect, setPickerFilters,
} = useArmorTankPicker(() => viewer)
const viewerReady = ref(false)
const distanceState = ref(null)
const webgl = detectWebGL()
const load = ref({ state: 'loading', progress: null, message: '' })
// The blocking error overlay covers the vehicle card and its normal back button.
const standaloneExit = computed(() => cleanQuery.value || (!isShotPage.value && (!webgl.supported || load.value.state === 'error')))
const shellChrome = inject(SHELL_CHROME_KEY, null)
const shellOwner = Symbol('agent-armor')
const { isPhone } = usePlaybackPhoneForm()
const { isPortrait } = usePlaybackPortraitViewport()
const wantsImmersive = computed(() => coarse.value && isPhone.value && !isPortrait.value && webgl.supported)
watch(wantsImmersive, (on) => {
    shellChrome?.request(shellOwner, on)
    shellChrome?.hostNav(shellOwner, on)
}, { immediate: true })
onBeforeUnmount(() => {
    shellChrome?.request(shellOwner, false)
    shellChrome?.hostNav(shellOwner, false)
})
const forcedLandscape = useForcedLandscape(computed(() => webgl.supported))
const resultExpanded = ref(!isShotPage.value)
watch(isShotPage, shot => { resultExpanded.value = !shot })
watch([resultExpanded, openSide], () => nextTick(() => viewer?.repositionResultCard?.()))
const onboarding = inject(ONBOARDING_KEY, null)
onMounted(() => onboarding?.registerSurface('armor', {
    ready: () => load.value.state === 'ready',
    failed: () => !webgl.supported || load.value.state === 'error',
}))
onBeforeUnmount(() => onboarding?.registerSurface('armor', null))
const attempt = ref(0)

function onLoadState(next) {
    load.value = { state: next.state, progress: next.progress ?? null, message: next.message || '' }
}

function applyAppearance(selection) {
    return viewer?.setAppearance?.(selection)
}

const pickerTitle = computed(() => pickerMode.value === 'shooter' ? t('armor.select_shooter') : t('armor.select_target'))
const pickerSelectedId = computed(() => pickerMode.value === 'shooter' ? selectedShooterId.value : selectedTargetId.value)
watch(shooterSetupId, () => { shooterReady.value = false; hudReady.value = false })
watch(targetSetupId, () => { targetReady.value = false })

watch([pitchDeviceAvailable, pitchFromModulesKnown], ([available, known]) => {
  viewer?.setPitchDeviceAvailable?.(available)
  if (!available && known && route.query.eqpitch != null) {
    replaceArmorSetupQuery(query => { delete query.eqpitch })
    viewer?.setEquipmentOverride?.('pitch', null)
  }
})

watch(pitchDeviceBonusValue, value => { viewer?.setPitchDeviceBonus?.(value) })

const {
    available: equalizerAvailable,
    hasBonus: equalizerHasBonus,
    equalizeOn,
    onChange: onEqualizeChange,
} = useArmorEqualizer({
    route,
    viewer: () => viewer,
    sources: () => [viewerReady.value, load.value.state, shooterReady.value, targetReady.value],
    applyShotSetup,
})

function startViewer(preserveSelection = false) {
    distanceState.value = null
    const seq = currentNavSeq()
    const q = new URLSearchParams(window.location.search)
    const tank = Number(q.get('tank')) || 0
    if (!preserveSelection) {
        selectedShooterId.value = null
        selectedTargetId.value = null
    }
    const initialTarget = preserveSelection && selectedTargetId.value != null
        ? selectedTargetId.value
        : (tank || 19281)
    const initialShooter = preserveSelection && selectedShooterId.value != null
        ? selectedShooterId.value
        : (Number(q.get('shooter')) || initialTarget)
    viewer = initTankViewer({
        initialTankId: initialTarget,
        initialShooterId: initialShooter,
        pitchDeviceBonus: pitchDeviceBonusValue.value,
        pitchDeviceAvailable: pitchDeviceAvailable.value,
        labels: armorViewerLabels({ t, te }),
        onLoadState: (next) => { if (isSeqCurrent(seq)) onLoadState(next) },
        onTankList: (list) => {
            if (!isSeqCurrent(seq)) return
            tankList.value = list
            tankListState.value = 'ready'
        },
        onTankSelection: (selection) => {
            if (!isSeqCurrent(seq)) return
            selectedShooterId.value = selection.shooter
            selectedTargetId.value = selection.target
            armorSceneSync.syncSelection(selection.target, selection.shooter, selection.changedSide)
        },
        onDistanceChange: state => { if (isSeqCurrent(seq)) distanceState.value = state },
        onConfigSelection: index => syncNativeTargetConfig(index),
        onShellSelection: index => syncNativeShell(index),
        onEquipmentSelection: (kind, value) => syncNativeEquipment(kind, value),
    })
    viewerReady.value = true
    armorSceneSync.markBuilt()
    viewer.setConfigUiVisible?.(!editorsReady.value)
    viewer.setShellUiVisible?.(!hudReady.value)
}
function isSeqCurrent(seq) {
    return seq === currentNavSeq()
}

async function retry() {
    load.value = { state: 'loading', progress: null, message: '' }
    const previous = viewer
    if (previous?.retry?.()) return
    const preserveSelection = previous?.isContextLost?.() === true
    const seq = bumpNavSeq()
    requestSeqNext()
    navigating.value = false
    viewerReady.value = false
    previous?.destroy?.()
    viewer = null
    attempt.value += 1
    await nextTick()
    if (isSeqCurrent(seq) && webgl.supported) startViewer(preserveSelection)
}

onMounted(async () => {
    const seq = currentNavSeq()
    await readShotSnapshot(seq)
    await nextTick()
    if (isSeqCurrent(seq) && webgl.supported) startViewer()
})
watch(() => route.fullPath, async () => {
    if (route.query.view !== 'agent-armor') return
    if (!armorSceneSync.shouldRebuild(viewer != null)) return
    requestSeqNext()
    viewerReady.value = false
    viewer?.destroy?.()
    viewer = null
    if (!preserveSideOnRebuild) openSide.value = null
    preserveSideOnRebuild = false
    pickerOpen.value = false
    tankList.value = []
    tankListState.value = 'loading'
    load.value = { state: 'loading', progress: null, message: '' }
    attempt.value += 1
    const seq = bumpNavSeq()
    shotSnapshot.value = []
    await readShotSnapshot(seq)
    await nextTick()
    if (isSeqCurrent(seq) && webgl.supported) startViewer()
    if (isSeqCurrent(seq)) navigating.value = false
})

onBeforeUnmount(() => {
    disposeShots()
    if (viewer?.destroy) viewer.destroy()
    viewer = null
})
</script>

<template>
<div class="armor-view" data-scene-surface data-tour="armor-workspace" :class="{ 'is-unsupported': !webgl.supported, 'has-back': !isShotPage, 'is-shot': isShotPage, 'is-clean': cleanQuery, 'hosts-nav': shellChrome?.navHosted.value }">
    <button
        v-if="standaloneExit" type="button" class="armor-back" data-testid="armor-back"
        :class="{ 'armor-standalone-exit': webgl.supported }"
        :aria-label="$t(isShotPage ? 'armor.back_to_shots' : 'armor.back')"
        @click="isShotPage ? backToShots() : backOrTankopedia()"
    >
        <ArrowLeft :size="18" aria-hidden="true" />
        <span v-if="!webgl.supported" class="armor-back-label">{{ $t(isShotPage ? 'armor.back_to_shots' : 'armor.back') }}</span>
    </button>
    <header v-if="isShotPage && !cleanQuery" class="armor-shot-header" data-testid="armor-shot-header">
        <button type="button" class="armor-shot-back" :aria-label="$t('armor.back_to_shots')" @click="backToShots"><ArrowLeft :size="18" aria-hidden="true" /><span>{{ $t('armor.back_to_shots') }}</span></button>
        <div class="armor-shot-context">
            <div class="armor-shot-matchup"><strong>{{ shotTankName('shooter') }}</strong><ArrowRight :size="18" aria-hidden="true" /><strong>{{ activeShot?.target_eid == null ? $t('agentShots.no_target') : shotTankName('target') }}</strong></div>
            <div v-if="activeShot" class="armor-shot-meta"><span>{{ $t('armor.recorded_shot') }} · {{ formatShotBattleClock(activeShot.time_s, battleStartRaw) }}</span><span>{{ $t('agentShots.recorded_damage') }} <b>{{ activeShot.damage ?? '—' }}</b></span><span v-if="recordedResult" :class="`armor-shot-result is-${recordedResult.tone}`">{{ recordedResult.text }}</span><span v-if="activeShot.shell_kind">{{ shellLabel({ type: activeShot.shell_kind }) }}</span></div>
            <VehicleDamageBadges v-if="activeComponentDamage.length" :states="activeComponentDamage" />
        </div>
        <nav class="armor-shot-navigation" :aria-label="$t('armor.shot_navigation')">
            <button type="button" :disabled="navigating || shotPosition <= 0" :aria-label="$t('armor.previous_shot')" :title="$t('armor.previous_shot')" @click="adjacentShot(-1)"><ChevronLeft :size="20" aria-hidden="true" /></button>
            <span>{{ $t('armor.hit_position', { current: shotPosition >= 0 ? shotPosition + 1 : '—', total: shotSnapshot.length }) }}</span>
            <button type="button" :disabled="navigating || shotPosition < 0 || shotPosition >= shotSnapshot.length - 1" :aria-label="$t('armor.next_shot')" :title="$t('armor.next_shot')" @click="adjacentShot(1)"><ChevronRight :size="20" aria-hidden="true" /></button>
        </nav>
        <p v-if="navigationError" class="armor-navigation-error" role="alert">{{ navigationError }}</p>
    </header>
    <section v-if="isShotPage && !cleanQuery && webgl.supported" class="armor-interaction-help" aria-labelledby="armor-help-title" data-testid="armor-interaction-help">
        <h2 id="armor-help-title"><MousePointer2 :size="18" aria-hidden="true" />{{ $t('armor.gestures.title') }}</h2>
        <dl><div v-for="gesture in shotGestures" :key="gesture.action"><dt>{{ gesture.input }}</dt><dd>{{ gesture.action }}</dd></div></dl>
    </section>
    <Scene3DStatus v-if="!webgl.supported" mode="unsupported" :webgl-status="webgl.status" />
    <div v-else :key="attempt" class="armor-stage" data-testid="armor-stage">
        <div class="armor-legacy-loading" hidden><div id="loading">{{ $t('armor.loading') }}</div></div>
        <div id="canvas-container" @pointerdown="openSide = null"></div>
        <div class="armor-left-stack">
            <ArmorToolsPanel>
                <template #back>
                    <button v-if="!isShotPage && !standaloneExit" type="button" class="armor-back" data-testid="armor-back" :aria-label="$t('armor.back')" @click="backOrTankopedia"><ArrowLeft :size="16" aria-hidden="true" /></button>
                </template>
                <template #posture>
                    <div id="turret-controls">
                        <ArmorAppearanceControls
                            v-if="!isShotPage && !cleanQuery"
                            :tank-id="Number(targetSetupId) || 0"
                            :ready="viewerReady && load.state === 'ready'"
                            :apply="applyAppearance"
                        />
                        <div v-if="!isShotPage && !cleanQuery" class="armor-camera-presets" role="group" :aria-label="$t('armor.camera_presets')">
                            <button type="button" class="armor-scene-button" data-testid="armor-camera-front" :disabled="load.state !== 'ready'" @click="viewer?.setCameraPreset?.('front', { preserveView: true })">{{ $t('armor.camera_front') }}</button>
                            <button type="button" class="armor-scene-button" data-testid="armor-camera-hull-down" :disabled="load.state !== 'ready'" @click="viewer?.setCameraPreset?.('hull_down', { preserveView: true })">{{ $t('armor.camera_hull_down') }}</button>
                        </div>
                        <div class="ctrl-row"><label>{{ $t('armor.turret') }}</label><span id="turret-val">0°</span></div>
                        <div class="ctrl-row"><label>{{ $t('armor.gun') }}</label><span id="gun-val">0°</span></div>
                    </div>
                </template>
            </ArmorToolsPanel>
            <ArmorEqualizerCard
                v-if="!cleanQuery"
                :available="equalizerAvailable"
                :has-bonus="equalizerHasBonus"
                :checked="equalizeOn"
                @change="onEqualizeChange"
            />
        </div>
        <p id="tank-selection-status" class="armor-picker-status" role="status" v-show="!cleanQuery">{{ $t('armor.picker_loading') }}</p>
        <div id="tank-picker" role="dialog" aria-modal="true" aria-labelledby="tp-title" :class="{ open: pickerOpen }" @click.self="closePicker">
            <TankCatalogMenu
                v-if="pickerOpen"
                layout="dialog"
                autofocus
                :title="pickerTitle"
                :tanks="tankList"
                :state="tankListState"
                :filters="pickerFilters"
                :selected-id="pickerSelectedId"
                @update:filters="setPickerFilters"
                @select="onPickerSelect"
                @close="closePicker"
            />
        </div>
        <div id="click-info">
            <h3 id="click-part">—</h3>
            <div class="row"><span>{{ $t('armor.base_armor') }}</span><span id="click-armor">—</span></div>
            <div class="row"><span>{{ $t('armor.angle') }}</span><span id="click-angle">—</span></div>
            <div class="row"><span>{{ $t('armor.effective') }}</span><span id="click-effective">—</span></div>
            <div class="row"><span>{{ $t('armor.penetration') }}</span><span id="click-pen">—</span></div>
            <div class="row"><span>{{ $t('armor.result') }}</span><span id="click-result">—</span></div>
        </div>
        <div id="corner-tr" role="group" :aria-label="$t('armor.combat_controls')">
            <ArmorShotHud
                :shooter-id="shooterSetupId"
                :distance-state="load.state === 'ready' ? distanceState : null"
                :scfg="shooterConfigValue"
                :upgrade="armorUpgrade(route.query.supgrade)"
                :abilities="route.query.sabilities"
                :shell="route.query.shell"
                :eqcal="route.query.eqcal"
                :eqenh="route.query.eqenh"
                :eqpitch="route.query.eqpitch"
                :equalize="equalizeOn"
                :calibrated-default="!!activeShot?.shooter_equipment?.calibrated_shells"
                :enhanced-default="!!activeShot?.target_equipment?.enhanced_armor"
                :pitch-default="recordedPitchDevice"
                :pitch-available="pitchDeviceAvailable"
                @shell="index => applyShotSetup({ shell: index })"
                @calibrated="value => applyShotSetup({ eqcal: value })"
                @enhanced="value => applyShotSetup({ eqenh: value })"
                @pitch="value => applyShotSetup({ eqpitch: value })"
                @ready="value => hudReady = value"
            />
            <div id="shell-selector" class="armor-rail-control" style="display:none;" :title="$t('armor.shell')">
                <List :size="22" aria-hidden="true" />
                <select id="shell-select" :aria-label="$t('armor.shell')"></select>
            </div>
            <div v-show="!hudReady" class="armor-equipment" role="group" :aria-label="$t('armor.equip')">
                <label class="armor-rail-control" :title="$t('armor.calibrated')">
                    <input type="checkbox" id="eq-calibrated" :aria-label="$t('armor.calibrated')">
                    <img :src="itemIconUrl('devices', 'calibratedShells')" alt="" width="28" height="28">
                </label>
                <label class="armor-rail-control" :title="$t('armor.enhanced')">
                    <input type="checkbox" id="eq-enhanced" :aria-label="$t('armor.enhanced')">
                    <img :src="itemIconUrl('devices', 'multiLayerArmor')" alt="" width="28" height="28">
                </label>
                <label v-show="pitchDeviceAvailable" id="pitch-device-opt" class="armor-rail-control" :title="$t('armor.pitch_device')">
                    <input type="checkbox" id="eq-pitch-device" :aria-label="$t('armor.pitch_device')">
                    <img :src="itemIconUrl('devices', 'improvedPitchLimitsSystem')" alt="" width="28" height="28">
                </label>
            </div>
            <label class="armor-rail-control" id="armor-state-opt" style="display:none;" :title="$t('armor.dynamic_armor')">
                <input type="checkbox" id="armor-state-toggle" :aria-label="$t('armor.dynamic_armor')">
                <img :src="dynamicArmorIcon" alt="" width="28" height="28">
            </label>
        </div>
        <div id="armor-display-panel">
            <ArmorCategoryFilters />
            <div id="armor-result-legend" class="armor-legend" hidden role="list" :aria-label="$t('armor.result_legend')"><span class="armor-legend-item is-pen" role="listitem"><i aria-hidden="true"></i>{{ $t('armor.legend_penetration') }}</span><span class="armor-legend-item is-may" role="listitem"><i aria-hidden="true"></i>{{ $t('armor.legend_may_penetrate') }}</span>
                <span class="armor-legend-item is-rico" role="listitem"><i aria-hidden="true"></i>{{ $t('armor.legend_ricochet') }}</span><span class="armor-legend-item is-blocked" role="listitem"><i aria-hidden="true"></i>{{ $t('armor.legend_blocked') }}</span>
                <span class="armor-legend-item he-scale he-chance" role="listitem">{{ $t('armor.penetration_chance') }} 0% <i aria-hidden="true"></i> 100%</span>
                <span class="armor-legend-item he-scale he-damage" role="listitem">{{ $t('armor.splash_damage') }} 0 <i aria-hidden="true"></i> ½ × {{ $t('armor.shot_damage') }}</span>
            </div>
            <div v-if="isShotPage" id="corner-br"></div>
            <div class="armor-bottom-row">
                <ArmorSideCard side="shooter" select-id="shooter-select" :role-label="$t('armor.loadout_shooter')" :tank="shooterTank"
                    :expanded="openSide === 'shooter'" :clean="cleanQuery"
                    @toggle="toggleSide('shooter')" @pick="openPicker('shooter')">
                    <ArmorSideConfig
                        v-if="loadoutActive"
                        :key="`shooter-${shooterSetupId ?? 'none'}`"
                        :tank-id="tankIdValue(shooterSetupId)"
                        :expanded="openSide === 'shooter'"
                        :config="shooterConfigValue ?? undefined"
                        :engine="queryValue(route.query.sengine)"
                        :track="queryValue(route.query.strack)"
                        :dev="queryValue(route.query.sdev)"
                        :upgrade="armorUpgrade(queryValue(route.query.supgrade))"
                        :abilities="queryValue(route.query.sabilities)"
                        @apply="patch => applySide('shooter', patch)"
                        @ready="value => shooterReady = value"
                    />
                </ArmorSideCard>
                <ArmorViewModes :ready="viewerReady" />
                <ArmorSideCard side="target" select-id="target-select" :role-label="$t('armor.loadout_target')" :tank="targetTank"
                    :expanded="openSide === 'target'" :clean="cleanQuery"
                    @toggle="toggleSide('target')" @pick="openPicker('target')">
                    <p v-if="isShotPage" class="armor-setup-note">{{ $t('armor.recording_vs_preview') }}</p>
                    <div id="config-row" class="armor-native-config" style="display:none;">
                        <label id="config-label" for="config-select">{{ $t('armor.config') }}</label>
                        <select id="config-select"></select>
                    </div>
                    <ArmorSideConfig
                        v-if="loadoutActive"
                        :key="`target-${targetSetupId ?? 'none'}`"
                        :tank-id="tankIdValue(targetSetupId)"
                        :expanded="openSide === 'target'"
                        :config="queryValue(route.query.config)"
                        :engine="queryValue(route.query.engine)"
                        :track="queryValue(route.query.track)"
                        :dev="queryValue(route.query.dev)"
                        :upgrade="armorUpgrade(queryValue(route.query.upgrade))"
                        :abilities="queryValue(route.query.abilities)"
                        @apply="patch => applySide('target', patch)"
                        @ready="value => targetReady = value"
                    />
                </ArmorSideCard>
            </div>
        </div>
        <div v-if="!isShotPage" id="corner-br">
            <div id="controls-hint">{{ hint }}</div>
        </div>
        <div
            id="traj-info"
            style="display:none;"
            :role="isPhone ? 'button' : 'region'"
            :tabindex="isPhone ? 0 : undefined"
            :class="{ 'is-expanded': resultExpanded }"
            :aria-expanded="isPhone ? (resultExpanded ? 'true' : 'false') : undefined"
            :aria-label="$t(isPhone ? 'armor.result_details' : 'armor.result')"
            data-testid="armor-result-pill"
            @click="isPhone && (resultExpanded = !resultExpanded)"
            @keydown.enter="isPhone && ($event.preventDefault(), resultExpanded = !resultExpanded)"
            @keydown.space="isPhone && ($event.preventDefault(), resultExpanded = !resultExpanded)"
        ></div>
        <div id="shot-replay-error" role="alert" aria-live="assertive" style="display:none;"></div>
        <Scene3DStatus
            v-if="load.state === 'loading'"
            mode="loading"
            :progress="load.progress"
            :message="$t('armor.loading')"
        />
        <Scene3DStatus
            v-else-if="load.state === 'error'"
            mode="error"
            :message="load.message"
            @retry="retry"
        />
    </div>
    <RotatePrompt
        v-if="forcedLandscape.blocked.value"
        class="armor-rotate-prompt"
        :device="forcedLandscape.device.value"
        :action-label="isShotPage ? $t('armor.back_to_shots') : $t('armor.back')"
        @action="isShotPage ? backToShots() : backOrTankopedia()"
    />
</div>
</template>
