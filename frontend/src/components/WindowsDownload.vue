<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import AppButton from './AppButton.vue'
import { verifiedWindowsDownload } from '../platform/windowsDownload.js'
import { copyText } from '../utils/clipboard.js'

const state = ref<'loading' | 'ready' | 'unavailable' | 'error'>('loading')
const release = ref<ReturnType<typeof verifiedWindowsDownload>>(null)
const copyFeedback = ref<'windowsCopied' | 'windowsCopyFailed'>()
let activeRequest: AbortController | undefined

async function loadRelease() {
  if (activeRequest) return
  release.value = null
  copyFeedback.value = undefined
  if (location.protocol !== 'https:') {
    state.value = 'unavailable'
    return
  }

  const controller = new AbortController()
  activeRequest = controller
  state.value = 'loading'
  const timeout = setTimeout(() => controller.abort(), 5000)
  const options = { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal } as const

  try {
    const config = await fetch('/windows-trust.json', options)
    if (!config.ok) throw new Error('Windows trust request failed')
    const trust = await config.json()
    if (activeRequest !== controller) return
    if (trust?.enabled === false) {
      state.value = 'unavailable'
      return
    }
    if (trust?.enabled !== true || !['preview', 'stable'].includes(trust.channel)) {
      throw new Error('Unexpected Windows trust record')
    }

    const response = await fetch('https://assets.wotbtools.com/windows/' + trust.channel + '/x64/download.json', options)
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      throw new Error('Windows metadata request failed')
    }
    const verified = verifiedWindowsDownload(await response.json(), trust)
    if (activeRequest !== controller || controller.signal.aborted) return
    release.value = verified
    state.value = verified ? 'ready' : 'unavailable'
  } catch {
    if (activeRequest === controller) state.value = 'error'
  } finally {
    clearTimeout(timeout)
    if (activeRequest === controller) {
      if (controller.signal.aborted) state.value = 'error'
      activeRequest = undefined
    }
  }
}

async function copyDigest(value: string) {
  copyFeedback.value = undefined
  copyFeedback.value = await copyText(value) ? 'windowsCopied' : 'windowsCopyFailed'
}

onMounted(loadRelease)
onBeforeUnmount(() => {
  activeRequest?.abort()
  activeRequest = undefined
})
</script>

<template>
  <main class="windows-download layout-content">
    <section class="windows-download-card">
      <h1>{{ $t(release?.preview ? 'windowsPreview' : 'windowsDownload') }}</h1>
      <template v-if="state === 'ready' && release">
        <p>WoTBTools {{ release.version }} · x64 · {{ release.minimumOs }}</p>
        <AppButton class="windows-download-action" :href="release.url" variant="primary">
          {{ $t(release.share ? 'windowsShare' : 'windowsInstaller') }}
        </AppButton>
        <p>{{ $t(release.preview ? 'windowsPreviewNotice' : 'windowsSigningNotice') }}</p>

        <details class="windows-verification">
          <summary>{{ $t('windowsVerification') }}</summary>
          <p>{{ $t(release.preview ? 'windowsPreviewInstall' : 'windowsStableInstall') }}</p>
          <dl class="windows-release-fields">
            <div>
              <dt>{{ $t('windowsFile') }}</dt>
              <dd>{{ release.file }} · {{ $n(release.size) }} B</dd>
            </div>
            <div>
              <dt>{{ $t('windowsPublisher') }}</dt>
              <dd>{{ release.publisher }}</dd>
            </div>
            <div>
              <dt id="windows-package-digest">{{ $t('windowsPackageDigest') }}</dt>
              <dd>
                <code>{{ release.sha256 }}</code>
                <AppButton size="sm" aria-describedby="windows-package-digest" @click="copyDigest(release.sha256)">
                  {{ $t('windowsCopy') }}
                </AppButton>
              </dd>
            </div>
            <div>
              <dt id="windows-certificate-digest">{{ $t('windowsCertificateDigest') }}</dt>
              <dd>
                <code>{{ release.pin }}</code>
                <AppButton size="sm" aria-describedby="windows-certificate-digest" @click="copyDigest(release.pin)">
                  {{ $t('windowsCopy') }}
                </AppButton>
              </dd>
            </div>
          </dl>
          <p role="status">{{ copyFeedback ? $t(copyFeedback) : '' }}</p>
        </details>
      </template>
      <p v-else role="status">
        {{ $t(state === 'loading' ? 'windowsLoading' : state === 'error' ? 'windowsError' : 'windowsUnavailable') }}
      </p>
      <AppButton v-if="state === 'error'" @click="loadRelease">{{ $t('windowsRetry') }}</AppButton>
    </section>
  </main>
</template>

<style scoped>
.windows-download {
  max-inline-size: 48rem;
  margin-inline: auto;
  padding: var(--space-4);
}

.windows-download-card {
  display: grid;
  justify-items: start;
  gap: var(--space-4);
  padding: clamp(var(--space-4), 4vw, var(--space-8));
  color: var(--color-text-primary);
  background: var(--color-card);
  border: 1px solid var(--color-card-border);
  border-radius: var(--radius-lg);
}

.windows-download-card h1 { font: var(--type-h1); }

.windows-download-card h1,
.windows-download-card p,
.windows-release-fields,
.windows-release-fields dd {
  margin: 0;
}

.windows-verification {
  inline-size: 100%;
  min-inline-size: 0;
  padding-block-start: var(--space-4);
  border-block-start: 1px solid var(--color-border-subtle);
}

.windows-verification summary {
  align-content: center;
  min-block-size: var(--control-h-sm);
  cursor: pointer;
}

.windows-verification > p,
.windows-release-fields {
  margin-block-start: var(--space-3);
}

.windows-release-fields {
  display: grid;
  gap: var(--space-3);
}

.windows-release-fields dt {
  font-weight: 600;
}

.windows-release-fields dd {
  overflow-wrap: anywhere;
  user-select: text;
}

.windows-release-fields code { display: block; }

.windows-release-fields button {
  margin-block-start: var(--space-1);
}

@media (width < 768px) {
  .windows-download-action {
    justify-self: stretch;
  }
}
</style>
