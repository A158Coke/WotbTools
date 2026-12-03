// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { DIALOG_INLINE_KEY } from '../shared/dialog'
import AdminSiteFeedbackPage from './AdminSiteFeedbackPage.vue'

const api = vi.hoisted(() => ({
  listSiteFeedback: vi.fn(), getSiteFeedback: vi.fn(), deleteSiteFeedback: vi.fn(), updateSiteFeedbackStatus: vi.fn(),
  createAdminFeedbackReply: vi.fn(), markAdminFeedbackRead: vi.fn(),
  siteFeedbackReasons: ['BUG', 'OTHER'], siteFeedbackStatuses: ['PENDING', 'REPLIED', 'FIXED', 'CLOSED'],
}))
const gate = vi.hoisted(() => ({ status: null }))
const authenticated = ref(true)
const tokenParsed = ref({ sub: 'admin-a' })
vi.mock('../api/site-feedback.js', () => api)
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: key => key, te: () => false }) }))
vi.mock('../composables/useAuth.js', () => ({
  useAuthIdentity: () => ({ authenticated, tokenParsed }),
}))
vi.mock('../composables/useFeatureGate.js', () => ({ useFeatureGate: () => ({
  requireFeature: () => gate.status.value.available,
  availability: () => gate.status.value,
}) }))
const row = { id: '1', reasonCodes: ['BUG'], feedbackText: 'feedback', pageView: 'hof', createdAt: '2026-01-01T00:00:00Z', status: 'PENDING', hasAuthor: true, authorUsername: 'alice', authorDisplayName: null, replyCount: 0, unreadAuthorReplies: 0, replies: [] }
const globalOptions = { mocks: { $t: key => key }, provide: { [DIALOG_INLINE_KEY]: true } }
const detailStatusText = wrapper => {
  const node = wrapper.find('[data-testid="feedback-detail-status"]')
  return node.exists() ? node.text() : undefined
}
const mounted = []
const mountPage = () => {
  const wrapper = mount(AdminSiteFeedbackPage, { global: globalOptions })
  mounted.push(wrapper)
  return wrapper
}

