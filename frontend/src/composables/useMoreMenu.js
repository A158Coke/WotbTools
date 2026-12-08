import { computed, getCurrentInstance, inject, readonly, ref } from 'vue'
import { Cpu, Download, FileText, Heart, History, Mail } from 'lucide-vue-next'
import { isAndroidApp } from './usePlatformBridge.js'
import { FEEDBACK_KEY } from '../shared/feedback.js'
import { ONBOARDING_KEY } from '../shared/onboarding.js'
import { ANDROID_UPDATE_KEY } from '../shared/androidUpdate.js'
import { normalizeLocale, persistLocale } from '../i18n/locale-preference.js'
import { loadLocaleMessages, recoverStaleLocaleAsset } from '../locales/loadLocale.js'

export const LANGUAGES = Object.freeze([
  { value: 'zh', label: '中文' },
  { value: 'en', label: 'English' },
  { value: 'ru', label: 'Русский' },
])

// 按 i18n 实例共享语言切换序号与错误状态，避免桌面 MorePanel 与移动 MorePage 交错切换时旧请求覆盖新选择。
const localeStates = new WeakMap()

function getLocaleState(i18n) {
  let state = localeStates.get(i18n)
  if (!state) {
    state = { gen: 0, failedLocale: ref(null) }
    localeStates.set(i18n, state)
  }
  return state
}

function resolveLocaleScopeKey(instance) {
  return instance?.appContext?.config?.globalProperties?.$i18n
    ?? instance?.proxy?.$i18n
    ?? instance?.appContext?.app
}

export function useMoreMenu() {
  const onboarding = inject(ONBOARDING_KEY, null)
  const openFeedback = inject(FEEDBACK_KEY, null)
  const androidUpdate = inject(ANDROID_UPDATE_KEY, null)
  const instance = getCurrentInstance()
  const localeState = getLocaleState(resolveLocaleScopeKey(instance))

  function setLocale(value, { explicitReload = false } = {}) {
    const i18n = instance.proxy.$i18n
    const locale = normalizeLocale(value)
    const gen = ++localeState.gen
    localeState.failedLocale.value = null
    const canLoad = typeof i18n.setLocaleMessage === 'function' && Array.isArray(i18n.availableLocales)
    if (!canLoad || i18n.availableLocales.includes(locale)) {
      persistLocale(locale)
      i18n.locale = locale
      return
    }
    return loadLocaleMessages(locale).then(bundle => {
      i18n.setLocaleMessage(locale, bundle)
      if (gen === localeState.gen) {
        localeState.failedLocale.value = null
        persistLocale(locale)
        i18n.locale = locale
      }
    }).catch(error => {
      // 保留当前语言与持久化偏好；仅最新一次请求失败时展示可重试提示并按需恢复过期资产，过时请求失败（含晚到 404）静默丢弃。
      if (gen !== localeState.gen) return
      localeState.failedLocale.value = locale
      recoverStaleLocaleAsset(error, { explicit: explicitReload })
    })
  }

  function retryLocale() {
    const target = localeState.failedLocale.value
    if (!target) return
    return setLocale(target, { explicitReload: true })
  }

  const aboutLinks = computed(() => [
    { view: 'history', labelKey: 'history.btn', icon: History },
    { view: 'technical-evolution', labelKey: 'technicalEvolution.btn', icon: Cpu },
    { view: 'rating-docs', labelKey: 'more.ratingDocs', icon: FileText },
    { view: 'contact', labelKey: 'contact.nav', icon: Mail },
    { view: 'sponsor', labelKey: 'more.sponsor', icon: Heart },
    !isAndroidApp() && { view: 'android', labelKey: 'downloadsTitle', icon: Download },
  ].filter(Boolean))

  const openGuide = computed(() => onboarding ? () => onboarding.openDirectory() : null)
  const openAndroidUpdate = computed(() => androidUpdate?.supported.value ? opener => androidUpdate.open(opener) : null)
  return {
    setLocale,
    retryLocale,
    failedLocale: readonly(localeState.failedLocale),
    aboutLinks,
    openGuide,
    openFeedback,
    openAndroidUpdate,
  }
}
