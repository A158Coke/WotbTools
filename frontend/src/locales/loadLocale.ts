import { INLINE_LOCALES, LOCALE_URLS } from 'virtual:locale-bundle/urls'
import { normalizeLocale } from '../i18n/locale-preference.js'

interface LocaleMessageTree {
  [key: string]: string | LocaleMessageTree
}
type SupportedLocale = 'zh' | 'en' | 'ru'

const cache = new Map<SupportedLocale, LocaleMessageTree>()
const pending = new Map<SupportedLocale, Promise<LocaleMessageTree>>()
const failedOnce = new Set<SupportedLocale>()

function isMessageTree(value: unknown): value is LocaleMessageTree {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function fetchLocaleBundle(locale: SupportedLocale): Promise<LocaleMessageTree> {
  // 通过静态 JSON 资产的 fetch() 加载语种，避免旧版 WebKit 将模块网络失败缓存进 ES Module Map（Bug 319492）。
  const url = LOCALE_URLS[locale]
  const init: RequestInit | undefined = failedOnce.has(locale) ? { cache: 'reload' } : undefined
  const response = await fetch(url, init)
  if (!response.ok) {
    throw new Error(`Failed to load locale bundle "${locale}" (HTTP ${response.status})`)
  }
  const parsed: unknown = await response.json()
  if (!isMessageTree(parsed)) {
    throw new Error(`Invalid locale bundle payload for "${locale}"`)
  }
  return parsed
}

export function loadLocaleMessages(locale: string): Promise<LocaleMessageTree> {
  const normalized = normalizeLocale(locale) as SupportedLocale
  const hit = cache.get(normalized)
  if (hit) return Promise.resolve(hit)
  const inflight = pending.get(normalized)
  if (inflight) return inflight

  const inlineLoader = INLINE_LOCALES?.[normalized]
  const request = (inlineLoader
    ? Promise.resolve().then(inlineLoader)
    : fetchLocaleBundle(normalized)
  ).then(bundle => {
    cache.set(normalized, bundle)
    failedOnce.delete(normalized)
    pending.delete(normalized)
    return bundle
  }).catch(error => {
    failedOnce.add(normalized)
    pending.delete(normalized)
    throw error
  })
  pending.set(normalized, request)
  return request
}
