declare module 'virtual:locale-bundle/urls' {
  interface LocaleMessageTree {
    [key: string]: string | LocaleMessageTree
  }
  type SupportedLocaleCode = 'zh' | 'en' | 'ru'
  export const LOCALE_URLS: Readonly<Record<SupportedLocaleCode, string>>
  export const INLINE_LOCALES: Readonly<Record<SupportedLocaleCode, () => LocaleMessageTree>> | null
}