afterEach(() => {
  // 卸载残留组件：避免它们的在途请求/结算干扰后续用例
  while (mounted.length) {
    const wrapper = mounted.pop()
    wrapper.unmount()
  }
})
beforeEach(() => {
  // reset 而非 clear：清掉上一个用例可能残留的 mockResolvedValueOnce 队列
  vi.resetAllMocks()
  Object.assign(row, { status: 'PENDING', unreadAuthorReplies: 0, replyCount: 0, replies: [] })
  gate.status = ref({ available: true, pending: false })
  authenticated.value = true
  tokenParsed.value = { sub: 'admin-a' }
  api.listSiteFeedback.mockResolvedValue({ items: [row], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  api.getSiteFeedback.mockResolvedValue(row)
  api.deleteSiteFeedback.mockResolvedValue(undefined)
  api.updateSiteFeedbackStatus.mockResolvedValue(undefined)
  api.createAdminFeedbackReply.mockResolvedValue({ id: '9', authorRole: 'ADMIN', authorDisplay: null, body: 'r', createdAt: '2026-01-02T00:00:00Z' })
  api.markAdminFeedbackRead.mockResolvedValue(undefined)
})

it('loads exactly once when initial connectivity settles online', async () => {
  gate.status.value = { available: false, pending: true }
  const wrapper = mountPage()
  await flushPromises()
  expect(api.listSiteFeedback).not.toHaveBeenCalled()
  expect(wrapper.text()).not.toContain('siteFeedback.empty')
  gate.status.value = { available: true, pending: false }
  await flushPromises()
  expect(api.listSiteFeedback).toHaveBeenCalledTimes(1)
  expect(wrapper.text()).toContain('hof')
})

it('filters by reason from the first page', async () => {
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('select').setValue('BUG')
  await flushPromises()
  expect(api.listSiteFeedback).toHaveBeenLastCalledWith(0, 'BUG')
})

it('shows details and deletes after confirmation', async () => {
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  const drawer = wrapper.get('[data-testid="admin-detail-drawer"]')
  expect(drawer.attributes('role')).toBe('dialog')
  expect(api.getSiteFeedback).toHaveBeenCalledWith('1')
  expect(drawer.get('pre').text()).toBe('feedback')
  await drawer.get('[data-testid="admin-danger-start"]').trigger('click')
  expect(api.deleteSiteFeedback).not.toHaveBeenCalled()
  await drawer.get('[data-testid="admin-danger-confirm"]').trigger('click')
  await flushPromises()
  expect(api.deleteSiteFeedback).toHaveBeenCalledWith('1')
  expect(api.listSiteFeedback).toHaveBeenCalledTimes(2)
})

it('does not send a status update when the admin feedback feature is unavailable', async () => {
  const wrapper = mountPage()
  await flushPromises()
  gate.status.value = { available: false, pending: false }
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  expect(api.updateSiteFeedbackStatus).not.toHaveBeenCalled()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('PENDING')
})

it('displays the server status, saves a confirmed change and re-reads it on refresh', async () => {
  // PATCH 成功后跟随一次权威读（抽屉关闭 → 只回填行）
  api.getSiteFeedback.mockResolvedValue({ ...row, status: 'FIXED' })
  const wrapper = mountPage()
  await flushPromises()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('PENDING')
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  expect(api.updateSiteFeedbackStatus).toHaveBeenCalledTimes(1)
  expect(api.updateSiteFeedbackStatus).toHaveBeenCalledWith('1', 'FIXED')
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('FIXED')
  api.listSiteFeedback.mockResolvedValueOnce({ items: [{ ...row, status: 'FIXED' }], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  await wrapper.findAll('button').find(button => button.text() === 'siteFeedback.refresh').trigger('click')
  await flushPromises()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('FIXED')
})

it('keeps the previous status when the server explicitly rejects the update', async () => {
  api.updateSiteFeedbackStatus.mockRejectedValueOnce({ status: 400, errorCode: 'INVALID_REQUEST' })
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  expect(api.updateSiteFeedbackStatus).toHaveBeenCalledWith('1', 'FIXED')
  expect(api.getSiteFeedback).not.toHaveBeenCalled()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('PENDING')
  expect(wrapper.find('[role="alert"]').exists()).toBe(true)
})

it('re-reads the server status when an update outcome is ambiguous', async () => {
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  api.updateSiteFeedbackStatus.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  api.getSiteFeedback.mockResolvedValueOnce({ ...row, status: 'FIXED' })
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  expect(api.updateSiteFeedbackStatus).toHaveBeenCalledTimes(1)
  expect(api.getSiteFeedback).toHaveBeenCalledTimes(2)
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('FIXED')
  expect(detailStatusText(wrapper)).toContain('siteFeedback.status.FIXED')
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
})

it('reports an unconfirmed status when reconciliation also fails', async () => {
  api.updateSiteFeedbackStatus.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  api.getSiteFeedback.mockRejectedValueOnce(new Error('offline'))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  expect(api.updateSiteFeedbackStatus).toHaveBeenCalledTimes(1)
  expect(api.getSiteFeedback).toHaveBeenCalledWith('1')
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('PENDING')
  expect(wrapper.get('[role="alert"]').text()).toContain('siteFeedback.statusUnconfirmed')
})

it('disables the status control while saving and ignores duplicate submissions', async () => {
  let resolveUpdate
  api.updateSiteFeedbackStatus.mockImplementationOnce(() => new Promise(resolve => { resolveUpdate = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  expect(wrapper.get('tbody [data-value=FIXED]').element.disabled).toBe(true)
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  expect(api.updateSiteFeedbackStatus).toHaveBeenCalledTimes(1)
  resolveUpdate()
  await flushPromises()
  expect(wrapper.get('tbody [data-value=FIXED]').element.disabled).toBe(false)
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('FIXED')
})

it('does not let a stale list response overwrite a confirmed status', async () => {
  const wrapper = mountPage()
  await flushPromises()
  let resolveList
  api.listSiteFeedback.mockImplementationOnce(() => new Promise(resolve => { resolveList = resolve }))
  await wrapper.findAll('button').find(button => button.text() === 'siteFeedback.refresh').trigger('click')
  await flushPromises()
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  resolveList({ items: [{ ...row, status: 'PENDING' }], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  await flushPromises()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('FIXED')
})

it('ignores a stale detail response that predates a confirmed status', async () => {
  let resolveDetail
  api.getSiteFeedback.mockImplementationOnce(() => new Promise(resolve => { resolveDetail = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  resolveDetail({ ...row, status: 'PENDING' })
  await flushPromises()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('FIXED')
  expect(detailStatusText(wrapper)).toContain('siteFeedback.status.FIXED')
  expect(wrapper.get('[data-testid="admin-detail-drawer"] .admin-list-pre').text()).toBe('feedback')
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
})

it('does not let a pre-update detail response overwrite the status after a list refresh', async () => {
  let resolveDetail
  api.getSiteFeedback.mockImplementationOnce(() => new Promise(resolve => { resolveDetail = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  api.listSiteFeedback.mockResolvedValueOnce({ items: [{ ...row, status: 'FIXED' }], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  await wrapper.findAll('button').find(button => button.text() === 'siteFeedback.refresh').trigger('click')
  await flushPromises()
  resolveDetail({ ...row, status: 'PENDING' })
  await flushPromises()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('FIXED')
  expect(detailStatusText(wrapper)).toContain('siteFeedback.status.FIXED')
  expect(wrapper.get('[data-testid="admin-detail-drawer"] .admin-list-pre').text()).toBe('feedback')
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  api.getSiteFeedback.mockResolvedValueOnce({ ...row, status: 'FIXED' })
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  expect(detailStatusText(wrapper)).toContain('siteFeedback.status.FIXED')
})

it('keeps another record detail loading when a status update succeeds', async () => {
  const second = { ...row, id: '2', feedbackText: 'second feedback' }
  api.listSiteFeedback.mockResolvedValueOnce({ items: [row, second], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  let resolveUpdate
  let resolveDetail
  api.updateSiteFeedbackStatus.mockImplementationOnce(() => new Promise(resolve => { resolveUpdate = resolve }))
  api.getSiteFeedback.mockImplementationOnce(() => new Promise(resolve => { resolveDetail = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(1).trigger('click')
  await flushPromises()
  expect(api.getSiteFeedback).toHaveBeenCalledWith('2')
  resolveUpdate()
  await flushPromises()
  resolveDetail({ ...second, feedbackText: 'second exact feedback', status: 'PENDING' })
  await flushPromises()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('FIXED')
  expect(detailStatusText(wrapper)).toContain('siteFeedback.status.PENDING')
  expect(wrapper.get('pre').text()).toBe('second exact feedback')
})

it('keeps another record detail loading when an ambiguous status is reconciled', async () => {
  const second = { ...row, id: '2', feedbackText: 'second feedback' }
  api.listSiteFeedback.mockResolvedValueOnce({ items: [row, second], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  api.updateSiteFeedbackStatus.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  let resolveReadback
  let resolveDetail
  api.getSiteFeedback
    .mockImplementationOnce(() => new Promise(resolve => { resolveReadback = resolve }))
    .mockImplementationOnce(() => new Promise(resolve => { resolveDetail = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  expect(api.getSiteFeedback).toHaveBeenCalledWith('1')
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(1).trigger('click')
  await flushPromises()
  expect(api.getSiteFeedback).toHaveBeenCalledWith('2')
  resolveReadback({ ...row, status: 'FIXED' })
  await flushPromises()
  resolveDetail({ ...second, feedbackText: 'second exact feedback', status: 'PENDING' })
  await flushPromises()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('FIXED')
  expect(detailStatusText(wrapper)).toContain('siteFeedback.status.PENDING')
  expect(wrapper.get('pre').text()).toBe('second exact feedback')
})

it('关闭抽屉后迟到的 PATCH 只做行回填，不重发详情读取也不把错误写进列表页', async () => {
  let resolveUpdate
  let resolveDetail
  api.updateSiteFeedbackStatus.mockImplementationOnce(() => new Promise(resolve => { resolveUpdate = resolve }))
  api.getSiteFeedback.mockImplementationOnce(() => new Promise(resolve => { resolveDetail = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  expect(api.getSiteFeedback).toHaveBeenCalledTimes(1)
  await wrapper.get('[data-testid="admin-drawer-close"]').trigger('click')
  resolveUpdate()
  resolveDetail({ ...row, status: 'PENDING' })
  await flushPromises()
  // 已关闭的详情不再读取；PATCH 成功后仍有一次后台行回填（第二个 GET）
  expect(api.getSiteFeedback).toHaveBeenCalledTimes(2)
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
})

it('卸载后迟到的 PATCH 不再重发详情读取', async () => {
  let resolveUpdate
  api.updateSiteFeedbackStatus.mockImplementationOnce(() => new Promise(resolve => { resolveUpdate = resolve }))
  api.getSiteFeedback.mockImplementationOnce(() => new Promise(() => {}))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  expect(api.getSiteFeedback).toHaveBeenCalledTimes(1)
  wrapper.unmount()
  resolveUpdate()
  await flushPromises()
  expect(api.getSiteFeedback).toHaveBeenCalledTimes(1)
})

it('发送管理员回复后行状态变为 REPLIED 并刷新线程', async () => {
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  api.getSiteFeedback.mockResolvedValueOnce({ ...row, status: 'REPLIED', replyCount: 1, unreadAuthorReplies: 0, replies: [{ id: '9', authorRole: 'ADMIN', authorDisplay: null, body: 'r', createdAt: '2026-01-02T00:00:00Z' }] })
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('已收到')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  expect(api.createAdminFeedbackReply).toHaveBeenCalledWith('1', '已收到', expect.any(String))
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('REPLIED')
  expect(wrapper.find('[data-testid="feedback-thread"]').exists()).toBe(true)
})

it('详情成功加载且停留时才推进已读，位置为最后一条作者回复', async () => {
  const detail = { ...row, unreadAuthorReplies: 2, replies: [
    { id: '31', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'first', createdAt: '2026-01-02T00:00:00Z' },
    { id: '32', authorRole: 'ADMIN', authorDisplay: null, body: 'reply', createdAt: '2026-01-03T00:00:00Z' },
    { id: '33', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'second', createdAt: '2026-01-04T00:00:00Z' },
  ] }
  api.listSiteFeedback.mockResolvedValue({ items: [{ ...row, unreadAuthorReplies: 2 }], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  // 第二次 GET 是已读 POST 后的权威回读：服务端此时未读为 0（无新回复）
  api.getSiteFeedback.mockResolvedValueOnce(detail).mockResolvedValueOnce({ ...detail, unreadAuthorReplies: 0 })
  const wrapper = mountPage()
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-unread-chip"]').text()).toBe('2')
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  expect(api.markAdminFeedbackRead).toHaveBeenCalledWith('1', '33')
  expect(wrapper.find('[data-testid="feedback-unread-chip"]').exists()).toBe(false)
})

it('没有作者回复时不发送已读请求', async () => {
  api.listSiteFeedback.mockResolvedValue({ items: [{ ...row, unreadAuthorReplies: 1 }], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  api.getSiteFeedback.mockResolvedValue({ ...row, unreadAuthorReplies: 1, replies: [{ id: '41', authorRole: 'ADMIN', authorDisplay: null, body: 'reply', createdAt: '2026-01-02T00:00:00Z' }] })
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  expect(api.markAdminFeedbackRead).not.toHaveBeenCalled()
})

it('列表缓存未读为 0 而详情权威未读为正时仍推进已读', async () => {
  // 作者回复在列表加载之后、详情打开之前到达：缓存的 unreadAuthorReplies 仍是 0
  api.listSiteFeedback.mockResolvedValue({ items: [row], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  const detail = { ...row, unreadAuthorReplies: 1, replies: [
    { id: '51', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'late', createdAt: '2026-01-04T00:00:00Z' },
  ] }
  api.getSiteFeedback.mockResolvedValueOnce(detail).mockResolvedValueOnce({ ...detail, unreadAuthorReplies: 0 })
  const wrapper = mountPage()
  await flushPromises()
  expect(wrapper.find('[data-testid="feedback-unread-chip"]').exists()).toBe(false)
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  expect(api.markAdminFeedbackRead).toHaveBeenCalledWith('1', '51')
  expect(wrapper.find('[data-testid="feedback-unread-chip"]').exists()).toBe(false)
})

it('读 POST 期间新到的作者回复保持服务端未读', async () => {
  api.listSiteFeedback.mockResolvedValue({ items: [{ ...row, unreadAuthorReplies: 1 }], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  const detail = { ...row, unreadAuthorReplies: 1, replies: [
    { id: '81', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'first', createdAt: '2026-01-04T00:00:00Z' },
  ] }
  // 已读 POST 完成后的回读：POST 期间又到了一条作者回复，服务端未读数仍为 1
  api.getSiteFeedback.mockResolvedValueOnce(detail).mockResolvedValueOnce({ ...detail, replies: [
    ...detail.replies,
    { id: '82', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'during read', createdAt: '2026-01-05T00:00:00Z' },
  ] })
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  expect(api.markAdminFeedbackRead).toHaveBeenCalledWith('1', '81')
  // 不能本地清零：迟到的作者回复必须保持可见
  expect(wrapper.get('[data-testid="feedback-unread-chip"]').text()).toBe('1')
})

it('详情加载失败时保留未读角标且不推进已读', async () => {
  api.listSiteFeedback.mockResolvedValue({ items: [{ ...row, unreadAuthorReplies: 2 }], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  api.getSiteFeedback.mockRejectedValue(new TypeError('offline'))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  expect(api.markAdminFeedbackRead).not.toHaveBeenCalled()
  expect(wrapper.get('[data-testid="feedback-unread-chip"]').exists()).toBe(true)
})

it('发送回复期间切换到另一条反馈时不为旧条目重读详情，但会回读列表行', async () => {
  const second = { ...row, id: '2', feedbackText: 'second' }
  api.listSiteFeedback.mockResolvedValue({ items: [row, second], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  let resolveReply
  api.createAdminFeedbackReply.mockImplementationOnce(() => new Promise(resolve => { resolveReply = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  expect(api.getSiteFeedback).toHaveBeenCalledWith('1')
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('pending reply')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(1).trigger('click')
  await flushPromises()
  expect(api.getSiteFeedback).toHaveBeenCalledWith('2')
  resolveReply({ id: '9', authorRole: 'ADMIN', authorDisplay: null, body: 'r', createdAt: '2026-01-02T00:00:00Z' })
  await flushPromises()
  // 不再重读旧条目的详情；改为一次后台行回读（第 3 次 GET）
  expect(api.getSiteFeedback).toHaveBeenCalledTimes(3)
  expect(api.getSiteFeedback).toHaveBeenLastCalledWith('1')
})

it('匿名历史反馈不显示回复输入，显示匿名提示', async () => {
  api.getSiteFeedback.mockResolvedValue({ ...row, hasAuthor: false, authorUsername: null, authorDisplayName: null })
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  expect(wrapper.find('[data-testid="feedback-reply-form"]').exists()).toBe(false)
  expect(wrapper.get('[data-testid="feedback-anonymous-hint"]').text()).toBe('siteFeedback.anonymousHint')
})

it('管理员回复保留首尾空白，并按 Unicode 码点判定上限', async () => {
  api.getSiteFeedback.mockResolvedValue({ ...row, unreadAuthorReplies: 1, replies: [
    { id: '61', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'q', createdAt: '2026-01-02T00:00:00Z' },
  ] })
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  const input = wrapper.get('[data-testid="feedback-reply-input"]')
  await input.setValue('  indented\nline  ')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  expect(api.createAdminFeedbackReply).toHaveBeenCalledWith('1', '  indented\nline  ', expect.any(String))
  await input.setValue('😀'.repeat(4000))
  expect(wrapper.get('[data-testid="feedback-reply-send"]').attributes('disabled')).toBeUndefined()
  await input.setValue('😀'.repeat(4001))
  expect(wrapper.get('[data-testid="feedback-reply-send"]').attributes('disabled')).toBeDefined()
  expect(wrapper.text()).toContain('siteFeedback.tooLong')
})

it('发送回复后列表行状态与回复数以刷新详情为准', async () => {
  api.listSiteFeedback.mockResolvedValue({ items: [{ ...row, replyCount: 1 }], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  const initial = { ...row, status: 'PENDING', replyCount: 1, unreadAuthorReplies: 0, replies: [
    { id: '71', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'q', createdAt: '2026-01-02T00:00:00Z' },
  ] }
  // 管理员 POST 之后、详情刷新之前作者又回了一条：权威详情为 PENDING、3 条回复、未读 1
  const refreshed = { ...row, status: 'PENDING', replyCount: 3, unreadAuthorReplies: 1, replies: [
    { id: '71', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'q', createdAt: '2026-01-02T00:00:00Z' },
    { id: '72', authorRole: 'ADMIN', authorDisplay: null, body: 'admin answer', createdAt: '2026-01-03T00:00:00Z' },
    { id: '73', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'during refresh', createdAt: '2026-01-04T00:00:00Z' },
  ] }
  api.getSiteFeedback.mockResolvedValueOnce(initial).mockResolvedValueOnce(refreshed)
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('admin answer')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  // 不得保留本地 REPLIED/+1/0：行同步权威详情
  expect(wrapper.get('[data-testid="feedback-unread-chip"]').text()).toBe('1')
  expect(detailStatusText(wrapper)).toContain('siteFeedback.status.PENDING')
})

it('同反馈重开时倒序完成的已读回查不会写回旧未读', async () => {
  const detail = { ...row, unreadAuthorReplies: 1, replies: [
    { id: '81', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'first', createdAt: '2026-01-04T00:00:00Z' },
  ] }
  const pendingA = {}
  const pendingB = {}
  api.listSiteFeedback.mockResolvedValue({ items: [{ ...row, unreadAuthorReplies: 1, replyCount: 1 }], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  api.getSiteFeedback
    .mockResolvedValueOnce(detail)
    .mockImplementationOnce(() => new Promise(resolve => { pendingA.resolve = resolve }))
    .mockImplementationOnce(() => new Promise(resolve => { pendingB.resolve = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  // 第一次已读回查（A）挂起；重开同一条反馈发起第二次详情加载（B）
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  pendingB.resolve({ ...detail, unreadAuthorReplies: 0 })
  await flushPromises()
  expect(wrapper.find('[data-testid="feedback-unread-chip"]').exists()).toBe(false)
  // 较早发起的回查（A）此刻才返回旧快照：必须被共享代次守卫丢弃
  pendingA.resolve(detail)
  await flushPromises()
  expect(wrapper.find('[data-testid="feedback-unread-chip"]').exists()).toBe(false)
})

it('已读 POST 挂起时打开另一条反馈，旧条目的静默回查不作废新抽屉加载', async () => {
  const detailA = { ...row, unreadAuthorReplies: 1, replyCount: 1, replies: [
    { id: '91', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'a', createdAt: '2026-01-02T00:00:00Z' },
  ] }
  const rowB = { ...row, id: '2', feedbackText: 'second feedback' }
  const detailB = { ...rowB, replies: [] }
  api.listSiteFeedback.mockResolvedValue({ items: [{ ...row, unreadAuthorReplies: 1, replyCount: 1 }, rowB], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  const pendingRead = {}
  const pendingB = {}
  api.markAdminFeedbackRead.mockImplementationOnce(() => new Promise(resolve => { pendingRead.resolve = resolve }))
  api.getSiteFeedback
    .mockResolvedValueOnce(detailA)
    .mockImplementationOnce(() => new Promise(resolve => { pendingB.resolve = resolve }))
    .mockResolvedValueOnce(detailA) // A 的后台回查
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(0).trigger('click')
  await flushPromises()
  // A 的已读 POST 仍挂着时打开 B
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(1).trigger('click')
  await flushPromises()
  // A 的 POST 此刻返回：静默回查只回填行，不得抢占 B 的详情代次
  pendingRead.resolve()
  await flushPromises()
  expect(api.getSiteFeedback).toHaveBeenCalledTimes(3)
  pendingB.resolve(detailB)
  await flushPromises()
  expect(wrapper.get('pre').text()).toBe('second feedback')
})

it('PATCH 先完成、旧后台回查后返回不会把状态写回旧值', async () => {
  const rowA = { ...row, unreadAuthorReplies: 1, replyCount: 1 }
  const rowB = { ...row, id: '2', feedbackText: 'second feedback' }
  const detailA = { ...rowA, replies: [
    { id: '91', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'a', createdAt: '2026-01-02T00:00:00Z' },
  ] }
  const detailB = { ...rowB, replies: [] }
  api.listSiteFeedback.mockResolvedValue({ items: [rowA, rowB], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  const pendingRead = {}
  const pendingReconcile = {}
  api.markAdminFeedbackRead.mockImplementationOnce(() => new Promise(resolve => { pendingRead.resolve = resolve }))
  api.getSiteFeedback
    .mockResolvedValueOnce(detailA)
    .mockResolvedValueOnce(detailB)
    .mockImplementationOnce(() => new Promise(resolve => { pendingReconcile.resolve = resolve }))
    .mockResolvedValueOnce({ ...detailA, status: 'FIXED' }) // PATCH 成功后的权威读
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(0).trigger('click')
  await flushPromises()
  // A 的已读 POST 挂着时切到 B
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(1).trigger('click')
  await flushPromises()
  // A 的 POST 完成 → 后台回查 A 挂起（携带旧 PENDING 快照）
  pendingRead.resolve()
  await flushPromises()
  // 管理员把 A 改为 FIXED 并收到成功（随后跟随一次权威读）
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('FIXED')
  // 旧回查此刻才返回：不得覆盖已确认状态
  pendingReconcile.resolve(detailA)
  await flushPromises()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('FIXED')
})

it('不改状态、不刷新列表时后台回查仍正常回填未读角标', async () => {
  const rowA = { ...row, unreadAuthorReplies: 1, replyCount: 1 }
  const rowB = { ...row, id: '2', feedbackText: 'second feedback', unreadAuthorReplies: 0, replyCount: 0 }
  const detailA = { ...rowA, replies: [
    { id: '91', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'a', createdAt: '2026-01-02T00:00:00Z' },
  ] }
  const detailB = { ...rowB, replies: [] }
  api.listSiteFeedback.mockResolvedValue({ items: [rowA, rowB], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  const pendingRead = {}
  const pendingReconcile = {}
  api.markAdminFeedbackRead.mockImplementationOnce(() => new Promise(resolve => { pendingRead.resolve = resolve }))
  api.getSiteFeedback
    .mockResolvedValueOnce(detailA)
    .mockResolvedValueOnce(detailB)
    .mockImplementationOnce(() => new Promise(resolve => { pendingReconcile.resolve = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-unread-chip"]').text()).toBe('1')
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(0).trigger('click')
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(1).trigger('click')
  await flushPromises()
  pendingRead.resolve()
  await flushPromises()
  // 服务端已读完成：回查返回未读 0，行必须正常回填（不能因未初始化版本被丢弃）
  pendingReconcile.resolve({ ...detailA, unreadAuthorReplies: 0 })
  await flushPromises()
  expect(wrapper.find('[data-testid="feedback-unread-chip"]').exists()).toBe(false)
})

it('列表刷新后返回的旧后台回查不会覆盖新行数据', async () => {
  const rowA = { ...row, unreadAuthorReplies: 1, replyCount: 1 }
  const rowB = { ...row, id: '2', feedbackText: 'second feedback' }
  const detailA = { ...rowA, replies: [
    { id: '91', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'a', createdAt: '2026-01-02T00:00:00Z' },
  ] }
  const detailB = { ...rowB, replies: [] }
  const staleA = { ...detailA, unreadAuthorReplies: 0, replyCount: 1 }
  api.listSiteFeedback.mockResolvedValueOnce({ items: [rowA, rowB], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  const pendingRead = {}
  const pendingReconcile = {}
  api.markAdminFeedbackRead.mockImplementationOnce(() => new Promise(resolve => { pendingRead.resolve = resolve }))
  api.getSiteFeedback
    .mockResolvedValueOnce(detailA)
    .mockResolvedValueOnce(detailB)
    .mockImplementationOnce(() => new Promise(resolve => { pendingReconcile.resolve = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(0).trigger('click')
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(1).trigger('click')
  await flushPromises()
  // A 的已读 POST 完成 → 后台回查 A 挂起
  pendingRead.resolve()
  await flushPromises()
  // 手动刷新列表：服务端已有新作者回复（未读 1、回复数 2）
  api.listSiteFeedback.mockResolvedValueOnce({ items: [{ ...rowA, unreadAuthorReplies: 1, replyCount: 2 }, rowB], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  await wrapper.findAll('button').find(button => button.text() === 'siteFeedback.refresh').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-unread-chip"]').text()).toBe('1')
  // 旧回查（未读 0 / 回复数 1）此刻才返回：不得回退新行数据
  pendingReconcile.resolve(staleA)
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-unread-chip"]').text()).toBe('1')
})

it('回复完成时已切走：不做本地 +1/REPLIED，以服务端回读校准行', async () => {
  const rowA = { ...row, unreadAuthorReplies: 0, replyCount: 1 }
  const rowB = { ...row, id: '2', feedbackText: 'second feedback', unreadAuthorReplies: 0, replyCount: 0 }
  const detailA = { ...rowA, replies: [
    { id: '91', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'a', createdAt: '2026-01-02T00:00:00Z' },
  ] }
  const detailB = { ...rowB, replies: [] }
  api.listSiteFeedback.mockResolvedValue({ items: [rowA, rowB], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  const pendingReply = {}
  const pendingReconcile = {}
  api.createAdminFeedbackReply.mockImplementationOnce(() => new Promise(resolve => { pendingReply.resolve = resolve }))
  api.getSiteFeedback
    .mockResolvedValueOnce(detailA)
    .mockResolvedValueOnce(detailB)
    .mockImplementationOnce(() => new Promise(resolve => { pendingReconcile.resolve = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(0).trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('answer')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  // 回复挂起期间切到 B
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(1).trigger('click')
  await flushPromises()
  pendingReply.resolve({ id: '92', authorRole: 'ADMIN', authorDisplay: null, body: 'answer', createdAt: '2026-01-03T00:00:00Z' })
  await flushPromises()
  // 服务端权威：作者随后又回复 → PENDING/3 条/未读 1（本地硬编码会写成 REPLIED/+1/0）
  pendingReconcile.resolve({ ...detailA, status: 'PENDING', replyCount: 3, unreadAuthorReplies: 1 })
  await flushPromises()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('PENDING')
  expect(wrapper.get('[data-testid="feedback-unread-chip"]').text()).toBe('1')
})

it('整表旧响应晚到不会覆盖已应用的行级新结果，并重新对账', async () => {
  const rowA = { ...row, unreadAuthorReplies: 0, replyCount: 1 }
  const rowB = { ...row, id: '2', feedbackText: 'second feedback', unreadAuthorReplies: 0, replyCount: 0 }
  const detailA = { ...rowA, unreadAuthorReplies: 1, replies: [
    { id: '91', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'a', createdAt: '2026-01-02T00:00:00Z' },
  ] }
  const detailB = { ...rowB, replies: [] }
  const fresh = { ...detailA, status: 'PENDING', replyCount: 2, unreadAuthorReplies: 1 }
  api.listSiteFeedback.mockResolvedValueOnce({ items: [rowA, rowB], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  const pendingRead = {}
  const pendingReconcile = {}
  const pendingList = {}
  api.markAdminFeedbackRead.mockImplementationOnce(() => new Promise(resolve => { pendingRead.resolve = resolve }))
  api.getSiteFeedback
    .mockResolvedValueOnce(detailA)
    .mockResolvedValueOnce(detailB)
    .mockImplementationOnce(() => new Promise(resolve => { pendingReconcile.resolve = resolve }))
    .mockResolvedValueOnce(fresh) // 列表返回后对受影响行的重新对账
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(0).trigger('click')
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(1).trigger('click')
  await flushPromises()
  // 整表刷新请求先挂起（携带旧快照）
  api.listSiteFeedback.mockImplementationOnce(() => new Promise(resolve => { pendingList.resolve = resolve }))
  await wrapper.findAll('button').find(button => button.text() === 'siteFeedback.refresh').trigger('click')
  await flushPromises()
  // 期间行级回查落地新值
  pendingRead.resolve()
  await flushPromises()
  pendingReconcile.resolve(fresh)
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-unread-chip"]').text()).toBe('1')
  // 旧列表最后返回：不得覆盖行级新结果
  pendingList.resolve({ items: [{ ...rowA, status: 'REPLIED', replyCount: 1, unreadAuthorReplies: 0 }, rowB], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-unread-chip"]').text()).toBe('1')
})

it('回复失败时已切走：不把错误显示在新抽屉的回复表单', async () => {
  const second = { ...row, id: '2', feedbackText: 'second feedback' }
  api.listSiteFeedback.mockResolvedValue({ items: [row, second], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  let rejectReply
  api.createAdminFeedbackReply.mockImplementationOnce(() => new Promise((_, reject) => { rejectReply = reject }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(0).trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('answer')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(1).trigger('click')
  await flushPromises()
  rejectReply(new TypeError('offline'))
  await flushPromises()
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
})

it('回复失败时已关闭并重开同一条：旧实例的错误不回填新抽屉', async () => {
  let rejectReply
  api.createAdminFeedbackReply.mockImplementationOnce(() => new Promise((_, reject) => { rejectReply = reject }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('answer')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await wrapper.get('[data-testid="admin-drawer-close"]').trigger('click')
  await flushPromises()
  // 重开同一条反馈：新抽屉实例
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  rejectReply(new TypeError('offline'))
  await flushPromises()
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
})

it('A 的详情失败在打开 B 后不显示在 B 的抽屉', async () => {
  const second = { ...row, id: '2', feedbackText: 'second feedback' }
  api.listSiteFeedback.mockResolvedValue({ items: [row, second], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  let rejectA
  api.getSiteFeedback
    .mockImplementationOnce(() => new Promise((_, reject) => { rejectA = reject }))
    .mockResolvedValueOnce({ ...second, replies: [] })
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(0).trigger('click') // A 请求挂起
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(1).trigger('click') // 打开 B
  await flushPromises()
  rejectA(new TypeError('offline'))
  await flushPromises()
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  expect(wrapper.get('pre').text()).toBe('second feedback')
})

it('卸载后迟到的详情不推进已读', async () => {
  let resolveDetail
  api.getSiteFeedback.mockImplementationOnce(() => new Promise(resolve => { resolveDetail = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  wrapper.unmount()
  resolveDetail({ ...row, unreadAuthorReplies: 1, replies: [
    { id: '91', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'unseen', createdAt: '2026-01-02T00:00:00Z' },
  ] })
  await flushPromises()
  expect(api.markAdminFeedbackRead).not.toHaveBeenCalled()
})

it('歧义状态回读的旧快照不覆盖期间完成的回复刷新', async () => {
  const detail = { ...row, unreadAuthorReplies: 1, replies: [
    { id: '91', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'q', createdAt: '2026-01-02T00:00:00Z' },
  ] }
  const replied = {
    ...detail, status: 'REPLIED', replyCount: 2, unreadAuthorReplies: 0,
    replies: [...detail.replies, { id: '92', authorRole: 'ADMIN', authorDisplay: null, body: 'answer', createdAt: '2026-01-03T00:00:00Z' }],
  }
  let resolveReconcile
  api.getSiteFeedback
    .mockResolvedValueOnce(detail)
    .mockImplementationOnce(() => new Promise(resolve => { resolveReconcile = resolve }))
    .mockResolvedValueOnce(replied)
  api.updateSiteFeedbackStatus.mockRejectedValueOnce(new TypeError('ambiguous'))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  // 歧义回读挂起期间完成一次管理员回复（权威状态 REPLIED）
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('answer')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('REPLIED')
  // 迟到的歧义回读返回旧 PENDING：守卫应丢弃
  resolveReconcile({ ...detail, status: 'PENDING' })
  await flushPromises()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('REPLIED')
})

it('歧义状态回读不夺取详情加载：回读失败后初次详情仍落地', async () => {
  let resolveDetail
  let rejectReconcile
  api.getSiteFeedback
    .mockImplementationOnce(() => new Promise(resolve => { resolveDetail = resolve }))
    .mockImplementationOnce(() => new Promise((_, reject) => { rejectReconcile = reject }))
  api.updateSiteFeedbackStatus.mockRejectedValueOnce(new TypeError('ambiguous'))
  const wrapper = mountPage()
  await flushPromises()
  // 打开 A：初次详情 GET 在途
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  // PATCH 网络错误触发歧义回读
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  rejectReconcile(new TypeError('offline'))
  await flushPromises()
  // 初次详情随后返回：不得被歧义回读作废（否则抽屉永远停在加载态）
  resolveDetail({ ...row, replies: [] })
  await flushPromises()
  expect(detailStatusText(wrapper)).toContain('siteFeedback.status.PENDING')
})

it('发送成功时已关闭并重开同一条：不认领新抽屉的详情刷新', async () => {
  let resolvePost
  let resolveReopen
  api.createAdminFeedbackReply.mockImplementationOnce(() => new Promise(resolve => { resolvePost = resolve }))
  const initial = { ...row, replies: [] }
  const reopened = { ...row, feedbackText: 'reopened detail', replies: [] }
  api.getSiteFeedback
    .mockResolvedValueOnce(initial)
    .mockImplementationOnce(() => new Promise(resolve => { resolveReopen = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('answer')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await wrapper.get('[data-testid="admin-drawer-close"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  // 旧实例的 POST 此时才成功：不得走本地 +1/REPLIED 前台刷新
  resolvePost({ id: '92', authorRole: 'ADMIN', authorDisplay: null, body: 'answer', createdAt: '2026-01-03T00:00:00Z' })
  await flushPromises()
  resolveReopen(reopened)
  await flushPromises()
  // 重开抽屉的详情加载必须存活并展示自己的结果
  expect(wrapper.get('pre').text()).toBe('reopened detail')
})

it('已读完成时已关闭并重开同一条：不认领新抽屉的详情加载', async () => {
  let resolveRead
  let resolveReopen
  api.markAdminFeedbackRead.mockImplementationOnce(() => new Promise(resolve => { resolveRead = resolve }))
  const detail = { ...row, unreadAuthorReplies: 1, replies: [
    { id: '91', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'q', createdAt: '2026-01-02T00:00:00Z' },
  ] }
  const reopened = { ...detail, feedbackText: 'reopened detail', unreadAuthorReplies: 0 }
  api.getSiteFeedback
    .mockResolvedValueOnce(detail)
    .mockImplementationOnce(() => new Promise(resolve => { resolveReopen = resolve }))
    .mockRejectedValueOnce(new TypeError('offline'))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="admin-drawer-close"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  // 旧实例的已读 POST 此时才完成：只能回填行，不得认领重开抽屉的在途详情
  resolveRead()
  await flushPromises()
  resolveReopen(reopened)
  await flushPromises()
  expect(wrapper.get('pre').text()).toBe('reopened detail')
})

it('A 的回复在途时关闭并打开 B：B 的回复框可用', async () => {
  const second = { ...row, id: '2', feedbackText: 'second feedback' }
  api.listSiteFeedback.mockResolvedValue({ items: [row, second], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  let resolvePost
  api.createAdminFeedbackReply.mockImplementationOnce(() => new Promise(resolve => { resolvePost = resolve }))
  api.getSiteFeedback.mockResolvedValueOnce({ ...row, replies: [] }).mockResolvedValueOnce({ ...second, replies: [] })
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(0).trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('answer')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="admin-drawer-close"]').trigger('click')
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(1).trigger('click')
  await flushPromises()
  // 切换抽屉即释放发送态：B 的输入框不等待 A
  expect(wrapper.get('[data-testid="feedback-reply-input"]').attributes('disabled')).toBeUndefined()
  resolvePost({ id: '92', authorRole: 'ADMIN', authorDisplay: null, body: 'answer', createdAt: '2026-01-03T00:00:00Z' })
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-reply-input"]').attributes('disabled')).toBeUndefined()
})

it('A 的发送晚到不清 B 的草稿（B 正在发送）', async () => {
  const second = { ...row, id: '2', feedbackText: 'second feedback' }
  api.listSiteFeedback.mockResolvedValue({ items: [row, second], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  let resolveA
  let resolveB
  api.createAdminFeedbackReply
    .mockImplementationOnce(() => new Promise(resolve => { resolveA = resolve }))
    .mockImplementationOnce(() => new Promise(resolve => { resolveB = resolve }))
  api.getSiteFeedback.mockResolvedValueOnce({ ...row, replies: [] }).mockResolvedValueOnce({ ...second, replies: [] })
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(0).trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('A draft')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="admin-drawer-close"]').trigger('click')
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(1).trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('B draft')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  // A 先成功：不得清 B 的草稿，也不得解除 B 的发送态
  resolveA({ id: '92', authorRole: 'ADMIN', authorDisplay: null, body: 'A draft', createdAt: '2026-01-03T00:00:00Z' })
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-reply-input"]').element.value).toBe('B draft')
  expect(wrapper.get('[data-testid="feedback-reply-input"]').attributes('disabled')).toBeDefined()
  resolveB({ id: '93', authorRole: 'ADMIN', authorDisplay: null, body: 'B draft', createdAt: '2026-01-03T00:00:01Z' })
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-reply-input"]').element.value).toBe('')
  expect(wrapper.get('[data-testid="feedback-reply-input"]').attributes('disabled')).toBeUndefined()
})

it('管理员发送失败后重试同一草稿复用同一幂等键', async () => {
  api.createAdminFeedbackReply
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce({ id: '98', authorRole: 'ADMIN', authorDisplay: null, body: 'retry me', createdAt: '2026-01-03T00:00:00Z' })
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('retry me')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  expect(api.createAdminFeedbackReply).toHaveBeenCalledTimes(2)
  expect(api.createAdminFeedbackReply.mock.calls[0][2]).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
  expect(api.createAdminFeedbackReply.mock.calls[0][2]).toBe(api.createAdminFeedbackReply.mock.calls[1][2])
})

it('A 的状态 PATCH 失败不显示在已切到的 B', async () => {
  const second = { ...row, id: '2', feedbackText: 'second feedback' }
  api.listSiteFeedback.mockResolvedValue({ items: [row, second], page: 0, size: 25, totalItems: 2, totalPages: 1 })
  let rejectStatus
  api.updateSiteFeedbackStatus.mockImplementationOnce(() => new Promise((_, reject) => { rejectStatus = reject }))
  api.getSiteFeedback.mockResolvedValueOnce({ ...row, replies: [] }).mockResolvedValueOnce({ ...second, replies: [] })
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  await wrapper.findAll('[data-testid="feedback-row-open"]').at(1).trigger('click')
  await flushPromises()
  rejectStatus({ status: 400, errorCode: 'INVALID_REQUEST' })
  await flushPromises()
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
})

it('状态成功且初次详情在途时只发起一次替换刷新', async () => {
  let resolveUpdate
  let resolveInitial
  api.updateSiteFeedbackStatus.mockImplementationOnce(() => new Promise(resolve => { resolveUpdate = resolve }))
  api.getSiteFeedback
    .mockImplementationOnce(() => new Promise(resolve => { resolveInitial = resolve }))
    .mockResolvedValueOnce({ ...row, status: 'FIXED', replies: [] })
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  resolveUpdate()
  await flushPromises()
  // applyStatus 已通过 pendingDetailId 分支接管一次替换刷新，不得再发第二次
  expect(api.getSiteFeedback).toHaveBeenCalledTimes(2)
  resolveInitial({ ...row, status: 'PENDING', replies: [] })
  await flushPromises()
  expect(detailStatusText(wrapper)).toContain('siteFeedback.status.FIXED')
})

it('功能不可用打开详情不留加载态，恢复后补拉', async () => {
  const wrapper = mountPage()
  await flushPromises()
  gate.status.value = { available: false, pending: false }
  await flushPromises()
  api.getSiteFeedback.mockClear()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  expect(api.getSiteFeedback).not.toHaveBeenCalled()
  // 抽屉显示 offline 错误而不是永久加载
  expect(wrapper.find('[role="alert"]').exists()).toBe(true)
  expect(wrapper.text()).not.toContain('siteFeedback.loading')
  gate.status.value = { available: true, pending: false }
  await flushPromises()
  expect(api.getSiteFeedback).toHaveBeenCalledTimes(1)
  expect(detailStatusText(wrapper)).toContain('siteFeedback.status.PENDING')
})

it('管理员账号替换重置抽屉与发送态，旧请求不落到新账号', async () => {
  let resolvePost
  api.createAdminFeedbackReply.mockImplementationOnce(() => new Promise(resolve => { resolvePost = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('A draft')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  tokenParsed.value = { sub: 'admin-b' }
  await flushPromises()
  expect(api.listSiteFeedback).toHaveBeenCalledTimes(2)
  expect(wrapper.find('[data-testid="feedback-reply-input"]').exists()).toBe(false)
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-reply-input"]').attributes('disabled')).toBeUndefined()
  resolvePost({ id: '92', authorRole: 'ADMIN', authorDisplay: null, body: 'A draft', createdAt: '2026-01-03T00:00:00Z' })
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-reply-input"]').element.value).toBe('')
})

it('管理员详情 GET 在途期间不可用：恢复后重新补拉', async () => {
  api.getSiteFeedback.mockImplementationOnce(() => new Promise(() => {}))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  expect(api.getSiteFeedback).toHaveBeenCalledTimes(1)
  gate.status.value = { available: false, pending: false }
  await flushPromises()
  gate.status.value = { available: true, pending: false }
  await flushPromises()
  expect(api.getSiteFeedback).toHaveBeenCalledTimes(2)
  expect(detailStatusText(wrapper)).toContain('siteFeedback.status.PENDING')
})

it('旧账号的删除成功续体不关闭新账号已打开的抽屉', async () => {
  let resolveDelete
  api.deleteSiteFeedback.mockImplementationOnce(() => new Promise(resolve => { resolveDelete = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="admin-danger-start"]').trigger('click')
  await wrapper.get('[data-testid="admin-danger-confirm"]').trigger('click')
  await flushPromises()
  tokenParsed.value = { sub: 'admin-b' }
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  const listCalls = api.listSiteFeedback.mock.calls.length
  resolveDelete()
  await flushPromises()
  // 旧账号的删除回调不得关闭新账号的抽屉，也不得替它刷新列表
  expect(wrapper.find('[data-testid="admin-detail-drawer"]').exists()).toBe(true)
  expect(api.listSiteFeedback).toHaveBeenCalledTimes(listCalls)
})

it('旧账号的状态 PATCH 成功不落地到新账号的抽屉', async () => {
  let resolveUpdate
  api.updateSiteFeedbackStatus.mockImplementationOnce(() => new Promise(resolve => { resolveUpdate = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  tokenParsed.value = { sub: 'admin-b' }
  await flushPromises()
  // B 的详情快照为 PENDING；旧续体若落地会先把抽屉改成 FIXED 并重发详情读取
  api.getSiteFeedback.mockResolvedValueOnce({ ...row, replies: [] })
    .mockImplementationOnce(() => new Promise(() => {}))
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  resolveUpdate()
  await flushPromises()
  expect(detailStatusText(wrapper)).toContain('siteFeedback.status.PENDING')
  expect(api.getSiteFeedback).toHaveBeenCalledTimes(1)
})

it('状态 PATCH 在途转不可用：释放状态控件且旧响应不落地', async () => {
  let resolveUpdate
  api.updateSiteFeedbackStatus.mockImplementationOnce(() => new Promise(resolve => { resolveUpdate = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('tbody [data-value=FIXED]').trigger('click')
  await flushPromises()
  expect(wrapper.get('tbody [data-value=FIXED]').element.disabled).toBe(true)
  gate.status.value = { available: false, pending: false }
  await flushPromises()
  expect(wrapper.get('tbody [data-value=FIXED]').element.disabled).toBe(false)
  resolveUpdate()
  await flushPromises()
  expect(wrapper.get('tbody [aria-checked=true]').attributes('data-value')).toBe('PENDING')
  expect(api.getSiteFeedback).not.toHaveBeenCalled()
})

it('列表 GET 在途期间不可用：释放加载态并在恢复后重新拉取', async () => {
  api.listSiteFeedback.mockImplementationOnce(() => new Promise(() => {}))
  const wrapper = mountPage()
  await flushPromises()
  expect(api.listSiteFeedback).toHaveBeenCalledTimes(1)
  expect(wrapper.text()).toContain('siteFeedback.loading')
  gate.status.value = { available: false, pending: false }
  await flushPromises()
  expect(wrapper.text()).not.toContain('siteFeedback.loading')
  gate.status.value = { available: true, pending: false }
  await flushPromises()
  expect(api.listSiteFeedback).toHaveBeenCalledTimes(2)
})

it('管理员已读 POST 在途转不可用：恢复后重读详情并补做已读', async () => {
  const withUnread = {
    ...row, unreadAuthorReplies: 1,
    replies: [{ id: '11', authorRole: 'AUTHOR', authorDisplay: 'alice', body: 'x', createdAt: '2026-01-02T00:00:00Z' }],
  }
  api.getSiteFeedback.mockResolvedValue(withUnread)
  api.markAdminFeedbackRead.mockImplementationOnce(() => new Promise(() => {}))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  expect(api.markAdminFeedbackRead).toHaveBeenCalledTimes(1)
  gate.status.value = { available: false, pending: false }
  await flushPromises()
  gate.status.value = { available: true, pending: false }
  await flushPromises()
  expect(api.markAdminFeedbackRead).toHaveBeenCalledTimes(2)
})

it('管理员回复 POST 成功但详情刷新挂起：立即释放输入框', async () => {
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  // 打开详情的读取完成后，让发送成功后的刷新挂起
  api.getSiteFeedback.mockImplementationOnce(() => new Promise(() => {}))
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('reply text')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  expect(api.createAdminFeedbackReply).toHaveBeenCalledTimes(1)
  expect(wrapper.get('[data-testid="feedback-reply-input"]').attributes('disabled')).toBeUndefined()
  expect(wrapper.get('[data-testid="feedback-reply-input"]').element.value).toBe('')
})

it('管理员回复 POST 在途转不可用：释放发送态并保留草稿', async () => {
  let resolvePost
  api.createAdminFeedbackReply.mockImplementationOnce(() => new Promise(resolve => { resolvePost = resolve }))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('draft text')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-reply-input"]').attributes('disabled')).toBeDefined()
  gate.status.value = { available: false, pending: false }
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-reply-input"]').attributes('disabled')).toBeUndefined()
  expect(wrapper.get('[data-testid="feedback-reply-input"]').element.value).toBe('draft text')
  gate.status.value = { available: true, pending: false }
  await flushPromises()
  resolvePost({ id: '93', authorRole: 'ADMIN', authorDisplay: null, body: 'draft text', createdAt: '2026-01-04T00:00:00Z' })
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-reply-input"]').element.value).toBe('draft text')
})

it('分页 GET 在途转不可用：恢复后按当前页与筛选重新拉取', async () => {
  api.listSiteFeedback
    .mockResolvedValueOnce({ items: [row], page: 0, size: 25, totalItems: 2, totalPages: 2 })
    .mockImplementationOnce(() => new Promise(() => {}))
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.findAll('button').find(button => button.text() === 'siteFeedback.next').trigger('click')
  await flushPromises()
  expect(api.listSiteFeedback).toHaveBeenCalledTimes(2)
  gate.status.value = { available: false, pending: false }
  await flushPromises()
  gate.status.value = { available: true, pending: false }
  await flushPromises()
  expect(api.listSiteFeedback).toHaveBeenCalledTimes(3)
  expect(api.listSiteFeedback.mock.calls[2]).toEqual([1, ''])
  expect(wrapper.text()).toContain('feedback')
})

it('管理员同一抽屉连续成功发送同文本使用不同幂等键', async () => {
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('same text')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('same text')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  expect(api.createAdminFeedbackReply).toHaveBeenCalledTimes(2)
  expect(api.createAdminFeedbackReply.mock.calls[0][2])
    .not.toBe(api.createAdminFeedbackReply.mock.calls[1][2])
})

it('管理员发送成功后的详情刷新被断网打断：恢复后重读', async () => {
  const updated = {
    ...row, status: 'REPLIED', replyCount: 1,
    replies: [{ id: '12', authorRole: 'ADMIN', authorDisplay: null, body: 'accepted', createdAt: '2026-01-03T00:00:00Z' }],
  }
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  api.getSiteFeedback.mockImplementationOnce(() => new Promise(() => {}))
  await wrapper.get('[data-testid="feedback-reply-input"]').setValue('accepted')
  await wrapper.get('[data-testid="feedback-reply-send"]').trigger('click')
  await flushPromises()
  expect(api.createAdminFeedbackReply).toHaveBeenCalledTimes(1)
  expect(wrapper.find('[data-testid="feedback-thread"]').exists()).toBe(false)
  api.getSiteFeedback.mockResolvedValue(updated)
  gate.status.value = { available: false, pending: false }
  await flushPromises()
  gate.status.value = { available: true, pending: false }
  await flushPromises()
  expect(wrapper.get('[data-testid="feedback-thread"]').text()).toContain('accepted')
})

it('删除已提交但响应丢失：恢复后列表移除并关闭抽屉', async () => {
  let resolveDelete
  api.deleteSiteFeedback.mockImplementationOnce(() => new Promise(resolve => { resolveDelete = resolve }))
  api.listSiteFeedback
    .mockResolvedValue({ items: [], page: 0, size: 25, totalItems: 0, totalPages: 0 })
    .mockResolvedValueOnce({ items: [row], page: 0, size: 25, totalItems: 1, totalPages: 1 })
  api.getSiteFeedback
    .mockResolvedValueOnce(row)
    .mockRejectedValueOnce({ status: 404, errorCode: 'RESOURCE_NOT_FOUND' })
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.get('[data-testid="feedback-row-open"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="admin-danger-start"]').trigger('click')
  await wrapper.get('[data-testid="admin-danger-confirm"]').trigger('click')
  await flushPromises()
  // DELETE 已提交但响应永不返回，期间断网
  gate.status.value = { available: false, pending: false }
  await flushPromises()
  gate.status.value = { available: true, pending: false }
  await flushPromises()
  // 恢复列表已无该行，详情权威 404：抽屉必须关闭，不能留下永久错误态
  expect(wrapper.find('[data-testid="admin-detail-drawer"]').exists()).toBe(false)
  resolveDelete(undefined)
  await flushPromises()
})

it('功能不可用期间改筛选：恢复后按新筛选补拉', async () => {
  const wrapper = mountPage()
  await flushPromises()
  expect(api.listSiteFeedback).toHaveBeenCalledTimes(1)
  gate.status.value = { available: false, pending: false }
  await flushPromises()
  // 不可用时切筛选：请求被 fail-closed 拦下，但必须登记恢复意图
  await wrapper.get('[data-testid="feedback-reason-filter"]').setValue('BUG')
  await flushPromises()
  expect(api.listSiteFeedback).toHaveBeenCalledTimes(1)
  gate.status.value = { available: true, pending: false }
  await flushPromises()
  expect(api.listSiteFeedback).toHaveBeenCalledTimes(2)
  expect(api.listSiteFeedback.mock.calls[1]).toEqual([0, 'BUG'])
})
