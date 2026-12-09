<script setup lang="ts">
import { Swords } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'

withDefaults(defineProps<{
  available?: boolean | null
  hasBonus?: boolean | null
  checked?: boolean
}>(), { available: null, hasBonus: null, checked: false })
const emit = defineEmits<{ change: [value: boolean] }>()
const { t } = useI18n()

function onChange(event: Event): void {
  emit('change', (event.target as HTMLInputElement).checked)
}
</script>

<template>
  <label
    id="equalize-card"
    class="armor-equalize-card"
    :class="{ 'is-on': checked && available === true, 'is-disabled': available !== true }"
    :title="available === true ? t('armor.equalize_hint') : t('armor.equalize_unavailable')"
    data-testid="armor-equalize"
  >
    <input
      type="checkbox"
      id="eq-equalize"
      class="armor-equalize-input"
      :checked="checked"
      :disabled="available !== true"
      :aria-label="t('armor.equalize')"
      @change="onChange"
    >
    <span class="armor-equalize-icon" aria-hidden="true"><Swords :size="18" /></span>
    <span class="armor-equalize-copy">
      <span class="armor-equalize-title">{{ t('armor.equalize') }}</span>
      <span class="armor-equalize-sub">{{ available === true && hasBonus === false ? t('armor.equalize_no_bonus') : 'Tier Equalizer' }}</span>
    </span>
    <span class="armor-equalize-switch" aria-hidden="true"></span>
  </label>
</template>