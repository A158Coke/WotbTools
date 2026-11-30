import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

const api = vi.hoisted(() => ({ getMyUnreadCount: vi.fn() }))
const auth = vi.hoisted(() => ({ authenticated: { value: true } }))
const gate = vi.hoisted(() => ({ available: { value: true } }))

vi.mock('../api/site-feedback.js', () => api)
vi.mock('./useAuth.js', () => ({ useAuth: () => ({ authenticated: auth.authenticated }) }))
vi.mock('./useFeatureGate.js', () => ({ useFeatureGate: () => ({ isAvailable: () => gate.available.value }) }))

import { useSiteFeedbackUnread } from './useSiteFeedbackUnread.js'

describe('useSiteFeedbackUnread', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    auth.authenticated.value = true
    gate.available.value = true
  })
  afterEach(() => { vi.useRealTimers() })

  it('未登录或功能不可用时不请求且计数清零', async () => {
    api.getMyUnreadCount.mockResolvedValue(5)
    const { start, stop, unreadCount } = useSiteFeedbackUnread()
    auth.authenticated.value = false
    start()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.getMyUnreadCount).not.toHaveBeenCalled()
    expect(unreadCount.value).toBe(0)
    stop()

    gate.available.value = false
    start()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.getMyUnreadCount).not.toHaveBeenCalled()
    stop()
  })

  it('订阅后立即拉取并按分钟轮询，退订后清零停表', async () => {
    api.getMyUnreadCount.mockResolvedValue(3)
    const { start, stop, unreadCount } = useSiteFeedbackUnread()
    start()
    await vi.advanceTimersByTimeAsync(0)
    expect(unreadCount.value).toBe(3)
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(2)

    stop()
    expect(unreadCount.value).toBe(0)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(2)
  })

  it('请求失败保留计数为 0 且不抛出', async () => {
    api.getMyUnreadCount.mockRejectedValue(new TypeError('offline'))
    const { start, stop, unreadCount } = useSiteFeedbackUnread()
    start()
    await vi.advanceTimersByTimeAsync(0)
    expect(unreadCount.value).toBe(0)
    stop()
  })
})
