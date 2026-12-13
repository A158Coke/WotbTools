<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { fmtDuration } from '../utils/helpers.js'
import type { ReplayKeyMomentReceipt } from '../replay-local/playback/replayKeyMoment.js'
import AppButton from './AppButton.vue'
import Banner from './Banner.vue'

const props = defineProps<{ result: ReplayKeyMomentReceipt | null }>()
const emit = defineEmits<{ back: []; start: [] }>()
const { t } = useI18n()

const messages = {
  located: 'workspace.key_moment_located',
  started: 'workspace.key_moment_started',
  'no-event': 'workspace.key_moment_no_event',
  'invalid-clock': 'workspace.key_moment_invalid_clock',
  'missing-identity': 'workspace.key_moment_missing_identity',
  unavailable: 'workspace.key_moment_unavailable',
  error: 'workspace.key_moment_error',
}

const canStart = computed(() => {
  const status = props.result?.status
  return status === 'no-event' || status === 'invalid-clock' || status === 'missing-identity'
})
const timeSec = computed(() => props.result && 'timeSec' in props.result ? props.result.timeSec : undefined)
const message = computed(() => {
  const result = props.result
  if (!result) return ''
  const key = result.status === 'located' && result.firstDeath ? 'workspace.key_moment_first_death' : messages[result.status]
  const time = timeSec.value == null ? '' : fmtDuration(Math.round(timeSec.value), t)
  return t(key, { time })
})
</script>

<template>
  <div class="key-moment-notice">
    <AppButton variant="ghost" size="sm" data-testid="key-moment-return" @click="emit('back')">
      {{ t('workspace.key_moment_return') }}
    </AppButton>
    <Banner v-if="result" :tone="canStart ? 'warning' : 'info'">
      <p data-testid="key-moment-status" :data-status="result.status" :data-time-sec="timeSec">
        {{ message }}
      </p>
      <template v-if="canStart" #actions>
        <AppButton size="sm" data-testid="key-moment-from-start" @click="emit('start')">
          {{ t('workspace.key_moment_from_start') }}
        </AppButton>
      </template>
    </Banner>
  </div>
</template>

<style scoped>
.key-moment-notice {
  display: grid;
  justify-items: start;
  gap: var(--space-2);
  margin-block-end: var(--space-2);
}
</style>
