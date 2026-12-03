// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { DIALOG_INLINE_KEY } from '../shared/dialog'
import { notifySiteFeedbackCreated } from '../shared/siteFeedbackEvents.js'
import MySiteFeedback from './MySiteFeedback.vue'

const api = vi.hoisted(() => ({
  listMyFeedback: vi.fn(), getMyFeedbackThread: vi.fn(), createMyFeedbackReply: vi.fn(),
  markMyFeedbackRead: vi.fn(),
  siteFeedbackReasons: ['BUG', 'OTHER'],
}))
const gate = vi.hoisted(() => ({ available: undefined }))
const authenticated = ref(true)
const tokenParsed = ref({ sub: 'user-a' })
gate.available = ref(true)
vi.mock('../api/site-feedback.js', () => api)
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: key => key, te: () => false }) }))
vi.mock('../composables/useAuth.js', () => ({ useAuth: () => ({ authenticated, tokenParsed }) }))
vi.mock('../composables/useFeatureGate.js', () => ({ useFeatureGate: () => ({ isAvailable: () => gate.available.value }) }))
vi.mock('../composables/useToast.js', () => ({ showToast: vi.fn() }))
vi.mock('../composables/useSiteFeedbackUnread.js', () => ({ refreshSiteFeedbackUnread: vi.fn() }))

const row = { id: '7', reasonCodes: ['BUG'], feedbackText: 'broken thing', pageView: 'replay', createdAt: '2026-01-01T00:00:00Z', status: 'REPLIED', replyCount: 1, unreadCount: 1 }
const thread = {
  id: '7', reasonCodes: ['BUG'], feedbackText: 'broken thing', pageView: 'replay',
  createdAt: '2026-01-01T00:00:00Z', status: 'REPLIED',
  replies: [
    { id: '11', authorRole: 'ADMIN', authorDisplay: null, body: 'received', createdAt: '2026-01-02T00:00:00Z' },
    { id: '12', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'thanks', createdAt: '2026-01-03T00:00:00Z' },
  ],
  unreadCount: 1,
}
const globalOptions = { mocks: { $t: key => key }, provide: { [DIALOG_INLINE_KEY]: true } }
const mounted = []
const mountSection = () => {
  const wrapper = mount(MySiteFeedback, { props: { pageView: 'contact' }, global: globalOptions })
  mounted.push(wrapper)
  return wrapper
}

afterEach(() => {
  // 组件在 tokenParsed 变化时重载；未卸载的残留组件会干扰后续用例的调用计数与断言
  while (mounted.length) {
    const wrapper = mounted.pop()
    try { wrapper.unmount() } catch { /* 用例内已手动卸载 */ }
  }
})

beforeEach(() => {
  vi.clearAllMocks()
  authenticated.value = true
  tokenParsed.value = { sub: 'user-a' }
  gate.available.value = true
  api.listMyFeedback.mockResolvedValue({ items: [row], page: 0, size: 25, totalItems: 1, totalPages: 1, hasMore: false })
  api.getMyFeedbackThread.mockResolvedValue(thread)
  api.createMyFeedbackReply.mockResolvedValue({ id: '13', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'x', createdAt: '2026-01-04T00:00:00Z' })
  api.markMyFeedbackRead.mockResolvedValue(undefined)
})

it('未登录时不渲染任何内容', async () => {
  authenticated.value = false
  const wrapper = mountSection()
  await flushPromises()
  expect(wrapper.find('[data-testid="my-site-feedback"]').exists()).toBe(false)
})

it('渲染列表并在未登录切换后重新加载', async () => {
  const wrapper = mountSection()
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenCalledWith(0)
  expect(wrapper.get('[data-testid="my-feedback-row-7"]').text()).toContain('broken thing')
  expect(wrapper.get('[data-testid="my-feedback-unread"]').text()).toBe('1')
  expect(wrapper.text()).toContain('siteFeedback.status.REPLIED')
})

it('空反馈显示空态', async () => {
  api.listMyFeedback.mockResolvedValue({ items: [], page: 0, size: 25, totalItems: 0, totalPages: 0, hasMore: false })
  const wrapper = mountSection()
  await flushPromises()
  expect(wrapper.get('[data-testid="my-feedback-empty"]').text()).toBe('siteFeedback.mine.empty')
})

