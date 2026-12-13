<script setup lang="ts">
import { ref } from 'vue'
import { ArrowLeftRight, ChevronUp } from 'lucide-vue-next'
import TankCoverNation from '../TankCoverNation.vue'
import { tankImageUrl } from '../../scene/agentData.js'
import { useTankCoverCrop } from '../../composables/useTankCoverCrop.js'

defineProps<{
    side: 'shooter' | 'target'
    selectId: string
    roleLabel: string
    tank?: { id: number | string, name: string, nation?: string }
    expanded: boolean
    clean: boolean
}>()
const emit = defineEmits<{ toggle: [], pick: [] }>()
const trigger = ref<HTMLButtonElement>()
const { iconCropStyle, onIconLoaded } = useTankCoverCrop()

function closeFromKeyboard(event: KeyboardEvent) {
    if (!trigger.value) return
    event.stopPropagation()
    emit('toggle')
    trigger.value.focus()
}

function hideBrokenImage(event: Event) {
    (event.currentTarget as HTMLImageElement).hidden = true
}
</script>

<template>
    <section class="armor-side-card" :class="{ 'is-target': side === 'target', 'is-clean': clean }" @keydown.esc="expanded && closeFromKeyboard($event)">
        <button
            v-if="!clean"
            ref="trigger"
            type="button"
            class="armor-side-cover"
            :data-testid="'armor-loadout-' + side"
            :aria-expanded="expanded"
            :aria-controls="'armor-loadout-panel-' + side"
            :aria-label="roleLabel + (tank ? ' · ' + tank.name : '')"
            :title="tank?.name"
            @click="emit('toggle')"
        >
            <span class="armor-side-image">
                <TankCoverNation v-if="tank?.nation" :nation="tank.nation" />
                <img v-if="tank" :key="tank.id" :src="tankImageUrl(tank.id)" :style="iconCropStyle(tank.id)"
                    alt="" decoding="async" @load="onIconLoaded" @error="hideBrokenImage">
            </span>
            <span class="armor-side-role">{{ roleLabel }}</span>
            <ChevronUp :size="14" aria-hidden="true" />
        </button>
        <div v-show="expanded && !clean" :id="'armor-loadout-panel-' + side" class="armor-side-panel"
            role="region" :aria-labelledby="'armor-loadout-label-' + side">
            <button
                :id="selectId"
                type="button"
                class="armor-side-tank"
                :aria-label="$t(side === 'shooter' ? 'armor.select_shooter' : 'armor.select_target') + (tank ? ' · ' + tank.name : '')"
                disabled
                @click="emit('pick')"
            >
                <span class="armor-side-tank-art">
                    <TankCoverNation v-if="tank?.nation" :nation="tank.nation" />
                    <img v-if="tank" :key="tank.id" :src="tankImageUrl(tank.id)" :style="iconCropStyle(tank.id)"
                        alt="" decoding="async" @load="onIconLoaded" @error="hideBrokenImage">
                </span>
                <span class="armor-side-tank-label">
                    <span :id="'armor-loadout-label-' + side" class="armor-side-tank-role">{{ roleLabel }}</span>
                    <strong>{{ tank?.name || '—' }}</strong>
                </span>
                <ArrowLeftRight :size="16" aria-hidden="true" />
            </button>
            <slot />
        </div>
    </section>
</template>
