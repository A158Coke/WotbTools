// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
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

  it('loads an unloaded locale on demand and applies latest-wins ordering', async () => {
    vi.resetModules()
    const pending: Record<string, { resolve: (value: Record<string, unknown>) => void }> = {}
    const loadMock = vi.fn((locale: string) => new Promise<Record<string, unknown>>(resolve => {
      pending[locale] = { resolve }
    }))
    vi.doMock('./loadLocale.js', () => ({ loadLocaleMessages: loadMock }))
    const { useMoreMenu } = await import('../composables/useMoreMenu.js')
    const i18n = createI18n({
      locale: 'zh',
      fallbackLocale: 'en',
      messages: { zh: { nav: { home: '首页' } } },
    })
    let menu!: ReturnType<typeof useMoreMenu>
    const Host = defineComponent({
      setup() {
        menu = useMoreMenu()
        return () => null
      },
    })
    const wrapper = mount(Host, { global: { plugins: [i18n] } })

    const firstSwitch = menu.setLocale('en')
    const secondSwitch = menu.setLocale('ru')
    expect(loadMock).toHaveBeenCalledTimes(2)
    expect(i18n.global.locale).toBe('zh')

    pending.ru.resolve({ nav: { home: 'Главная' } })
    await secondSwitch
    expect(i18n.global.locale).toBe('ru')
    expect(localStorage.getItem('wotb-lang')).toBe('ru')

    pending.en.resolve({ nav: { home: 'Home' } })
    await firstSwitch
    // Late en resolution must register en without overriding the newer ru choice.
    expect(i18n.global.locale).toBe('ru')
    expect(localStorage.getItem('wotb-lang')).toBe('ru')
    expect(i18n.global.availableLocales).toContain('en')

    // Switching to already-registered en is now synchronous.
    menu.setLocale('en')
    expect(i18n.global.locale).toBe('en')
    expect(localStorage.getItem('wotb-lang')).toBe('en')
    wrapper.unmount()
  })
})