it('打开线程时读取内容并把已读推进到最后一条管理员回复', async () => {
  // 第二次 GET 是已读 POST 后的权威回读：服务端未读已清零
  api.getMyFeedbackThread.mockResolvedValueOnce(thread).mockResolvedValueOnce({ ...thread, unreadCount: 0 })
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  expect(api.getMyFeedbackThread).toHaveBeenCalledWith('7')
  expect(api.markMyFeedbackRead).toHaveBeenCalledWith('7', '11')
  const replies = wrapper.get('[data-testid="my-thread-replies"]')
  expect(replies.text()).toContain('received')
  expect(replies.text()).toContain('thanks')
  expect(wrapper.find('[data-testid="my-thread-replies"] [data-testid="my-feedback-unread"]').exists()).toBe(false)
  expect(wrapper.find('[data-testid="my-feedback-unread"]').exists()).toBe(false)
})

it('线程没有管理员回复时不发送已读请求', async () => {
  api.getMyFeedbackThread.mockResolvedValue({ ...thread, replies: [thread.replies[1]], unreadCount: 0 })
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  expect(api.getMyFeedbackThread).toHaveBeenCalledWith('7')
  expect(api.markMyFeedbackRead).not.toHaveBeenCalled()
})

it('发送回复后线程与列表行同步刷新', async () => {
  api.getMyFeedbackThread
    .mockResolvedValueOnce(thread)
    .mockResolvedValueOnce({ ...thread, unreadCount: 0 })
    .mockResolvedValueOnce({
      ...thread, status: 'PENDING', unreadCount: 0,
      replies: [...thread.replies, { id: '13', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'another', createdAt: '2026-01-04T00:00:00Z' }],
    })
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('another')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  expect(api.createMyFeedbackReply).toHaveBeenCalledWith('7', 'another', expect.any(String))
  expect(wrapper.get('[data-testid="my-thread-replies"]').text()).toContain('another')
  // 列表行状态与回复数取服务端权威响应（作者回复后回到 PENDING），不用本地推算
  expect(wrapper.get('[data-testid="my-feedback-row-7"] .my-feedback-status').text()).toBe('siteFeedback.status.PENDING')
  expect(wrapper.get('[data-testid="my-feedback-row-7"]').text()).toContain('siteFeedback.mine.replyCount')
})

it('发送成功后刷新线程失败不误报发送错误且保留列表行', async () => {
  api.getMyFeedbackThread
    .mockResolvedValueOnce(thread)
    .mockResolvedValueOnce({ ...thread, unreadCount: 0 })
    .mockRejectedValueOnce(new TypeError('offline'))
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('another')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  expect(api.createMyFeedbackReply).toHaveBeenCalledWith('7', 'another', expect.any(String))
  // POST 成功即成功：输入清空、无发送错误、列表行保留原状态
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').element.value).toBe('')
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  expect(wrapper.get('[data-testid="my-feedback-row-7"]').exists()).toBe(true)
  expect(wrapper.get('[data-testid="my-feedback-row-7"] .my-feedback-status').text()).toBe('siteFeedback.status.REPLIED')
})

it('空回复不可发送，失败时保留输入不误报成功', async () => {
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-testid="my-thread-send"]').attributes('disabled')).toBeDefined()
  api.createMyFeedbackReply.mockRejectedValueOnce({ errorCode: 'INVALID_REQUEST' })
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('hello')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  expect(api.createMyFeedbackReply).toHaveBeenCalledWith('7', 'hello', expect.any(String))
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').element.value).toBe('hello')
})

it('已登录时账号切换会重置旧账号数据并按新账号重载', async () => {
  api.listMyFeedback.mockResolvedValueOnce({ items: [row], page: 0, size: 25, totalItems: 1, totalPages: 1, hasMore: false })
  api.listMyFeedback.mockResolvedValueOnce({ items: [], page: 0, size: 25, totalItems: 0, totalPages: 0, hasMore: false })
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-testid="my-thread-replies"]').exists()).toBe(true)
  expect(wrapper.text()).toContain('broken thing')
  api.getMyFeedbackThread.mockResolvedValue({ ...thread, replies: [], unreadCount: 0 })
  tokenParsed.value = { sub: 'user-b' }
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenCalledTimes(2)
  // 旧账号的线程被关闭，列表按新账号重建
  expect(wrapper.find('[data-testid="my-thread-replies"]').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('broken thing')
  expect(wrapper.find('[data-testid="my-feedback-empty"]').exists()).toBe(true)
})

