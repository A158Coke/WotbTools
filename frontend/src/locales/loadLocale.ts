import { INLINE_LOCALES, LOCALE_URLS } from 'virtual:locale-bundle/urls'
import { normalizeLocale } from '../i18n/locale-preference.js'
import { sameOriginAssetUrl } from '../platform/preloadRecovery.js'
import { tryReloadForFreshBundle } from '../utils/lazyModule.js'

interface LocaleMessageTree {
  [key: string]: string | LocaleMessageTree
}
type SupportedLocale = 'zh' | 'en' | 'ru'

interface StaleLocaleRecoveryOptions {
  explicit?: boolean
}

class StaleLocaleAssetError extends Error {
  readonly locale: SupportedLocale
  readonly url: string

  constructor(locale: SupportedLocale, url: string) {
    super(`Stale locale bundle "${locale}" (HTTP 404)`)
    this.name = 'StaleLocaleAssetError'
    this.locale = locale
    this.url = url
  }
}

const cache = new Map<SupportedLocale, LocaleMessageTree>()
const pending = new Map<SupportedLocale, Promise<LocaleMessageTree>>()
const failedOnce = new Set<SupportedLocale>()

function isMessageTree(value: unknown): value is LocaleMessageTree {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 仅对已确认过期的同源 `/assets/*.json` 404 错误执行受守护的一次性刷新恢复。
 * 由调用方在确认该请求仍代表当前有效目标后调用（如 `useMoreMenu` 校验 `gen === localeState.gen` 后，或 `main.js` 启动失败路径），
 * 避免晚到的过时语言切换请求触发整页刷新。
 */
export function recoverStaleLocaleAsset(
  error: unknown,
  { explicit = false }: StaleLocaleRecoveryOptions = {},
): boolean {
  if (!(error instanceof StaleLocaleAssetError) || typeof window === 'undefined') return false
  return tryReloadForFreshBundle(
    undefined,
    window,
    explicit ? { explicit: true } : { requirePersistentGuard: true },
  )
}

async function fetchLocaleBundle(locale: SupportedLocale): Promise<LocaleMessageTree> {
  // 通过静态 JSON 资产的 fetch() 加载语种，避免旧版 WebKit 将模块网络失败缓存进 ES Module Map（Bug 319492）。
  const url = LOCALE_URLS[locale]
  const init: RequestInit | undefined = failedOnce.has(locale) ? { cache: 'reload' } : undefined
  const response = await fetch(url, init)
  if (!response.ok) {
    const resolvedUrl = response.url || url
    if (response.status === 404 && typeof window !== 'undefined' && sameOriginAssetUrl(resolvedUrl, window)) {
      throw new StaleLocaleAssetError(locale, resolvedUrl)
    }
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
