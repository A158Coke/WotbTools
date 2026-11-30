// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { ref } from 'vue'
import { messages } from '../locales/messages.js'
import { FEEDBACK_KEY } from '../shared/feedback.js'
import { NAVIGATE_VIEW_KEY } from '../shared/navigation.js'
import { ONBOARDING_KEY } from '../shared/onboarding.js'
import { ANDROID_UPDATE_KEY } from '../shared/androidUpdate.js'
import MorePage from './MorePage.vue'
import { CREATOR_AVAILABILITY_KEY } from '../composables/useCreatorAvailability.js'
const menuRole = vi.hoisted(() => ({ tournament: false, content: false, authenticated: null }))
const unreadCount = ref(0)
vi.mock('../composables/useSiteFeedbackUnread.js', () => ({ useSiteFeedbackUnread: () => ({ unreadCount }) }))

vi.mock('../composables/useAuth.js', async () => {
  const { ref } = await import('vue')
  return {
    useAuth: () => ({
      isAdmin: ref(false),
      isHofAdmin: ref(false),
      isTournamentAdmin: ref(menuRole.tournament),
      isContentAdmin: ref(menuRole.content),
      authenticated: menuRole.authenticated,
    }),
  }
})

function mountPage(navigate = vi.fn(), onboarding = null, creatorsAvailable = true, openFeedback = null, creatorsVisible = false, androidUpdate = null) {
  const i18n = createI18n({
    locale: 'zh',
    fallbackLocale: 'en',
    messages,
  })
  const wrapper = mount(MorePage, {
    global: {
      plugins: [i18n],
      stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } },
      provide: { [NAVIGATE_VIEW_KEY]: navigate, [ONBOARDING_KEY]: onboarding, [FEEDBACK_KEY]: openFeedback, [ANDROID_UPDATE_KEY]: androidUpdate,
        [CREATOR_AVAILABILITY_KEY]: { available: ref(creatorsAvailable), directoryVisible: ref(creatorsVisible), contentKnown: ref(true), publicCategories: ref([]), loading: ref(false), refresh: vi.fn() } },
    },
  })
  return { wrapper, i18n }
}

describe('MorePage navigation', () => {
  it('does not repeat primary navigation: every section lives in the drawer / sidebar', () => {
    menuRole.authenticated = ref(false)
    const { wrapper } = mountPage(vi.fn(), null, true, null, true)
    expect(wrapper.find('[data-testid^="more-shortcut-"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('MorePage language switcher', () => {
  it('管理入口只在抽屉 / 侧边栏：任何角色在「更多与设置」都看不到管理链接', () => {
    menuRole.tournament = true
    menuRole.content = true
    const { wrapper } = mountPage()
    for (const view of ['admin-users', 'hof-admin', 'tournament-points-config', 'tournament-points-admin', 'creators-config']) {
      expect(wrapper.find(`[data-testid="more-link-${view}"]`).exists(), view).toBe(false)
    }
    menuRole.tournament = false
    menuRole.content = false
    wrapper.unmount()
  })

  it('赞助是强调卡，不在关于与帮助列表里重复', () => {
    const { wrapper } = mountPage()
    expect(wrapper.findAll('[data-testid="more-link-sponsor"]')).toHaveLength(1)
    expect(wrapper.get('[data-testid="more-link-sponsor"]').attributes('href')).toBe('/sponsor')
    wrapper.unmount()
  })

  it('requests the in-app feedback dialog instead of linking out', async () => {
    menuRole.authenticated = ref(false)
    const openFeedback = vi.fn()
    const { wrapper } = mountPage(vi.fn(), null, true, openFeedback)
    const entry = wrapper.get('[data-testid="more-link-feedback"]')
    expect(entry.element.tagName).toBe('BUTTON')
    await entry.trigger('click')
    expect(openFeedback).toHaveBeenCalledTimes(1)
  })

  it('exposes the same shell update action only when the new Native capability is supported', async () => {
    const update = { supported: ref(false), open: vi.fn() }
    const { wrapper } = mountPage(vi.fn(), null, true, null, false, update)
    expect(wrapper.find('[data-testid="more-link-app-update"]').exists()).toBe(false)
    update.supported.value = true
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="more-link-app-update"]').trigger('click')
    expect(update.open).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
  it('does not duplicate the primary broadcast entry in More', () => {
    const { wrapper } = mountPage()
    expect(wrapper.find('[data-testid="more-link-league-broadcasts"]').exists()).toBe(false)
    wrapper.unmount()
  })
  beforeEach(() => {
    localStorage.clear()
    menuRole.tournament = false
    menuRole.content = false
    menuRole.authenticated = ref(false)
  })
  it('offers Feature guides to everyone (the APK has no Home page to reopen them from)', async () => {
    const openDirectory = vi.fn()
    const { wrapper } = mountPage(vi.fn(), { openDirectory })
    await wrapper.get('[data-testid="more-link-guide"]').trigger('click')
    expect(openDirectory).toHaveBeenCalledTimes(1)
    menuRole.authenticated.value = true
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="more-link-guide"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('does not duplicate the 3D playback gunfire setting in 更多', () => {
    const { wrapper } = mountPage()
    expect(wrapper.find('[data-testid="more-battle-sound"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('does not duplicate Replay capabilities in 更多', () => {
    const { wrapper } = mountPage()
    for (const view of ['agent-replay', 'agent-shots']) {
      expect(wrapper.find(`[data-testid="more-link-${view}"]`).exists()).toBe(false)
    }
    expect(wrapper.find('[data-testid="more-link-admin-users"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="more-link-tournament-points"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('switches the global locale and persists the selected language', async () => {
    const { wrapper, i18n } = mountPage()

    const english = wrapper.get('[data-testid="more-language"] [data-value="en"]')
    await english.trigger('click')

    expect(i18n.global.locale).toBe('en')
    expect(localStorage.getItem('wotb-lang')).toBe('en')
    expect(english.attributes('aria-checked')).toBe('true')
  })
})

describe('site feedback unread badge', () => {
  it('反馈入口显示未读角标，清零后隐藏', async () => {
    unreadCount.value = 2
    const { wrapper } = mountPage()
    const entry = wrapper.get('[data-testid="more-link-feedback"]')
    expect(entry.find('[data-testid="more-feedback-unread"]').text()).toBe('2')
    unreadCount.value = 0
    await wrapper.vm.$nextTick()
    expect(entry.find('[data-testid="more-feedback-unread"]').exists()).toBe(false)
  })
})
