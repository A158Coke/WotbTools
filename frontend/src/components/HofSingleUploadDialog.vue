<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { useHofReplayUpload } from '../composables/useHofReplayUpload.js'
import AppDialog from './AppDialog.vue'

const props = defineProps<{
  open: boolean
  requireLogin: () => boolean
  afterUpload: () => Promise<void>
}>()

const emit = defineEmits<{ close: [] }>()

const { uploading, uploadMsg, uploadOk, dragging, onUploadButtonClick, onFileChange, onDrop } = useHofReplayUpload({
  requireLogin: props.requireLogin,
  fileInput: useTemplateRef<HTMLInputElement>('replayFileInput'),
  afterUpload: props.afterUpload,
})

defineExpose({ uploadMsg, uploadOk })
</script>

<template>
  <AppDialog :open="open" :title="$t('hof.upload_title')" class="hof-upload-modal" @close="emit('close')">
    <section class="hof-rules" data-testid="hof-rules-single">
      <h3 class="hof-rules-title">{{ $t('hofRules.title') }}</h3>
      <ul>
        <li>{{ $t('hofRules.single.recorder') }}</li>
        <li>{{ $t('hofRules.single.modes') }}</li>
      </ul>
    </section>
    <section
      class="lb-upload-section"
      @dragover.prevent="dragging = true"
      @dragleave.prevent="dragging = false"
      @drop.prevent="onDrop"
    >
      <div class="lb-upload-card" :class="{ dragging }">
        <span class="up-icon"><svg class="ic" viewBox="0 0 24 24"><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2M8 9l4-4 4 4M12 5v12" /></svg></span>
        <div class="up-title">{{ $t('hof.upload_title') }}</div>
        <div class="up-sub">{{ $t('hof.upload_hint') }}</div>
        <input ref="replayFileInput" type="file" accept=".wotbreplay" class="lb-hidden-input" tabindex="-1" aria-hidden="true" :disabled="uploading" @change="onFileChange" />
        <button type="button" class="filebtn" :class="{ 'lb-uploading': uploading }" @click="onUploadButtonClick">
          <svg class="ic" viewBox="0 0 24 24"><path d="M14 3v4a1 1 0 0 0 1 1h4M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z" /></svg>
          {{ uploading ? $t('hof.uploading') : $t('hof.upload_btn') }}
        </button>
      </div>
      <p v-if="uploadMsg" class="lb-upload-msg" :class="{ err: !uploadOk }">{{ uploadMsg }}</p>
    </section>
  </AppDialog>
</template>
