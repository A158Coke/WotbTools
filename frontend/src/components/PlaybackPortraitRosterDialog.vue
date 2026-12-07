<script setup>
import AppDialog from './AppDialog.vue'

defineOptions({ name: 'PlaybackPortraitRosterDialog' })

defineProps({
  open: { type: Boolean, default: false },
  portalTo: { type: Object, default: null },
  returnFocusTo: { type: Object, default: null },
  title: { type: String, default: '' },
})

const emit = defineEmits(['close'])
</script>

<template>
  <AppDialog
    :open="open"
    :portal-to="portalTo"
    :return-focus-to="returnFocusTo"
    :title="title || $t('agentReplay.display_roster')"
    data-test="pb-roster-dialog"
    data-scene-surface
    @keydown.esc.stop.prevent="emit('close')"
    @close="emit('close')"
  >
    <slot />
  </AppDialog>
</template>
