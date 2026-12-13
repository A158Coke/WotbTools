<script setup lang="ts">
import modelModeImage from '../../assets/armor-modes/model.webp'
import penetrationModeImage from '../../assets/armor-modes/penetration.webp'
import thicknessModeImage from '../../assets/armor-modes/thickness.webp'

defineProps({ ready: Boolean })
</script>

<template>
  <div id="view-toggle" role="group" :aria-label="$t('armor.display_mode')">
    <button id="armor-model-btn" type="button" class="active" aria-pressed="true" :disabled="!ready"
        :aria-label="$t('armor.model_view')" :title="$t('armor.model_view')">
        <img :src="modelModeImage" alt="" width="96" height="72" draggable="false">
    </button>
    <button id="penetration-btn" type="button" aria-pressed="false" :disabled="!ready"
        :aria-label="$t('armor.penetration_view')" :title="$t('armor.penetration_view')">
        <img :src="penetrationModeImage" alt="" width="96" height="72" draggable="false">
    </button>
    <button id="collision-btn" type="button" aria-pressed="false" :disabled="!ready"
        :aria-label="$t('armor.show_collision')" :title="$t('armor.show_collision')">
        <img :src="thicknessModeImage" alt="" width="96" height="72" draggable="false">
    </button>
  </div>
</template>