it('账号切换时旧账号进行中的列表请求不会落地到新账号视图', async () => {
  let resolveOld
  api.listMyFeedback.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
  api.listMyFeedback.mockResolvedValueOnce({ items: [], page: 0, size: 25, totalItems: 0, totalPages: 0, hasMore: false })
  const wrapper = mountSection()
  await flushPromises()
  tokenParsed.value = { sub: 'user-b' }
  await flushPromises()
  resolveOld({ items: [row], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  await flushPromises()
  expect(wrapper.find('[data-testid="my-feedback-row-7"]').exists()).toBe(false)
  expect(wrapper.find('[data-testid="my-feedback-empty"]').exists()).toBe(true)
})

it('发送后的迟到线程刷新不会覆盖重开后的新结果', async () => {
  const pending = {}
  api.getMyFeedbackThread
    .mockResolvedValueOnce(thread)
    .mockResolvedValueOnce({ ...thread, unreadCount: 0 })
    .mockImplementationOnce(() => new Promise(resolve => { pending.stale = resolve }))
    .mockResolvedValueOnce({
      ...thread, status: 'PENDING', unreadCount: 0,
      replies: [{ id: '14', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'newer', createdAt: '2026-01-05T00:00:00Z' }],
    })
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('another')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  // 关闭重开同一反馈：新的 loadThread 已拿到新结果
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-testid="my-thread-replies"]').text()).toContain('newer')
  // 旧的发送后刷新此时才返回：不得覆盖新结果，也不得恢复旧未读
  pending.stale({ ...thread, replies: [{ id: '15', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'stale', createdAt: '2026-01-06T00:00:00Z' }], unreadCount: 9 })
  await flushPromises()
  expect(wrapper.get('[data-testid="my-thread-replies"]').text()).toContain('newer')
  expect(wrapper.get('[data-testid="my-thread-replies"]').text()).not.toContain('stale')
  expect(wrapper.find('[data-testid="my-feedback-unread"]').exists()).toBe(false)
})

it('提交保留首尾空白，只把纯空白视为空', async () => {
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('  indented\nline  ')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  expect(api.createMyFeedbackReply).toHaveBeenCalledWith('7', '  indented\nline  ', expect.any(String))
})

it('回复上限按 Unicode 码点计数（emoji 不按两个计）', async () => {
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  const input = wrapper.get('[data-testid="my-thread-reply-input"]')
  await input.setValue('😀'.repeat(4000))
  expect(wrapper.get('[data-testid="my-thread-send"]').attributes('disabled')).toBeUndefined()
  await input.setValue('😀'.repeat(4001))
  expect(wrapper.get('[data-testid="my-thread-send"]').attributes('disabled')).toBeDefined()
  expect(wrapper.text()).toContain('siteFeedback.tooLong')
})

it('发送请求挂起期间切到另一线程时不为旧线程认领代际，新线程正常加载', async () => {
  const secondRow = { id: '8', reasonCodes: ['BUG'], feedbackText: 'second thing', pageView: 'replay', createdAt: '2026-01-02T00:00:00Z', status: 'PENDING', replyCount: 0, unreadCount: 0 }
  const secondThread = { ...secondRow, replies: [], unreadCount: 0 }
  const pendingReply = {}
  const pendingThreadB = {}
  api.listMyFeedback.mockResolvedValue({ items: [row, secondRow], page: 0, size: 25, totalItems: 2, totalPages: 1, hasMore: false })
  api.createMyFeedbackReply.mockImplementationOnce(() => new Promise(resolve => { pendingReply.resolve = resolve }))
  api.getMyFeedbackThread
    .mockResolvedValueOnce(thread)
    .mockResolvedValueOnce({ ...thread, unreadCount: 0 })
    .mockImplementationOnce(() => new Promise(resolve => { pendingThreadB.resolve = resolve }))
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('hello')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  // A 的 POST 还挂着时打开 B（B 的 loadThread 挂起）
  await wrapper.get('[data-testid="my-feedback-row-8"]').trigger('click')
  await flushPromises()
  // A 的 POST 这时完成：不得为 A 认领新代际或发起刷新（打开 A 初载 + 已读回读 + 打开 B = 3 次）
  pendingReply.resolve({ id: '13', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'hello', createdAt: '2026-01-04T00:00:00Z' })
  await flushPromises()
  expect(api.getMyFeedbackThread).toHaveBeenCalledTimes(3)
  pendingThreadB.resolve(secondThread)
  await flushPromises()
  expect(wrapper.get('[data-testid="my-thread-original"]').text()).toContain('second thing')
})

it('读 POST 期间新到的管理员回复保持未读并出现在线程里', async () => {
  // 读位置只推进到 11；GET 与 POST 之间新到的 14 仍服务端未读
  const duringRead = {
    ...thread,
    replies: [...thread.replies, { id: '14', authorRole: 'ADMIN', authorDisplay: null, body: 'during read', createdAt: '2026-01-05T00:00:00Z' }],
    unreadCount: 1,
  }
  api.getMyFeedbackThread.mockResolvedValueOnce(thread).mockResolvedValueOnce(duringRead)
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  expect(api.markMyFeedbackRead).toHaveBeenCalledWith('7', '11')
  // 不得本地清零：角标保持 1，回读线程包含新回复
  expect(wrapper.get('[data-testid="my-feedback-unread"]').text()).toBe('1')
  expect(wrapper.get('[data-testid="my-thread-replies"]').text()).toContain('during read')
})

it('没有管理员回复时打开线程也回写列表行状态', async () => {
  api.getMyFeedbackThread.mockResolvedValue({
    ...thread, status: 'FIXED', unreadCount: 0,
    replies: [{ id: '12', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'thanks', createdAt: '2026-01-03T00:00:00Z' }],
  })
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  expect(api.markMyFeedbackRead).not.toHaveBeenCalled()
  // 线程响应是权威：即使没有管理员回复也回写行的状态/回复数
  expect(wrapper.get('[data-testid="my-feedback-row-7"] .my-feedback-status').text()).toBe('siteFeedback.status.FIXED')
})

it('卸载后迟到的线程不推进已读', async () => {
  let resolveThread
  api.getMyFeedbackThread.mockImplementationOnce(() => new Promise(resolve => { resolveThread = resolve }))
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  wrapper.unmount()
  // 详情带管理员回复：若守卫失效会触发 markMyFeedbackRead
  resolveThread(thread)
  await flushPromises()
  expect(api.markMyFeedbackRead).not.toHaveBeenCalled()
})

it('回复失败时已切到另一线程：错误不显示在新线程', async () => {
  const secondRow = { id: '8', reasonCodes: ['BUG'], feedbackText: 'second thing', pageView: 'replay', createdAt: '2026-01-02T00:00:00Z', status: 'PENDING', replyCount: 0, unreadCount: 0 }
  api.listMyFeedback.mockResolvedValue({ items: [row, secondRow], page: 0, size: 25, totalItems: 2, totalPages: 1, hasMore: false })
  let rejectReply
  api.createMyFeedbackReply.mockImplementationOnce(() => new Promise((_, reject) => { rejectReply = reject }))
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('hello')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  // 回复挂起期间切到另一线程
  await wrapper.get('[data-testid="my-feedback-row-8"]').trigger('click')
  await flushPromises()
  rejectReply(new TypeError('offline'))
  await flushPromises()
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
})

it('线程更新过的行不被较早发起的列表刷新写回旧值', async () => {
  const thread2 = {
    ...thread, status: 'FIXED', unreadCount: 0,
    replies: [{ id: '12', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'thanks', createdAt: '2026-01-03T00:00:00Z' }],
  }
  api.getMyFeedbackThread.mockResolvedValue(thread2)
  const wrapper = mountSection()
  await flushPromises()
  let resolveList
  api.listMyFeedback.mockImplementationOnce(() => new Promise(resolve => { resolveList = resolve }))
  await wrapper.get('[data-testid="my-feedback-refresh"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-testid="my-feedback-row-7"] .my-feedback-status').text()).toBe('siteFeedback.status.FIXED')
  // 旧列表快照最后返回：不得把行写回 PENDING
  resolveList({ items: [row], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  await flushPromises()
  expect(wrapper.get('[data-testid="my-feedback-row-7"] .my-feedback-status').text()).toBe('siteFeedback.status.FIXED')
})

it('列表快照比线程响应更新时，保留行经权威线程重新校准', async () => {
  const stale = {
    ...thread, status: 'PENDING', unreadCount: 0,
    replies: [{ id: '31', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'old', createdAt: '2026-01-02T00:00:00Z' }],
  }
  const fresh = { ...thread, status: 'REPLIED', unreadCount: 0, replies: [] }
  api.getMyFeedbackThread.mockResolvedValueOnce(stale).mockResolvedValueOnce(fresh)
  const wrapper = mountSection()
  await flushPromises()
  let resolveList
  api.listMyFeedback.mockImplementationOnce(() => new Promise(resolve => { resolveList = resolve }))
  await wrapper.get('[data-testid="my-feedback-refresh"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-testid="my-feedback-row-7"] .my-feedback-status').text()).toBe('siteFeedback.status.PENDING')
  // 列表查询观察到更新的服务端快照（REPLIED）：保留行必须回读线程校准，不能停在旧线程结果
  resolveList({ items: [{ ...row, status: 'REPLIED', replyCount: 2 }], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  await flushPromises()
  expect(wrapper.get('[data-testid="my-feedback-row-7"] .my-feedback-status').text()).toBe('siteFeedback.status.REPLIED')
})

it('关闭并重开同一线程后，旧发送实例的刷新不接管新对话', async () => {
  const reopened = {
    ...thread, unreadCount: 0,
    replies: [{ id: '21', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'reopened', createdAt: '2026-01-05T00:00:00Z' }],
  }
  let resolvePost
  let resolveReopen
  api.createMyFeedbackReply.mockImplementationOnce(() => new Promise(resolve => { resolvePost = resolve }))
  api.getMyFeedbackThread
    .mockResolvedValueOnce(thread)
    .mockResolvedValueOnce({ ...thread, unreadCount: 0 })
    .mockImplementationOnce(() => new Promise(resolve => { resolveReopen = resolve }))
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('another')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  await wrapper.get('.dialog-close').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  // 旧实例的 POST 此时才成功：不得认领新代际/丢弃重开的加载
  resolvePost({ id: '22', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'sent', createdAt: '2026-01-06T00:00:00Z' })
  await flushPromises()
  resolveReopen(reopened)
  await flushPromises()
  // 旧实例不得发起发送后刷新：只有初次打开+已读回读、重开共 3 次线程读取
  expect(api.getMyFeedbackThread).toHaveBeenCalledTimes(3)
  expect(wrapper.get('[data-testid="my-thread-replies"]').text()).toContain('reopened')
})

it('账号切换释放在途回复的发送态，新账号输入框可用', async () => {
  let resolvePost
  api.createMyFeedbackReply.mockImplementationOnce(() => new Promise(resolve => { resolvePost = resolve }))
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('hello')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').attributes('disabled')).toBeDefined()
  // A 的 POST 仍挂起时切到 B：发送态必须随账号重置
  tokenParsed.value = { sub: 'user-b' }
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').attributes('disabled')).toBeUndefined()
  resolvePost({ id: '99', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'hello', createdAt: '2026-01-06T00:00:00Z' })
  await flushPromises()
})

it('加载更多用 id 游标，插入新反馈不重复旧边界也不漏行', async () => {
  const mk = (id) => ({ ...row, id, feedbackText: `feedback-${id}` })
  const a3 = mk('3')
  const a2 = mk('2')
  api.listMyFeedback
    .mockResolvedValueOnce({ items: [a3, a2], page: 0, size: 2, totalItems: 3, totalPages: 2, hasMore: true })
    // 期间插入 id=4：游标仍以已加载最后一条（2）为界，下一页只可能是更旧的 1
    .mockResolvedValueOnce({ items: [mk('1')], page: 1, size: 2, totalItems: 4, totalPages: 2, hasMore: false })
  const wrapper = mountSection()
  await flushPromises()
  expect(wrapper.findAll('[data-testid^="my-feedback-row-"]').length).toBe(2)
  await wrapper.get('[data-testid="my-feedback-more"]').trigger('click')
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenLastCalledWith(1, '2')
  const ids = wrapper.findAll('[data-testid^="my-feedback-row-"]').map(node => node.attributes('data-testid'))
  expect(ids).toEqual(['my-feedback-row-3', 'my-feedback-row-2', 'my-feedback-row-1'])
})

it('删除已加载行后 hasMore 仍由实取判定，末页可达', async () => {
  const mk = (id) => ({ ...row, id, feedbackText: `feedback-${id}` })
  api.listMyFeedback
    // 5 条场景的缩影：先取最新 2 条，随后管理员删掉已加载的 id=5
    .mockResolvedValueOnce({ items: [mk('5'), mk('4')], page: 0, size: 2, totalItems: 5, totalPages: 3, hasMore: true })
    // 全库 count 已降到 4（totalPages=2），但游标后仍有 3,2
    .mockResolvedValueOnce({ items: [mk('3'), mk('2')], page: 1, size: 2, totalItems: 4, totalPages: 2, hasMore: true })
    .mockResolvedValueOnce({ items: [mk('1')], page: 2, size: 2, totalItems: 4, totalPages: 2, hasMore: false })
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-more"]').trigger('click')
  await flushPromises()
  // totalPages=2 时若用页数判断会在此隐藏按钮，末条 id=1 将永久不可达
  expect(wrapper.find('[data-testid="my-feedback-more"]').exists()).toBe(true)
  await wrapper.get('[data-testid="my-feedback-more"]').trigger('click')
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenLastCalledWith(2, '2')
  const ids = wrapper.findAll('[data-testid^="my-feedback-row-"]').map(node => node.attributes('data-testid'))
  // 已加载的 id=5 仍留在本地视图（下次刷新消失），关键是末条 id=1 必须可达
  expect(ids).toEqual(['my-feedback-row-5', 'my-feedback-row-4', 'my-feedback-row-3', 'my-feedback-row-2', 'my-feedback-row-1'])
  expect(wrapper.find('[data-testid="my-feedback-more"]').exists()).toBe(false)
})

it('A 的发送在途时关闭并打开 B：B 输入框可用', async () => {
  const secondRow = { ...row, id: '8', feedbackText: 'second feedback' }
  api.listMyFeedback.mockResolvedValue({ items: [row, secondRow], page: 0, size: 25, totalItems: 2, totalPages: 1, hasMore: false })
  let resolveA
  api.createMyFeedbackReply.mockImplementationOnce(() => new Promise(resolve => { resolveA = resolve }))
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('A draft')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  await wrapper.get('.dialog-close').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-8"]').trigger('click')
  await flushPromises()
  // 关闭线程即释放发送态：B 的输入框不等待 A
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').attributes('disabled')).toBeUndefined()
  resolveA({ id: '98', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'A draft', createdAt: '2026-01-06T00:00:00Z' })
  await flushPromises()
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').attributes('disabled')).toBeUndefined()
})

it('A 的发送晚到不清 B 的草稿或发送态', async () => {
  let resolveA
  let resolveB
  api.createMyFeedbackReply
    .mockImplementationOnce(() => new Promise(resolve => { resolveA = resolve }))
    .mockImplementationOnce(() => new Promise(resolve => { resolveB = resolve }))
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('A draft')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  // A 在途时切到 B，B 也发起发送
  tokenParsed.value = { sub: 'user-b' }
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('B draft')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  // A 的 POST 先返回：不得清 B 的草稿，也不得解除 B 的发送态
  resolveA({ id: '98', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'A draft', createdAt: '2026-01-06T00:00:00Z' })
  await flushPromises()
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').element.value).toBe('B draft')
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').attributes('disabled')).toBeDefined()
  // B 完成后才清草稿并解除发送态
  resolveB({ id: '99', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'B draft', createdAt: '2026-01-06T00:00:00Z' })
  await flushPromises()
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').element.value).toBe('')
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').attributes('disabled')).toBeUndefined()
})

it('发送失败后重试同一草稿复用同一幂等键', async () => {
  api.createMyFeedbackReply
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce({ id: '98', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'retry me', createdAt: '2026-01-06T00:00:00Z' })
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('retry me')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  // 失败保留草稿；重试必须复用同一 clientKey，服务端才能返回原回复而不是重复入库
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').element.value).toBe('retry me')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  expect(api.createMyFeedbackReply).toHaveBeenCalledTimes(2)
  expect(api.createMyFeedbackReply.mock.calls[0][2]).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
  expect(api.createMyFeedbackReply.mock.calls[0][2]).toBe(api.createMyFeedbackReply.mock.calls[1][2])
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').element.value).toBe('')
})

it('SITE_FEEDBACK 不可用时不发列表请求，恢复后补拉', async () => {
  gate.available.value = false
  mountSection()
  await flushPromises()
  expect(api.listMyFeedback).not.toHaveBeenCalled()
  gate.available.value = true
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenCalledTimes(1)
})

it('功能不可用后点击缓存行不发详情请求', async () => {
  const wrapper = mountSection()
  await flushPromises()
  gate.available.value = false
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  expect(api.getMyFeedbackThread).not.toHaveBeenCalled()
})

it('功能不可用后发送 fail-closed 并保留草稿', async () => {
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  gate.available.value = false
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('draft')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  expect(api.createMyFeedbackReply).not.toHaveBeenCalled()
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').element.value).toBe('draft')
  expect(wrapper.find('[role="alert"]').exists()).toBe(true)
})

it('详情 GET 在途期间不可用：不再发已读 POST 和回读 GET', async () => {
  let resolveThread
  api.getMyFeedbackThread.mockImplementationOnce(() => new Promise(resolve => { resolveThread = resolve }))
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  gate.available.value = false
  await flushPromises()
  resolveThread(thread)
  await flushPromises()
  expect(api.markMyFeedbackRead).not.toHaveBeenCalled()
  expect(api.getMyFeedbackThread).toHaveBeenCalledTimes(1)
})

it('列表请求在途期间不可用：释放加载态并在恢复后重试', async () => {
  api.listMyFeedback.mockImplementationOnce(() => new Promise(() => {}))
  mountSection()
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenCalledTimes(1)
  gate.available.value = false
  await flushPromises()
  gate.available.value = true
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenCalledTimes(2)
})

it('线程请求在途期间不可用：释放线程加载态并在恢复后重试', async () => {
  const wrapper = mountSection()
  await flushPromises()
  api.getMyFeedbackThread.mockImplementationOnce(() => new Promise(() => {}))
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  expect(api.getMyFeedbackThread).toHaveBeenCalledTimes(1)
  gate.available.value = false
  await flushPromises()
  gate.available.value = true
  await flushPromises()
  // 第 2 次是恢复后的重试；第 3 次是该线程的已读后权威回读
  expect(api.getMyFeedbackThread.mock.calls.length).toBeGreaterThanOrEqual(2)
  expect(api.getMyFeedbackThread).toHaveBeenCalledTimes(3)
})

it('回复 POST 成功但线程刷新挂起：立即释放输入框', async () => {
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  // 打开线程的读取完成后，再让发送后的回读挂起（GET 从不返回）
  api.getMyFeedbackThread.mockImplementation(() => new Promise(() => {}))
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('another')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  expect(api.createMyFeedbackReply).toHaveBeenCalledTimes(1)
  // POST 已成功，后续线程回读挂起不能把输入框锁死
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').attributes('disabled')).toBeUndefined()
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').element.value).toBe('')
})

it('回复 POST 在途期间不可用：释放发送态、保留草稿并在恢复后复用幂等键', async () => {
  let resolvePost
  api.createMyFeedbackReply.mockImplementationOnce(() => new Promise(resolve => { resolvePost = resolve }))
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('draft text')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').attributes('disabled')).toBeDefined()
  gate.available.value = false
  await flushPromises()
  // 在途 POST 可能永不返回：释放发送态但保留草稿与幂等键
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').attributes('disabled')).toBeUndefined()
  expect(wrapper.get('[data-testid="my-thread-reply-input"]').element.value).toBe('draft text')
  gate.available.value = true
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  expect(api.createMyFeedbackReply).toHaveBeenCalledTimes(2)
  expect(api.createMyFeedbackReply.mock.calls[0][2]).toBe(api.createMyFeedbackReply.mock.calls[1][2])
  resolvePost({ id: '14', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'draft text', createdAt: '2026-01-05T00:00:00Z' })
  await flushPromises()
})

it('已读 POST 在途转不可用：恢复后重开线程并补做已读', async () => {
  const wrapper = mountSection()
  await flushPromises()
  api.markMyFeedbackRead.mockImplementationOnce(() => new Promise(() => {}))
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  expect(api.markMyFeedbackRead).toHaveBeenCalledTimes(1)
  gate.available.value = false
  await flushPromises()
  gate.available.value = true
  await flushPromises()
  // 线程已填充也不能跳过恢复：重开线程重新 GET 并补做已读
  expect(api.markMyFeedbackRead).toHaveBeenCalledTimes(2)
})

it('发送成功后的线程刷新被断网打断：恢复后重读线程', async () => {
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  api.getMyFeedbackThread.mockImplementationOnce(() => new Promise(() => {}))
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('another')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  expect(api.createMyFeedbackReply).toHaveBeenCalledTimes(1)
  expect(wrapper.get('[data-testid="my-thread-replies"]').text()).not.toContain('another')
  api.getMyFeedbackThread.mockResolvedValue({
    ...thread, status: 'PENDING',
    replies: [...thread.replies, { id: '13', authorRole: 'AUTHOR', authorDisplay: 'me', body: 'another', createdAt: '2026-01-04T00:00:00Z' }],
  })
  gate.available.value = false
  await flushPromises()
  gate.available.value = true
  await flushPromises()
  expect(wrapper.get('[data-testid="my-thread-replies"]').text()).toContain('another')
})

it('列表与线程同时被打断：恢复时两个分支都补做', async () => {
  api.listMyFeedback
    .mockResolvedValueOnce({ items: [row], page: 0, size: 25, totalItems: 2, totalPages: 2, hasMore: true })
    .mockImplementationOnce(() => new Promise(() => {}))
  api.markMyFeedbackRead.mockImplementationOnce(() => new Promise(() => {}))
  const wrapper = mountSection()
  await flushPromises()
  // 加载更多挂起
  await wrapper.get('[data-testid="my-feedback-more"]').trigger('click')
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenCalledTimes(2)
  // 线程已读 POST 挂起
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  expect(api.markMyFeedbackRead).toHaveBeenCalledTimes(1)
  gate.available.value = false
  await flushPromises()
  gate.available.value = true
  await flushPromises()
  // 列表按当前页补拉，线程重开并补做已读——不能只恢复其中一个
  expect(api.listMyFeedback).toHaveBeenCalledTimes(3)
  expect(api.markMyFeedbackRead).toHaveBeenCalledTimes(2)
})

it('发送成功且刷新完成后，断线恢复不重复重读线程', async () => {
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-row-7"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="my-thread-reply-input"]').setValue('done')
  await wrapper.get('[data-testid="my-thread-send"]').trigger('click')
  await flushPromises()
  const threadCalls = api.getMyFeedbackThread.mock.calls.length
  gate.available.value = false
  await flushPromises()
  gate.available.value = true
  await flushPromises()
  // 刷新已用自己的 token 结算，断线不应登记幽灵线程恢复
  expect(api.getMyFeedbackThread.mock.calls.length).toBe(threadCalls)
})

it('提交新反馈成功后刷新我的反馈列表', async () => {
  const wrapper = mountSection()
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenCalledTimes(1)
  notifySiteFeedbackCreated()
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenCalledTimes(2)
  expect(wrapper.get('[data-testid="my-feedback-row-7"]').exists()).toBe(true)
})

it('翻页被打断后恢复重放原游标页，而不是丢掉已加载页重建', async () => {
  const second = { ...row, id: '8', feedbackText: 'second page' }
  api.listMyFeedback
    .mockResolvedValueOnce({ items: [row], page: 0, size: 25, totalItems: 3, totalPages: 3, hasMore: true })
    .mockResolvedValueOnce({ items: [second], page: 1, size: 25, totalItems: 3, totalPages: 3, hasMore: true })
    .mockImplementationOnce(() => new Promise(() => {}))
  const wrapper = mountSection()
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-more"]').trigger('click')
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenCalledTimes(2)
  // 第二次翻页在途时断网
  await wrapper.get('[data-testid="my-feedback-more"]').trigger('click')
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenCalledTimes(3)
  gate.available.value = false
  await flushPromises()
  gate.available.value = true
  await flushPromises()
  // 重放被打断的第 2 页游标请求（page=2、beforeId=8），不是 load(true) 回到第 0 页
  expect(api.listMyFeedback).toHaveBeenCalledTimes(4)
  expect(api.listMyFeedback.mock.calls[3]).toEqual([2, '8'])
  expect(wrapper.get('[data-testid="my-feedback-row-7"]').exists()).toBe(true)
  expect(wrapper.get('[data-testid="my-feedback-row-8"]').exists()).toBe(true)
})

it('不可用期间手动刷新：恢复后按刷新意图重拉列表', async () => {
  const wrapper = mountSection()
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenCalledTimes(1)
  gate.available.value = false
  await flushPromises()
  await wrapper.get('[data-testid="my-feedback-refresh"]').trigger('click')
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenCalledTimes(1)
  gate.available.value = true
  await flushPromises()
  expect(api.listMyFeedback).toHaveBeenCalledTimes(2)
})
