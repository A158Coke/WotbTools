<script setup lang="ts">
import { onMounted, ref } from 'vue'
import AppButton from './AppButton.vue'
import { verifiedWindowsDownload } from '../platform/windowsDownload.js'

defineProps({ page: Boolean })
const loading = ref(true)
const release = ref<Awaited<ReturnType<typeof verifiedWindowsDownload>>>(null)
onMounted(async () => {
  try {
    if (location.protocol !== 'https:') return
    const options = { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5000) } as const
    const config = await fetch('/windows-trust.json', options)
    if (!config.ok) return
    const trust = await config.json()
    if (trust?.enabled !== true || !['preview', 'stable'].includes(trust.channel)) return
    const response = await fetch('https://assets.wotbtools.com/windows/' + trust.channel + '/x64/download.json', options)
    if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
      release.value = await verifiedWindowsDownload(await response.json(), trust)
    }
  } catch {
    // Keep the entry closed when publication metadata is unavailable.
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <main v-if="page" class="windows-download">
    <h1>{{ $t('windowsDownload') }}</h1>
    <template v-if="release">
      <p>WoTBTools {{ release.version }} · x64 · {{ release.minimumOs }}</p>
      <p>{{ $t(release.preview ? 'windowsPreviewNotice' : 'windowsSigningNotice') }}</p>
      <p>{{ release.publisher }} · SHA-256 <code>{{ release.pin }}</code></p>
      <p>{{ release.file }} · {{ release.size.toLocaleString() }} B</p>
      <p>SHA-256 <code>{{ release.sha256 }}</code></p>
      <p v-if="release.share">{{ release.url }}</p>
      <AppButton :href="release.url" variant="primary">{{ release.share ? $t('windowsShare') : release.file }}</AppButton>
    </template>
    <p v-else-if="!loading">{{ $t('windowsUnavailable') }}</p>
    <p><a href="/">WoTBTools</a></p>
  </main>
  <AppButton v-else-if="release" href="/download/windows" data-testid="home-windows">{{ $t(release.preview ? 'windowsPreview' : 'windowsDownload') }}</AppButton>
</template>

<style scoped>
.windows-download { max-width: 44rem; margin: 0 auto; padding: 2rem; overflow-wrap: anywhere; }
</style>
