// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import MorePanel from './MorePanel.vue'
import { DIALOG_INLINE_KEY } from '../shared/dialog.js'
import { FEEDBACK_KEY } from '../shared/feedback.js'
import { NAVIGATE_VIEW_KEY } from '../shared/navigation.js'
import { ONBOARDING_KEY } from '../shared/onboarding.js'
import { ANDROID_UPDATE_KEY } from '../shared/androidUpdate.js'

const authState = vi.hoisted(() => ({ authenticated: null }))
const feedbackUnread = ref(0)

vi.mock('../composables/useSiteFeedbackUnread.js', () => ({
  useSiteFeedbackUnread: () => ({ unreadCount: feedbackUnread, start: vi.fn(), stop: vi.fn(), refresh: vi.fn() }),
  refreshSiteFeedbackUnread: vi.fn(),
}))

vi.mock('../composables/useAuth.js', () => ({
  useAuth: () => ({ isAdmin: { value: false }, isHofAdmin: { value: false }, isTournamentAdmin: { value: false }, isContentAdmin: { value: false }, authenticated: authState.authenticated }),
}))

function mountPanel(navigate = vi.fn(), onboarding = null, openFeedback = null, androidUpdate = null) {
  const anchor = document.createElement('button')
  document.body.appendChild(anchor)
  const wrapper = mount(MorePanel, {
    attachTo: document.body,
    props: { open: false, anchor, id: 'p' },
    global: {
      provide: { [DIALOG_INLINE_KEY]: true, [NAVIGATE_VIEW_KEY]: navigate, [ONBOARDING_KEY]: onboarding, [FEEDBACK_KEY]: openFeedback, [ANDROID_UPDATE_KEY]: androidUpdate },
      mocks: { $t: key => key, $i18n: { locale: 'zh' } },
    },
  })
  return { wrapper, anchor, navigate }
}

describe('MorePanel', () => {
  it('反馈入口显示并隐藏未读角标', async () => {
    feedbackUnread.value = 3
    const { wrapper } = mountPanel()
    await wrapper.setProps({ open: true })
    const badge = wrapper.get('[data-testid="more-feedback-unread"]')
    expect(badge.text()).toBe('3')
    feedbackUnread.value = 0
    await nextTick()
    expect(wrapper.find('[data-testid="more-feedback-unread"]').exists()).toBe(false)
  })

  it('closes More and opens the shell update panel without navigating', async () => {
    const update = { supported: ref(true), open: vi.fn() }
    const { wrapper, navigate } = mountPanel(vi.fn(), null, null, update)
    await wrapper.setProps({ open: true })
    await wrapper.get('[data-testid="more-link-app-update"]').trigger('click')
    expect(update.open).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(navigate).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  beforeEach(() => { authState.authenticated = ref(false) })
  afterEach(() => { document.body.innerHTML = '' })
  it('offers Feature guides signed in or not, closing the panel before opening the directory', async () => {
    const openDirectory = vi.fn()
    const { wrapper } = mountPanel(vi.fn(), { openDirectory })
    await wrapper.setProps({ open: true })
    await wrapper.get('[data-testid="more-link-guide"]').trigger('click')
    expect(openDirectory).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('close')).toHaveLength(1)
    authState.authenticated.value = true
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="more-link-guide"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('反馈入口关闭面板并请求打开站内对话框，不再跳外部站点', async () => {
    const openFeedback = vi.fn()
    const { wrapper } = mountPanel(vi.fn(), null, openFeedback)
    await wrapper.setProps({ open: true })
    const entry = wrapper.get('[data-testid="more-link-feedback"]')
    expect(entry.element.tagName).toBe('BUTTON')
    await entry.trigger('click')
    expect(openFeedback).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('点面板外关闭，点触发按钮不算"外部"', async () => {
    const { wrapper, anchor } = mountPanel()
    await wrapper.setProps({ open: true })
    anchor.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(wrapper.emitted('close')).toBeUndefined()
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('焦点移出面板时关闭；在面板内移动不关闭', async () => {
    const { wrapper } = mountPanel()
    await wrapper.setProps({ open: true })
    const panel = wrapper.get('[data-testid="more-panel"]')
    const inside = panel.findAll('button')[1].element
    await panel.trigger('focusout', { relatedTarget: inside })
    expect(wrapper.emitted('close')).toBeUndefined()
    const outside = document.createElement('a')
    document.body.appendChild(outside)
    await panel.trigger('focusout', { relatedTarget: outside })
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('选一个链接：导航并关闭', async () => {
    const { wrapper, navigate } = mountPanel()
    await wrapper.setProps({ open: true })
    await wrapper.get('[data-testid="more-link-contact"]').trigger('click')
    expect(wrapper.find('#more-panel-tools').exists()).toBe(false)
    expect(navigate).toHaveBeenCalledWith('contact')
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })
  it('does not duplicate the 3D playback gunfire setting', async () => {
    const { wrapper } = mountPanel()
    await wrapper.setProps({ open: true })
    expect(wrapper.get('[data-testid="more-panel-feedback"]').findAll('[role="switch"]')).toHaveLength(2)
    wrapper.unmount()
  })
  it('does not duplicate the primary broadcast entry or leave an empty tools group', async () => {
    const { wrapper } = mountPanel()
    await wrapper.setProps({ open: true })
    expect(wrapper.find('[data-testid="more-link-league-broadcasts"]').exists()).toBe(false)
    expect(wrapper.find('#more-panel-tools').exists()).toBe(false)
    wrapper.unmount()
  })
})
