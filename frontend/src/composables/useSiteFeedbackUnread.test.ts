import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

const api = vi.hoisted(() => ({ getMyUnreadCount: vi.fn() }))
const gate = vi.hoisted(() => ({ available: undefined as unknown as { value: boolean } }))

vi.mock('../api/site-feedback.js', () => api)
vi.mock('./useAuth.js', () => ({ useAuth: () => ({ authenticated, tokenParsed }) }))
vi.mock('./useFeatureGate.js', () => ({ useFeatureGate: () => ({ isAvailable: () => gate.available.value }) }))
vi.mock('./useConnectivity.js', () => ({ useConnectivity: () => ({ settled }) }))

import { useSiteFeedbackUnread } from './useSiteFeedbackUnread.js'

const authenticated = ref(true)
const tokenParsed = ref({ sub: 'user-a' })
const settled = ref(true)
// 单例 gate ref：composable 的可用性 watch 会跨用例存活，不能每个用例替换 ref 对象
gate.available = ref(true)

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

describe('useSiteFeedbackUnread', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    authenticated.value = true
    tokenParsed.value = { sub: 'user-a' }
    settled.value = true
    gate.available.value = true
  })
  afterEach(() => {
    useSiteFeedbackUnread().stop()
    vi.useRealTimers()
  })

  it('未登录或功能不可用时不请求且计数清零', async () => {
    api.getMyUnreadCount.mockResolvedValue(5)
    const { start, stop, unreadCount } = useSiteFeedbackUnread()
    authenticated.value = false
    start()
    await flushMicrotasks()
    expect(api.getMyUnreadCount).not.toHaveBeenCalled()
    expect(unreadCount.value).toBe(0)
    stop()

    gate.available.value = false
    start()
    await flushMicrotasks()
    expect(api.getMyUnreadCount).not.toHaveBeenCalled()
    stop()
  })

  it('认证从未就绪变为登录后立即补拉，不等下一分钟', async () => {
    authenticated.value = false
    api.getMyUnreadCount.mockResolvedValue(4)
    const { start, unreadCount } = useSiteFeedbackUnread()
    start()
    await flushMicrotasks()
    expect(api.getMyUnreadCount).not.toHaveBeenCalled()
    authenticated.value = true
    await flushMicrotasks()
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(1)
    expect(unreadCount.value).toBe(4)
  })

  it('订阅后立即拉取并按分钟轮询，退订后清零停表', async () => {
    api.getMyUnreadCount.mockResolvedValue(3)
    const { start, stop, unreadCount } = useSiteFeedbackUnread()
    start()
    await flushMicrotasks()
    expect(unreadCount.value).toBe(3)
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    await flushMicrotasks()
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(2)

    stop()
    expect(unreadCount.value).toBe(0)
    await vi.advanceTimersByTimeAsync(120_000)
    await flushMicrotasks()
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(2)
  })

  it('轮询进行中的 refresh 合并为一次收尾补拉而不是被丢弃', async () => {
    const pending: { resolve?: (value: number) => void } = {}
    api.getMyUnreadCount.mockImplementationOnce(() => new Promise<number>(resolve => { pending.resolve = resolve }))
    api.getMyUnreadCount.mockResolvedValueOnce(7)
    const { start, refresh, unreadCount } = useSiteFeedbackUnread()
    start()
    await flushMicrotasks()
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(1)
    void refresh()
    await flushMicrotasks()
    pending.resolve?.(2)
    await flushMicrotasks()
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(2)
    expect(unreadCount.value).toBe(7)
  })

  it('请求失败保留旧计数且不抛出', async () => {
    api.getMyUnreadCount.mockResolvedValue(2)
    const { start, stop, unreadCount } = useSiteFeedbackUnread()
    start()
    await flushMicrotasks()
    expect(unreadCount.value).toBe(2)
    api.getMyUnreadCount.mockRejectedValueOnce(new TypeError('offline'))
    await vi.advanceTimersByTimeAsync(60_000)
    await flushMicrotasks()
    expect(unreadCount.value).toBe(2)
    stop()
  })

  it('账号切换（保持登录）不被旧身份未完成请求卡住，旧结果不覆盖新身份', async () => {
    const pendingA: { resolve?: (value: number) => void } = {}
    const pendingB: { resolve?: (value: number) => void } = {}
    api.getMyUnreadCount
      .mockImplementationOnce(() => new Promise<number>(resolve => { pendingA.resolve = resolve }))
      .mockImplementationOnce(() => new Promise<number>(resolve => { pendingB.resolve = resolve }))
    const { start, unreadCount } = useSiteFeedbackUnread()
    start()
    await flushMicrotasks()
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(1)
    tokenParsed.value = { sub: 'user-b' }
    await flushMicrotasks()
    // 旧身份请求未返回也允许新身份立即发起请求（不排队等待）
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(2)
    expect(unreadCount.value).toBe(0)
    pendingB.resolve?.(3)
    await flushMicrotasks()
    expect(unreadCount.value).toBe(3)
    // 旧身份的迟到结果不得覆盖
    pendingA.resolve?.(9)
    await flushMicrotasks()
    expect(unreadCount.value).toBe(3)
  })

  it('已登录挂载时连接未 settle 的待定态会在 settle 后立即补拉', async () => {
    api.getMyUnreadCount.mockResolvedValue(6)
    settled.value = false
    gate.available.value = false
    const { start, unreadCount } = useSiteFeedbackUnread()
    start()
    await flushMicrotasks()
    expect(api.getMyUnreadCount).not.toHaveBeenCalled()
    expect(unreadCount.value).toBe(0)
    // 初次 settle 后功能可用：watch 立即补拉，不等 60s 轮询
    gate.available.value = true
    settled.value = true
    await flushMicrotasks()
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(1)
    expect(unreadCount.value).toBe(6)
  })

  it('离线期间未完成的请求不阻塞同账号重连后的补拉', async () => {
    const pendingA: { resolve?: (value: number) => void } = {}
    api.getMyUnreadCount
      .mockImplementationOnce(() => new Promise<number>(resolve => { pendingA.resolve = resolve }))
      .mockResolvedValueOnce(4)
    const { start, unreadCount } = useSiteFeedbackUnread()
    start()
    await flushMicrotasks()
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(1)
    gate.available.value = false
    await vi.advanceTimersByTimeAsync(60_000)
    await flushMicrotasks()
    expect(unreadCount.value).toBe(0)
    // 重连后下一轮必须能发出新请求，而不是排在旧请求之后
    gate.available.value = true
    await vi.advanceTimersByTimeAsync(60_000)
    await flushMicrotasks()
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(2)
    expect(unreadCount.value).toBe(4)
  })

  it('功能不可用立即释放身份槽并清角标，不等下一轮轮询', async () => {
    const pending: { resolve?: (value: number) => void } = {}
    api.getMyUnreadCount
      .mockResolvedValueOnce(5)
      .mockImplementationOnce(() => new Promise<number>(resolve => { pending.resolve = resolve }))
      .mockResolvedValueOnce(7)
    const { start, unreadCount } = useSiteFeedbackUnread()
    start()
    await flushMicrotasks()
    expect(unreadCount.value).toBe(5)
    // 第二轮请求挂死期间功能短暂不可用并在下一轮 tick 前恢复
    await vi.advanceTimersByTimeAsync(60_000)
    await flushMicrotasks()
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(2)
    gate.available.value = false
    await flushMicrotasks()
    // 不可用边沿立即清角标，不能保留已发布的旧计数到下一轮
    expect(unreadCount.value).toBe(0)
    gate.available.value = true
    await vi.advanceTimersByTimeAsync(60_000)
    await flushMicrotasks()
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(3)
    expect(unreadCount.value).toBe(7)
  })

  it('登出释放悬挂身份槽，同账号重新登录立即补拉', async () => {
    const pending: { resolve?: (value: number) => void } = {}
    api.getMyUnreadCount
      .mockImplementationOnce(() => new Promise<number>(resolve => { pending.resolve = resolve }))
      .mockResolvedValueOnce(6)
    const { start, unreadCount } = useSiteFeedbackUnread()
    start()
    await flushMicrotasks()
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(1)
    // 请求挂死期间登出：必须释放身份槽并清角标
    authenticated.value = false
    await flushMicrotasks()
    expect(unreadCount.value).toBe(0)
    // 同账号重新登录：立即补拉，不能排在永不返回的旧请求之后
    authenticated.value = true
    await flushMicrotasks()
    expect(api.getMyUnreadCount).toHaveBeenCalledTimes(2)
    expect(unreadCount.value).toBe(6)
  })

  it('连接仍在线但轮询请求挂起超过一轮：下一轮放弃旧槽并重发', async () => {
  const pending: { resolve?: (value: number) => void } = {}
  api.getMyUnreadCount
    .mockImplementationOnce(() => new Promise<number>(resolve => { pending.resolve = resolve }))
    .mockResolvedValueOnce(9)
  const { start, unreadCount } = useSiteFeedbackUnread()
  start()
  await flushMicrotasks()
  expect(api.getMyUnreadCount).toHaveBeenCalledTimes(1)
  // 后端连接挂起、连接态仍 ONLINE：下一轮不能只设置 rerunPending
  await vi.advanceTimersByTimeAsync(60_000)
  await flushMicrotasks()
  expect(api.getMyUnreadCount).toHaveBeenCalledTimes(2)
  expect(unreadCount.value).toBe(9)
})
})
