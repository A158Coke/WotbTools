<script setup lang="ts">
import AppDialog from './AppDialog.vue'

defineOptions({ name: 'PlaybackPortraitRosterDialog' })

defineProps<{
  open?: boolean
  portalTo?: HTMLElement | null
  returnFocusTo?: HTMLElement | null
  title?: string
}>()

const emit = defineEmits<{
  close: []
}>()
</script>

<template>
  <AppDialog
    :open="open"
    :portal-to="portalTo ?? undefined"
    :return-focus-to="returnFocusTo ?? undefined"
    :title="title || $t('agentReplay.display_roster')"
    data-test="pb-roster-dialog"
    data-scene-surface
    @keydown.esc.stop.prevent="emit('close')"
    @close="emit('close')"
  >
    <slot />
  </AppDialog>
</template>
