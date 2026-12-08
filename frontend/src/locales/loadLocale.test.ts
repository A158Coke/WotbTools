// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { loadLocaleMessages } from './loadLocale.js'
import { messages } from './messages.js'

describe('on-demand locale bundle loader', () => {
  it.each(['zh', 'en', 'ru'] as const)('produces the exact merged message tree for %s', async locale => {
    const loaded = await loadLocaleMessages(locale)
    expect(loaded).toEqual(messages[locale])
  })

  it('normalizes locale tags and caches resolved bundles', async () => {
    const first = await loadLocaleMessages('en-US')
    const second = await loadLocaleMessages('en')
    expect(second).toBe(first)
    expect(await loadLocaleMessages('fr')).toBe(await loadLocaleMessages('zh'))
  })
})

describe('fetch-backed locale asset loader and retry recovery', () => {
  beforeEach(() => {
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.doUnmock('virtual:locale-bundle/urls')
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    sessionStorage.clear()
    vi.resetModules()
  })

  async function importFetchBackedLoader(urls?: { zh: string; en: string; ru: string }) {
    vi.resetModules()
    vi.doMock('virtual:locale-bundle/urls', () => ({
      LOCALE_URLS: urls ?? {
        zh: '/assets/locale-zh-fixture.json',
        en: '/assets/locale-en-fixture.json',
        ru: '/assets/locale-ru-fixture.json',
      },
      INLINE_LOCALES: null,
    }))
    return import('./loadLocale.js')
  }

  it('retries via fetch with cache reload after a network failure without poisoning the cache', async () => {
    const { loadLocaleMessages: loadFresh } = await importFetchBackedLoader()
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ nav: { home: 'Home' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(loadFresh('en')).rejects.toThrow('Failed to fetch')
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/assets/locale-en-fixture.json', undefined)

    const recovered = await loadFresh('en')
    expect(recovered).toEqual({ nav: { home: 'Home' } })
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/assets/locale-en-fixture.json', { cache: 'reload' })

    // Subsequent loads hit the in-memory cache without re-fetching.
    expect(await loadFresh('en-US')).toBe(recovered)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('rejects non-OK responses and malformed JSON payloads, allowing subsequent retry to succeed', async () => {
    const { loadLocaleMessages: loadFresh } = await importFetchBackedLoader()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(['not', 'a', 'tree']), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ nav: { home: 'Главная' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(loadFresh('ru')).rejects.toThrow('HTTP 503')
    await expect(loadFresh('ru')).rejects.toThrow('Invalid locale bundle payload')
    await expect(loadFresh('ru')).resolves.toEqual({ nav: { home: 'Главная' } })
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/assets/locale-ru-fixture.json', undefined)
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/assets/locale-ru-fixture.json', { cache: 'reload' })
    expect(fetchMock).toHaveBeenNthCalledWith(3, '/assets/locale-ru-fixture.json', { cache: 'reload' })
  })

  it('deduplicates concurrent in-flight fetches for the same locale', async () => {
    const { loadLocaleMessages: loadFresh } = await importFetchBackedLoader()
    let release!: (response: Response) => void
    const fetchMock = vi.fn(() => new Promise<Response>(resolve => { release = resolve }))
    vi.stubGlobal('fetch', fetchMock)

    const first = loadFresh('en')
    const second = loadFresh('en-GB')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    release(new Response(JSON.stringify({ nav: { home: 'Home' } }), { status: 200 }))
    const [a, b] = await Promise.all([first, second])
    expect(a).toBe(b)
  })

  it('throws a recoverable stale-asset error on same-origin /assets/ 404 without reloading directly, and delegates guarded/explicit reload to recoverStaleLocaleAsset', async () => {
    const reloadSpy = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    const { loadLocaleMessages: loadFresh, recoverStaleLocaleAsset } = await importFetchBackedLoader()
    const fetchMock = vi.fn(async () => new Response('Not Found', { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)

    const error = await loadFresh('en').catch(err => err)
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('StaleLocaleAssetError')
    // Loader itself must never reload before the caller verifies latest-wins state.
    expect(reloadSpy).not.toHaveBeenCalled()

    // 1. Caller invokes guarded recovery -> reloads once and writes cooldown key.
    expect(recoverStaleLocaleAsset(error)).toBe(true)
    expect(reloadSpy).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem('wotb-module-reload')).toBeTruthy()

    // 2. Within the 60s cooldown window, guarded recovery is suppressed to prevent reload loops.
    expect(recoverStaleLocaleAsset(error)).toBe(false)
    expect(reloadSpy).toHaveBeenCalledTimes(1)

    // 3. Explicit user retry still reloads to escape the obsolete build.
    expect(recoverStaleLocaleAsset(error, { explicit: true })).toBe(true)
    expect(reloadSpy).toHaveBeenCalledTimes(2)
  })

  it('never marks network failures, 5xx responses, or non-/assets/ 404s as stale-asset reloads', async () => {
    const reloadSpy = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    const { loadLocaleMessages: loadFresh, recoverStaleLocaleAsset } = await importFetchBackedLoader({
      zh: '/@wotb-locale/zh.json',
      en: '/@wotb-locale/en.json',
      ru: 'https://cdn.example.invalid/assets/locale-ru.json',
    })
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response('Server Error', { status: 503 }))
      .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
      .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)

    for (const [locale, pattern] of [
      ['en', /Failed to fetch/],
      ['en', /HTTP 503/],
      ['en', /HTTP 404/],
      ['ru', /HTTP 404/],
    ] as const) {
      const error = await loadFresh(locale).catch(err => err)
      expect(error).toBeInstanceOf(Error)
      expect(error.message).toMatch(pattern)
      expect(recoverStaleLocaleAsset(error)).toBe(false)
      expect(recoverStaleLocaleAsset(error, { explicit: true })).toBe(false)
    }
    expect(reloadSpy).not.toHaveBeenCalled()
  })

  it('does not reload when a superseded locale switch resolves with a late stale 404, while reloading for the active switch and explicit retry', async () => {
    localStorage.clear()
    const reloadSpy = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    await importFetchBackedLoader()
    let finishEnFetch!: (response: Response) => void
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>(resolve => { finishEnFetch = resolve }))
      .mockResolvedValue(new Response('Not Found', { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)

    const { useMoreMenu } = await import('../composables/useMoreMenu.js')
    const i18n = createI18n({
      locale: 'zh',
      fallbackLocale: 'en',
      messages: { zh: { nav: { home: '首页' } } },
    })
    let menu!: ReturnType<typeof useMoreMenu>
    const Host = defineComponent({
      setup() { menu = useMoreMenu(); return () => null },
    })
    const wrapper = mount(Host, { global: { plugins: [i18n] } })

    // 1. User clicks unloaded English, then immediately switches back to already-loaded Chinese.
    const lateEnglish = menu.setLocale('en')
    menu.setLocale('zh')
    expect(i18n.global.locale).toBe('zh')
    expect(localStorage.getItem('wotb-lang')).toBe('zh')

    // Late 404 from the superseded English request must NOT reload or surface an error.
    finishEnFetch(new Response('Not Found', { status: 404 }))
    await lateEnglish
    expect(reloadSpy).not.toHaveBeenCalled()
    expect(menu.failedLocale.value).toBeNull()
    expect(i18n.global.locale).toBe('zh')

    // 2. Active English switch hitting a stale 404 triggers guarded once-per-cooldown reload.
    await menu.setLocale('en')
    expect(reloadSpy).toHaveBeenCalledTimes(1)
    expect(menu.failedLocale.value).toBe('en')
    expect(i18n.global.locale).toBe('zh')
    expect(localStorage.getItem('wotb-lang')).toBe('zh')

    // 3. Within cooldown, another switch does not loop-reload, while explicit retry reloads.
    await menu.setLocale('en')
    expect(reloadSpy).toHaveBeenCalledTimes(1)
    await menu.retryLocale()
    expect(reloadSpy).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
})

describe('useMoreMenu async locale switching', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.doUnmock('./loadLocale.js')
    vi.resetModules()
  })

  it('shares latest-wins ordering across separate MorePanel and MorePage instances sharing one i18n instance', async () => {
    vi.resetModules()
    const pending: Record<string, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }> = {}
    const loadMock = vi.fn((locale: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
      pending[locale] = { resolve, reject }
    }))
    vi.doMock('./loadLocale.js', () => ({ loadLocaleMessages: loadMock, recoverStaleLocaleAsset: vi.fn(() => false) }))
    const { useMoreMenu } = await import('../composables/useMoreMenu.js')
    const i18n = createI18n({
      locale: 'zh',
      fallbackLocale: 'en',
      messages: { zh: { nav: { home: '首页' } } },
    })

    let panelMenu!: ReturnType<typeof useMoreMenu>
    let pageMenu!: ReturnType<typeof useMoreMenu>
    const PanelEntry = defineComponent({
      setup() { panelMenu = useMoreMenu(); return () => null },
    })
    const PageEntry = defineComponent({
      setup() { pageMenu = useMoreMenu(); return () => null },
    })
    const Host = defineComponent({
      render: () => h('div', [h(PanelEntry), h(PageEntry)]),
    })
    const wrapper = mount(Host, { global: { plugins: [i18n] } })

    // Entry A (MorePanel) requests en, then Entry B (MorePage) requests ru before en settles.
    const firstSwitch = panelMenu.setLocale('en')
    const secondSwitch = pageMenu.setLocale('ru')
    expect(loadMock).toHaveBeenCalledTimes(2)
    expect(i18n.global.locale).toBe('zh')

    pending.ru.resolve({ nav: { home: 'Главная' } })
    await secondSwitch
    expect(i18n.global.locale).toBe('ru')
    expect(localStorage.getItem('wotb-lang')).toBe('ru')
    expect(panelMenu.failedLocale.value).toBeNull()

    // Late resolution from Entry A must not overwrite the newer ru selection or preference.
    pending.en.resolve({ nav: { home: 'Home' } })
    await firstSwitch
    expect(i18n.global.locale).toBe('ru')
    expect(localStorage.getItem('wotb-lang')).toBe('ru')
    expect(i18n.global.availableLocales).toContain('en')

    // Switching to already-registered en is now synchronous.
    panelMenu.setLocale('en')
    expect(i18n.global.locale).toBe('en')
    expect(localStorage.getItem('wotb-lang')).toBe('en')
    wrapper.unmount()
  })

  it('keeps stale failed switches silent, preserves locale/storage on latest failure, and succeeds on retry', async () => {
    vi.resetModules()
    const calls: Array<{ locale: string; resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }> = []
    const loadMock = vi.fn((locale: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
      calls.push({ locale, resolve, reject })
    }))
    vi.doMock('./loadLocale.js', () => ({ loadLocaleMessages: loadMock, recoverStaleLocaleAsset: vi.fn(() => false) }))
    const { useMoreMenu } = await import('../composables/useMoreMenu.js')
    const i18n = createI18n({
      locale: 'zh',
      fallbackLocale: 'en',
      messages: { zh: { more: { languageLoadFailed: '加载失败', retry: '重试' } } },
    })

    let panelMenu!: ReturnType<typeof useMoreMenu>
    let pageMenu!: ReturnType<typeof useMoreMenu>
    const Host = defineComponent({
      setup() {
        panelMenu = useMoreMenu()
        pageMenu = useMoreMenu()
        return () => null
      },
    })
    const wrapper = mount(Host, { global: { plugins: [i18n] } })

    // 1. Stale request fails after a newer switch succeeds -> must NOT surface an error banner.
    const staleSwitch = panelMenu.setLocale('en')
    const newerSwitch = pageMenu.setLocale('ru')
    calls[1].resolve({ more: { languageLoadFailed: 'Ошибка', retry: 'Повторить' } })
    await newerSwitch
    calls[0].reject(new Error('stale network timeout'))
    await staleSwitch
    expect(i18n.global.locale).toBe('ru')
    expect(localStorage.getItem('wotb-lang')).toBe('ru')
    expect(panelMenu.failedLocale.value).toBeNull()
    expect(pageMenu.failedLocale.value).toBeNull()

    // 2. Latest request fails -> keep current locale & storage unchanged, expose retryable error.
    const failedSwitch = pageMenu.setLocale('en')
    calls[2].reject(new Error('offline'))
    await failedSwitch
    expect(i18n.global.locale).toBe('ru')
    expect(localStorage.getItem('wotb-lang')).toBe('ru')
    expect(pageMenu.failedLocale.value).toBe('en')
    expect(panelMenu.failedLocale.value).toBe('en')

    // 3. Retry succeeds -> clears error, persists preference, and switches to en.
    const retryPromise = pageMenu.retryLocale()
    calls[3].resolve({ more: { languageLoadFailed: 'Failed', retry: 'Retry' } })
    await retryPromise
    expect(pageMenu.failedLocale.value).toBeNull()
    expect(i18n.global.locale).toBe('en')
    expect(localStorage.getItem('wotb-lang')).toBe('en')
    wrapper.unmount()
  })

  it('renders a retryable alert in MorePanel when loading an unloaded locale fails and switches after clicking retry', async () => {
    vi.resetModules()
    let shouldFail = true
    const loadMock = vi.fn(async (locale: string) => {
      if (shouldFail) throw new Error('network error')
      return messages[locale as keyof typeof messages]
    })
    vi.doMock('./loadLocale.js', () => ({ loadLocaleMessages: loadMock, recoverStaleLocaleAsset: vi.fn(() => false) }))
    const { default: MorePanel } = await import('../app/MorePanel.vue')
    const { DIALOG_INLINE_KEY } = await import('../shared/dialog.js')
    const i18n = createI18n({
      locale: 'zh',
      fallbackLocale: 'en',
      messages: { zh: messages.zh },
    })
    const wrapper = mount(MorePanel, {
      props: { open: true, id: 'more-panel-test' },
      global: {
        plugins: [i18n],
        provide: { [DIALOG_INLINE_KEY as symbol]: true },
      },
    })

    await wrapper.get('[data-testid="more-panel-language"] [data-value="en"]').trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="more-language-error"]').exists()).toBe(true)
    })
    expect(i18n.global.locale).toBe('zh')
    expect(localStorage.getItem('wotb-lang')).toBeNull()

    shouldFail = false
    await wrapper.get('[data-testid="more-language-retry"]').trigger('click')
    await vi.waitFor(() => {
      expect(i18n.global.locale).toBe('en')
    })
    expect(loadMock).toHaveBeenLastCalledWith('en')
    expect(localStorage.getItem('wotb-lang')).toBe('en')
    expect(wrapper.find('[data-testid="more-language-error"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
