<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue'
import { useRoute } from 'vue-router'
import { isAndroidApp } from '../composables/usePlatformBridge.js'
import AppButton from './AppButton.vue'
import AndroidDownloadPage from './AndroidDownloadPage.vue'

declare global {
  interface Window { readonly wotbOpenDownloads?: () => Promise<void> }
}
const openDownloads = window.wotbOpenDownloads
const WindowsDownload = defineAsyncComponent(() => import('./WindowsDownload.vue'))
const route = useRoute()
const native = isAndroidApp()
const windows = computed(() => !native && route.path.replace(/\/$/, '') === '/download/windows')
</script>

<template>
  <div class="download-page">
    <nav v-if="!native" class="platforms" :aria-label="$t('downloadsTitle')">
      <RouterLink to="/download/android" :aria-current="!windows ? 'page' : undefined">Android</RouterLink>
      <RouterLink to="/download/windows" :aria-current="windows ? 'page' : undefined">Windows</RouterLink>
    </nav>
    <section v-if="openDownloads" class="download-fallback layout-content">
      <h1>{{ $t('downloadsTitle') }}</h1>
      <AppButton variant="primary" @click="openDownloads()">{{ $t('openOfficialDownloads') }}</AppButton>
    </section>
    <WindowsDownload v-else-if="windows" />
    <AndroidDownloadPage v-else />
  </div>
</template>

<style scoped>
.download-page {
  --download-content-max: 48rem;
}
.download-fallback {
  max-inline-size: var(--download-content-max, 48rem);
}
.platforms {
  display: flex;
  gap: var(--space-2);
  justify-content: center;
  padding: var(--space-4) var(--gutter);
}
.platforms a {
  display: inline-flex;
  align-items: center;
  min-height: var(--hit-min-comfortable);
  padding-inline: var(--space-6);
  border: 1px solid var(--color-card-border);
  border-radius: var(--radius-lg);
  color: var(--color-text-primary);
  font: var(--type-body);
  text-decoration: none;
}
.platforms a[aria-current="page"] {
  border-color: var(--color-accent);
  background: var(--color-surface-2);
  font-weight: 700;
}
</style>
