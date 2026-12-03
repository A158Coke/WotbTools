<script setup lang="ts">
import { useRoute } from 'vue-router'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-vue-next'
import ArmorSideConfig from '../ArmorSideConfig.vue'
import ArmorSideCard from './ArmorSideCard.vue'

defineProps({
    cleanQuery: { type: Boolean, default: false },
    isShotPage: { type: Boolean, default: false },
    toolsOpen: { type: Boolean, default: false },
    isXiTank: { type: Function, required: true },
    shooterSetupId: { type: [Number, String], default: null },
    targetSetupId: { type: [Number, String], default: null },
    shooterConfigValue: { type: [String, Number], default: null },
    loadoutActive: { type: Boolean, default: false },
    shooterOpen: { type: Boolean, default: false },
    targetOpen: { type: Boolean, default: false },
    armorUpgrade: { type: Function, required: true },
})
const emit = defineEmits(['update:toolsOpen', 'update:shooterOpen', 'update:targetOpen', 'open-picker', 'apply-side', 'shooter-ready', 'target-ready'])
const route = useRoute()
function queryValue(value: string | null | (string | null)[] | undefined): string | undefined {
    const selected = Array.isArray(value) ? value[0] : value
    return selected ?? undefined
}
function tankIdValue(value: string | number | null): number | undefined {
    if (value == null) return undefined
    const id = Number(value)
    return Number.isFinite(id) ? id : undefined
}
</script>

<template>
<section id="corner-tl" class="armor-vehicle-card">
    <div class="armor-vehicle-heading">
        <slot name="back" />
        <div id="info-panel" style="display:none;">
            <h1 id="tank-name">{{ $t('armor.loading') }}</h1>
            <div class="armor-vehicle-meta">
                <div class="stat"><span class="label">{{ $t('armor.tier') }}</span><span class="value" id="tank-tier"></span></div>
                <div class="stat"><span class="label">{{ $t('armor.type') }}</span><span class="value" id="tank-type"></span></div>
                <div class="stat"><span class="label">{{ $t('armor.nation') }}</span><span class="value" id="tank-nation"></span></div>
            </div>
        </div>
        <button
            v-if="!cleanQuery"
            type="button"
            class="armor-tools"
            data-testid="armor-tools"
            aria-controls="tank-selectors"
            :aria-expanded="toolsOpen ? 'true' : 'false'"
            :aria-label="$t('armor.vehicles')"
            :title="$t('armor.vehicles')"
            @click="emit('update:toolsOpen', !toolsOpen)"
        >
            <component :is="toolsOpen ? PanelLeftClose : PanelLeftOpen" :size="18" aria-hidden="true" />
        </button>
    </div>
    <slot name="posture" />
    <div id="tank-selectors">
        <div class="armor-setup-head">
            <h2 class="armor-panel-title">{{ $t('armor.setup') }}</h2>
        </div>
        <p v-if="isShotPage" class="armor-setup-note">{{ $t('armor.recording_vs_preview') }}</p>
        <div class="sel-row" id="config-row" style="display:none;"><label id="config-label" for="config-select">{{ $t('armor.config') }}</label><select id="config-select"></select></div>
        <div class="armor-side-cards" data-testid="armor-side-configs">
            <ArmorSideCard
                :role-label="$t('armor.loadout_shooter')"
                select-id="shooter-select"
                modules-id="shooter-modules"
                :show-toggle="!isXiTank(shooterSetupId)"
                :expanded="shooterOpen"
                @open-picker="emit('open-picker', 'shooter')"
                @toggle="emit('update:shooterOpen', !shooterOpen)"
            >
                <ArmorSideConfig
                    v-if="loadoutActive"
                    :key="`shooter-${shooterSetupId ?? 'none'}`"
                    :tank-id="tankIdValue(shooterSetupId)"
                    :expanded="shooterOpen"
                    :config="shooterConfigValue ?? undefined"
                    :engine="queryValue(route.query.sengine)"
                    :track="queryValue(route.query.strack)"
                    :dev="queryValue(route.query.sdev)"
                    :upgrade="armorUpgrade(queryValue(route.query.supgrade))"
                    :abilities="queryValue(route.query.sabilities)"
                    @apply="patch => emit('apply-side', 'shooter', patch)"
                    @ready="value => emit('shooter-ready', value)"
                />
            </ArmorSideCard>
            <ArmorSideCard
                :role-label="$t('armor.loadout_target')"
                select-id="target-select"
                modules-id="target-modules"
                :show-toggle="!isXiTank(targetSetupId)"
                :expanded="targetOpen"
                @open-picker="emit('open-picker', 'target')"
                @toggle="emit('update:targetOpen', !targetOpen)"
            >
                <ArmorSideConfig
                    v-if="loadoutActive"
                    :key="`target-${targetSetupId ?? 'none'}`"
                    :tank-id="tankIdValue(targetSetupId)"
                    :expanded="targetOpen"
                    :config="queryValue(route.query.config)"
                    :engine="queryValue(route.query.engine)"
                    :track="queryValue(route.query.track)"
                    :dev="queryValue(route.query.dev)"
                    :upgrade="armorUpgrade(queryValue(route.query.upgrade))"
                    :abilities="queryValue(route.query.abilities)"
                    @apply="patch => emit('apply-side', 'target', patch)"
                    @ready="value => emit('target-ready', value)"
                />
            </ArmorSideCard>
            <p id="tank-selection-status" role="status">{{ $t('armor.picker_loading') }}</p>
        </div>
        <slot name="distance" />
    </div>
</section>
</template>
