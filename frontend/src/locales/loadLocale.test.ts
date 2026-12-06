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
    vi.doMock('./loadLocale.js', () => ({ loadLocaleMessages: loadMock }))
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
    vi.doMock('./loadLocale.js', () => ({ loadLocaleMessages: loadMock }))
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
    vi.doMock('./loadLocale.js', () => ({ loadLocaleMessages: loadMock }))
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
    expect(localStorage.getItem('wotb-lang')).toBe('en')
    expect(wrapper.find('[data-testid="more-language-error"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
