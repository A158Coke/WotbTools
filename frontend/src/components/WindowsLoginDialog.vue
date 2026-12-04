<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { ArrowUpRight, CircleCheck, Monitor, TriangleAlert } from 'lucide-vue-next'
import AppDialog from './AppDialog.vue'
import AppButton from './AppButton.vue'
import { windowsLogin as state, chooseWindowsProvider, closeWindowsLogin, retryWindowsLogin } from '../platform/windowsLogin'

const panel = ref<HTMLElement>()
const regions = ['asia', 'eu', 'na']
watch(state, async (next, previous) => {
  if (next && previous) {
    await nextTick()
    panel.value?.closest('[role="dialog"]')?.querySelector<HTMLElement>('[data-login-focus]')?.focus()
  }
})
</script>

<template>
  <AppDialog :open="!!state" :title="state ? $t('windowsLogin.' + state.phase) : 'WoTBTools'"
    size="sm" :close-on-scrim="false" @close="closeWindowsLogin()">
    <div v-if="state" ref="panel" class="windows-login" :data-testid="'windows-' + state.phase">
      <div class="brand"><img src="/icon.png" alt="" width="36" height="36">WoTBTools</div>
      <template v-if="state.phase === 'choose'">
        <p>{{ $t('windowsLogin.hint') }}</p>
        <AppButton block size="lg" data-testid="windows-qq" data-login-focus @click="chooseWindowsProvider('idp-qq')">
          QQ <ArrowUpRight :size="17" aria-hidden="true" />
        </AppButton>
        <div role="group" class="regions" aria-labelledby="windows-wg">
          <strong id="windows-wg">Wargaming</strong>
          <AppButton v-for="region in regions" :key="region" :data-testid="'windows-' + region"
            @click="chooseWindowsProvider('wargaming-' + region)">{{ $t('windowsLogin.' + region) }}</AppButton>
        </div>
        <AppButton variant="ghost" @click="chooseWindowsProvider('local')">{{ $t('windowsLogin.local') }}</AppButton>
      </template>
      <div v-else role="status" class="result">
        <CircleCheck v-if="state.phase === 'success'" aria-hidden="true" />
        <Monitor v-else-if="state.phase === 'waiting' || state.phase === 'signingOut'" aria-hidden="true" />
        <TriangleAlert v-else aria-hidden="true" />
        <p>{{ state.phase === 'failed' && state.detail ? $t('windowsLogin.errors.' + state.detail) : state.detail || $t('windowsLogin.' + state.phase + 'Hint') }}</p>
      </div>
    </div>
    <template #actions>
      <AppButton v-if="state?.phase === 'signingOut'" data-login-focus @click="closeWindowsLogin()">{{ $t('windowsLogin.stopWaiting') }}</AppButton>
      <AppButton v-else-if="state?.phase === 'logoutIncomplete'" data-login-focus @click="closeWindowsLogin()">{{ $t('app.close') }}</AppButton>
      <AppButton v-else-if="state?.phase === 'waiting'" data-login-focus @click="closeWindowsLogin()">{{ $t('windowsLogin.cancel') }}</AppButton>
      <AppButton v-else-if="state?.phase === 'success'" variant="primary" data-login-focus @click="closeWindowsLogin()">{{ $t('windowsLogin.continue') }}</AppButton>
      <template v-else>
        <AppButton variant="ghost" @click="closeWindowsLogin()">{{ $t('app.close') }}</AppButton>
        <AppButton v-if="state && state.phase !== 'choose'" variant="primary" data-login-focus @click="retryWindowsLogin()">{{ $t('windowsLogin.retry') }}</AppButton>
      </template>
    </template>
  </AppDialog>
</template>

<style scoped>
.windows-login {
  display: grid;
  gap: var(--space-4);
  overflow-wrap: anywhere;
}

.brand, .result {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.brand { font-weight: 700; }
.windows-login p { margin: 0; color: var(--color-text-secondary); }
.result { align-items: flex-start; }
.result > svg { flex: none; color: var(--color-accent); }

.regions {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-2);
}

.regions strong { grid-column: 1 / -1; }
</style>
