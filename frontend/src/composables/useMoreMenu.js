import { computed, getCurrentInstance, inject } from 'vue'
import { Cpu, Download, FileText, Heart, History, Mail } from 'lucide-vue-next'
import { isAndroidApp } from './usePlatformBridge.js'
import { FEEDBACK_KEY } from '../shared/feedback.js'
import { ONBOARDING_KEY } from '../shared/onboarding.js'
import { ANDROID_UPDATE_KEY } from '../shared/androidUpdate.js'
import { normalizeLocale, persistLocale } from '../i18n/locale-preference.js'
import { loadLocaleMessages } from '../locales/loadLocale.js'

export const LANGUAGES = Object.freeze([
  { value: 'zh', label: '中文' },
  { value: 'en', label: 'English' },
  { value: 'ru', label: 'Русский' },
])

export function useMoreMenu() {
  const onboarding = inject(ONBOARDING_KEY, null)
  const openFeedback = inject(FEEDBACK_KEY, null)
  const androidUpdate = inject(ANDROID_UPDATE_KEY, null)
  const instance = getCurrentInstance()

  let localeChangeGen = 0

  function setLocale(value) {
    const locale = normalizeLocale(value)
    const i18n = instance.proxy.$i18n
    const gen = ++localeChangeGen
    const canLoad = typeof i18n.setLocaleMessage === 'function' && Array.isArray(i18n.availableLocales)
    if (!canLoad || i18n.availableLocales.includes(locale)) {
      persistLocale(locale)
      i18n.locale = locale
      return
    }
    return loadLocaleMessages(locale).then(bundle => {
      i18n.setLocaleMessage(locale, bundle)
      if (gen === localeChangeGen) {
        persistLocale(locale)
        i18n.locale = locale
      }
    }).catch(() => {})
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
  return { setLocale, aboutLinks, openGuide, openFeedback, openAndroidUpdate }
}
