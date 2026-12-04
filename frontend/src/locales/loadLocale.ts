import { normalizeLocale } from '../i18n/locale-preference.js'

interface LocaleMessageTree {
  [key: string]: string | LocaleMessageTree
}
type SupportedLocale = 'zh' | 'en' | 'ru'

const LOADERS: Record<SupportedLocale, () => Promise<{ default: LocaleMessageTree }>> = {
  zh: () => import('virtual:locale-bundle/zh'),
  en: () => import('virtual:locale-bundle/en'),
  ru: () => import('virtual:locale-bundle/ru'),
}

const cache = new Map<SupportedLocale, LocaleMessageTree>()
const pending = new Map<SupportedLocale, Promise<LocaleMessageTree>>()

export function loadLocaleMessages(locale: string): Promise<LocaleMessageTree> {
  const normalized = normalizeLocale(locale) as SupportedLocale
  const hit = cache.get(normalized)
  if (hit) return Promise.resolve(hit)
  const inflight = pending.get(normalized)
  if (inflight) return inflight
  const request = LOADERS[normalized]()
    .then(mod => {
      cache.set(normalized, mod.default)
      pending.delete(normalized)
      return mod.default
    })
    .catch(error => {
      pending.delete(normalized)
      throw error
    })
  pending.set(normalized, request)
  return request
}
