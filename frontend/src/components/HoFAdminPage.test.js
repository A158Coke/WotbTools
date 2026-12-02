// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileStyle, parse } from 'vue/compiler-sfc'
import HoFAdminPage from './HoFAdminPage.vue'
import HoFAdminBulkDeleteDialog from './HoFAdminBulkDeleteDialog.vue'
import HoFAdminModeration from './HoFAdminModeration.vue'
import HoFAdminRecords from './HoFAdminRecords.vue'
import VehiclePicker from './VehiclePicker.vue'
import { HOF_PENDING_COUNT_KEY } from '../shared/hofPendingCount.js'
import { DIALOG_INLINE_KEY } from '../shared/dialog.js'

async function pressEscape() {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await flushPromises()
}

const api = vi.hoisted(() => ({
  login: vi.fn(() => Promise.resolve(undefined))
}))

const hofAdminApi = vi.hoisted(() => ({
  hofAdminList: vi.fn(() => Promise.resolve({ items: [], page: 1, size: 50, totalItems: 0, totalPages: 0 })),
  hofAdminVehicleOptions: vi.fn(() => Promise.resolve([])),
  hofAdminAudit: vi.fn(() => Promise.resolve({ items: [], page: 1, size: 50, totalItems: 0, totalPages: 0 })),
  hofAdminDelete: vi.fn(() => Promise.resolve(undefined)),
  hofAdminDownload: vi.fn(() => Promise.resolve(undefined)),
  hofAdminBulkDeleteRecords: vi.fn(() => Promise.resolve({ requested: 0, deleted: 0, failed: 0, results: [] })),
  hofAdminHundredList: vi.fn(() => Promise.resolve({ items: [], page: 1, size: 50, totalItems: 0, totalPages: 0 })),
  hofAdminHundredDetail: vi.fn(() => Promise.resolve({})),
  hofAdminHundredApprove: vi.fn(() => Promise.resolve({ status: 'CURRENT' })),
  hofAdminHundredReject: vi.fn(() => Promise.resolve({ status: 'REJECTED' })),
  hofAdminHundredDelete: vi.fn(() => Promise.resolve(undefined)),
  hofAdminBulkDeleteHundred: vi.fn(() => Promise.resolve({ requested: 0, deleted: 0, failed: 0, results: [] })),
  hofAdminHundredReplays: vi.fn(() => Promise.resolve([])),
  hofAdminHundredReplayDownload: vi.fn(() => Promise.resolve(undefined)),
  hofAdminMark3List: vi.fn(() => Promise.resolve({ items: [], page: 1, size: 50, totalItems: 0, totalPages: 0 })),
  hofAdminMark3Detail: vi.fn(() => Promise.resolve({})),
  hofAdminMark3Approve: vi.fn(() => Promise.resolve({ status: 'CURRENT' })),
  hofAdminMark3Reject: vi.fn(() => Promise.resolve({ status: 'REJECTED' })),
  hofAdminMark3Delete: vi.fn(() => Promise.resolve(undefined)),
  hofAdminBulkDeleteMark3: vi.fn(() => Promise.resolve({ requested: 0, deleted: 0, failed: 0, results: [] })),
  hofAdminMark3Replays: vi.fn(() => Promise.resolve([])),
  hofAdminMark3ReplayDownload: vi.fn(() => Promise.resolve(undefined))
}))

let roles = ['HoF-admin']
let authenticated = true

const breakpointState = vi.hoisted(() => ({ expanded: null }))
vi.mock('../composables/useBreakpoint.js', async () => {
  const { ref } = await import('vue')
  breakpointState.expanded = ref(true)
  return { useBreakpoint: () => ({ isExpanded: breakpointState.expanded }) }
})

const connectivityState = vi.hoisted(() => ({ state: null }))
vi.mock('../composables/useConnectivity.js', async () => {
  const { ref } = await import('vue')
  connectivityState.state = ref('online')
  connectivityState.settled = ref(true)
  return { useConnectivity: () => ({ connectivity: connectivityState.state, settled: connectivityState.settled, isSettled: () => connectivityState.settled.value, whenSettled: () => Promise.resolve() }) }
})

vi.mock('../composables/useAuth.js', () => ({
  useAuth: () => ({
    initPromise: Promise.resolve(undefined),
    isAuthenticated: () => authenticated,
    tokenParsed: ref(roles.length ? { realm_access: { roles } } : null),
    login: api.login
  })
}))

vi.mock('../api/hall-of-fame.js', () => hofAdminApi)
vi.mock('../utils/helpers.js', () => ({ mapLabel: () => '' }))
vi.mock('../utils/display.js', () => ({
  apiErrorLabel: (t, te, e) => (e?.code ? 'err:' + e.code : 'api-error'),
  apiErrorCodeLabel: (t, te, code) => (code ? 'code:' + code : ''),
  replayValueLabel: (t, te, value) => value,
  formatDateTimeMinute: value => value || ''
}))
const REJECT_OPTIONS = {
  SCREENSHOT_MISMATCH: '截图数据与申报不符',
  SCREENSHOT_UNREADABLE: '截图无法识别',
  INSUFFICIENT_PROOF: '截图不足以证明百场成绩',
  SUSPECTED_FRAUD: '疑似伪造',
  OTHER: '其他'
}
const DELETE_OPTIONS = {
  CHEATING_FORGERY: '作弊 / 伪造',
  WRONG_REVIEW: '错误审核',
  PLAYER_IDENTITY_ISSUE: '玩家身份问题',
  DATA_ERROR: '数据错误',
  ADMIN_CORRECTION: '管理员纠错',
  OTHER: '其他'
}
const optionMessages = (key) => {
  if (key === 'hundredAdmin.rejectReasonOptions') return REJECT_OPTIONS
  if (key === 'hundredAdmin.deleteReasonOptions') return DELETE_OPTIONS
  if (key === 'mark3Admin.rejectReasonOptions') return REJECT_OPTIONS
  if (key === 'mark3Admin.deleteReasonOptions') return DELETE_OPTIONS
  return {}
}
const translate = vi.hoisted(() => (key, params) => (params
  ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(',')})`
  : key))
let displayLocale = 'zh'
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: translate, te: () => true, tm: optionMessages, locale: ref(displayLocale) }) }))

const pendingItem = {
  id: 11, status: 'PENDING', vehicleId: 6481, vehicleName: 'FV4005',
  wotbServer: 'CN', wotbAccountId: 'game-123', nicknameSnapshot: 'SnapUser',
  claimedAverageDamage: 4200, claimedBattleCount: 100,
  approvedAverageDamage: null, approvedBattleCount: null,
  replayParseOk: true, replayGameIdMatch: true, replayVehicleMatch: true, replayDistinctBattles: true,
  submittedAt: '2024-01-01T00:00:00Z', approvedAt: null, rejectReason: null, deleteReason: null
}

const currentItem = {
  id: 12, status: 'CURRENT', vehicleId: 6491, vehicleName: 'E 100',
  wotbServer: 'CN', wotbAccountId: 'game-456', nicknameSnapshot: 'CurUser',
  claimedAverageDamage: 3800, claimedBattleCount: 120,
  approvedAverageDamage: 3800, approvedBattleCount: 120,
  replayParseOk: true, replayGameIdMatch: true, replayVehicleMatch: true, replayDistinctBattles: true,
  submittedAt: '2023-12-01T00:00:00Z', approvedAt: '2023-12-02T00:00:00Z', rejectReason: null, deleteReason: null
}

const rejectedItem = {
  id: 13, status: 'REJECTED', vehicleId: 113, vehicleName: 'Vindicator UM',
  wotbServer: 'CN', wotbAccountId: 'game-789', nicknameSnapshot: 'RejectedUser',
  claimedAverageDamage: 3600, claimedBattleCount: 100,
  approvedAverageDamage: null, approvedBattleCount: null,
  replayParseOk: true, replayGameIdMatch: true, replayVehicleMatch: true, replayDistinctBattles: true,
  submittedAt: '2023-11-01T00:00:00Z', approvedAt: null,
  rejectReason: 'INSUFFICIENT_PROOF', deleteReason: null
}

const pendingDetail = {
  ...pendingItem,
  proofScreenshot: '/api/screenshots/11.png',
  replayParseOk: true, replayGameIdMatch: false, replayVehicleMatch: true, replayDistinctBattles: true
}

const currentDetail = {
  ...currentItem,
  proofScreenshot: null,
  rejectedAt: null,
  rejectedBy: null,
  rejectReasonText: null,
  cancelledAt: null,
  deletedAt: null,
  deletedBy: null,
  deleteReasonText: null,
}

const rejectedDetail = {
  ...rejectedItem,
  proofScreenshot: null,
  rejectedAt: '2023-11-02T00:00:00Z',
  rejectedBy: 'admin-1',
  rejectReasonText: '截图只显示总伤害，无法证明场均。',
  cancelledAt: null,
  deletedAt: null,
  deletedBy: null,
  deleteReasonText: null,
}

const mark3PendingItem = {
  id: 31, status: 'PENDING', vehicleId: 385, vehicleName: 'Progetto 65',
  wotbServer: 'EU', wotbAccountId: 'game-333', nicknameSnapshot: 'ThreeMarkPlayer',
  claimedBattleCount: 76, claimedAverageDamage: 4210, claimedWinRate: 67.25,
  approvedBattleCount: null, approvedAverageDamage: null, approvedWinRate: null,
  replayParseOk: true, replayGameIdMatch: true, replayVehicleMatch: true, replayDistinctBattles: true,
  submittedAt: '2026-08-24T00:00:00Z', approvedAt: null, rejectReason: null, deleteReason: null,
}

const mark3PendingDetail = {
  ...mark3PendingItem,
  proofScreenshots: ['data:image/png;base64,start', 'data:image/png;base64,finish'],
  rejectedAt: null, rejectedBy: null, rejectReasonText: null,
  cancelledAt: null, deletedAt: null, deletedBy: null, deleteReasonText: null,
}

describe('HoFAdminPage', () => {
  const wrappers = []
  afterEach(() => { for (const wrapper of wrappers.splice(0)) wrapper.unmount() })
  beforeEach(() => {
    displayLocale = 'zh'
    breakpointState.expanded.value = true
    connectivityState.state.value = 'online'
    roles = ['HoF-admin']
    authenticated = true
    vi.clearAllMocks()
    hofAdminApi.hofAdminVehicleOptions.mockResolvedValue([])
    hofAdminApi.hofAdminHundredReplays.mockResolvedValue([])
    hofAdminApi.hofAdminMark3Replays.mockResolvedValue([])
  })

  function countContext() {
    const settled = vi.fn()
    return { status: ref('hidden'), snapshot: ref(null), reason: ref(null), retry: vi.fn(), captureInvalidation: vi.fn(() => settled), settled }
  }
  function mountPage(pendingCount) {
    const wrapper = mount(HoFAdminPage, { global: {
      mocks: { $t: translate, $tm: optionMessages },
      provide: { [DIALOG_INLINE_KEY]: true, [HOF_PENDING_COUNT_KEY]: pendingCount ?? null },
    } })
    wrappers.push(wrapper)
    return wrapper
  }

  async function switchToHundred(wrapper) {
    await wrapper.findAll('.hof-admin-tabs button')[2].trigger('click')
    await flushPromises()
  }

  async function switchToMark3(wrapper) {
    await wrapper.findAll('.hof-admin-tabs button')[3].trigger('click')
    await flushPromises()
  }

  it.each(['offline', 'unknown', 'degraded', 'service-unavailable'])('admin deep mount in %s gates before login and all backend reads', async (state) => {
    connectivityState.state.value = state
    authenticated = false
    const wrapper = mountPage()
    await flushPromises()
    expect(wrapper.find('[data-testid="hof-admin-connectivity"]').exists()).toBe(true)
    expect(api.login).not.toHaveBeenCalled()
    for (const call of Object.values(hofAdminApi)) expect(call).not.toHaveBeenCalled()
  })

  it('HoF-admin sees admin content and loads records', async () => {
    const wrapper = mountPage()
    await flushPromises()
    expect(wrapper.find('.hof-admin-denied').exists()).toBe(false)
    expect(hofAdminApi.hofAdminList).toHaveBeenCalled()
    expect(hofAdminApi.hofAdminVehicleOptions).toHaveBeenCalled()
  })

  it('renders the four admin tabs (records / audit / hundred / mark3) for authorized users', async () => {
    const wrapper = mountPage()
    await flushPromises()
    const tabs = wrapper.findAll('.hof-admin-tabs button')
    expect(tabs.map(button => button.text())).toEqual([
      'hofAdmin.recordsTab', 'hofAdmin.auditTab', 'hundredAdmin.tab', 'mark3Admin.tab'
    ])
    expect(tabs[0].classes()).toContain('active')
  })

  it('uses optional readable vehicle filters as real search conditions and intersects the selected tank', async () => {
    hofAdminApi.hofAdminVehicleOptions.mockResolvedValue([
      { tankId: 385, tankName: 'Progetto 65', nation: 'EUROPE', type: 'MEDIUM_TANK', tier: 10 },
      { tankId: 6481, tankName: 'FV4005', nation: 'UK', type: 'TANK_DESTROYER', tier: 10 },
      { tankId: 999, tankName: 'Kranvagn', nation: 'EUROPE', type: 'HEAVY_TANK', tier: 10 },
      { tankId: 1000, tankName: 'European IX', nation: 'EUROPE', type: 'MEDIUM_TANK', tier: 9 }
    ])
    const wrapper = mountPage()
    await flushPromises()

    const textInputs = wrapper.findAll('.hof-admin-filters > input')
    expect(textInputs.map(input => input.attributes('placeholder')))
      .toEqual(['hofAdmin.fNickname', 'hofAdmin.fAccountId', 'hofAdmin.fUploadedBy'])

    let selects = wrapper.find('.hof-admin-filters').findAll('select')
    const picker = wrapper.getComponent(VehiclePicker)
    expect(picker.findAll('[role=option]')).toHaveLength(5)

    await selects[2].setValue('10')
    await selects[0].setValue('EUROPE')
    await selects[1].setValue('MEDIUM_TANK')
    await flushPromises()
    selects = wrapper.find('.hof-admin-filters').findAll('select')
    expect(selects[0].element.value).toBe('EUROPE')
    expect(selects[1].element.value).toBe('MEDIUM_TANK')
    expect(selects[2].element.value).toBe('10')
    expect(selects[1].findAll('option').map(option => option.attributes('value')))
      .toEqual(['', 'HEAVY_TANK', 'MEDIUM_TANK', 'TANK_DESTROYER'])
    expect(picker.findAll('[role=option]').map(option => option.text()))
      .toEqual(['hofAdmin.allVehicles', 'Progetto 65 · T10'])
    expect(hofAdminApi.hofAdminList).toHaveBeenLastCalledWith(expect.objectContaining({
      nation: 'EUROPE', vehicleType: 'MEDIUM_TANK', tier: '10'
    }))
    expect(hofAdminApi.hofAdminList.mock.calls.at(-1)[0].tankId).toBe('')

    const callsBefore = hofAdminApi.hofAdminList.mock.calls.length
    const input = picker.get('[role=combobox]')
    await input.setValue('prog')
    expect(hofAdminApi.hofAdminList).toHaveBeenCalledTimes(callsBefore)
    await input.trigger('keydown', { key: 'Enter' })
    expect(hofAdminApi.hofAdminList).toHaveBeenCalledTimes(callsBefore + 1)
    await flushPromises()
    expect(hofAdminApi.hofAdminList).toHaveBeenLastCalledWith(
      expect.objectContaining({
        nation: 'EUROPE', vehicleType: 'MEDIUM_TANK', tier: '10', tankId: '385'
      })
    )
    expect(hofAdminApi.hofAdminList.mock.calls.at(-1)[0]).not.toHaveProperty('arenaId')

    await selects[2].setValue('9')
    await flushPromises()
    expect(selects[0].element.value).toBe('EUROPE')
    expect(selects[1].element.value).toBe('MEDIUM_TANK')
    expect(hofAdminApi.hofAdminList.mock.calls.at(-1)[0].tankId).toBe('')
  })

  it('removes only the applied filter and preserves typed drafts and the last success on failure', async () => {
    const wrapper = mountPage()
    await flushPromises()
    const bar = wrapper.getComponent({ name: 'AdminFilterBar' })
    const fields = wrapper.findAll('.hof-admin-filters > input')
    await fields[0].setValue('First')
    await fields[0].trigger('keyup.enter')
    await flushPromises()
    expect(bar.props('chips')).toEqual([{ key: 'nickname', label: 'First' }])
    await fields[1].setValue('draft-account')
    hofAdminApi.hofAdminList.mockRejectedValueOnce(new Error('offline'))
    bar.vm.$emit('remove', 'nickname')
    await flushPromises()
    expect(hofAdminApi.hofAdminList).toHaveBeenLastCalledWith(expect.objectContaining({ nickname: '', accountId: '' }))
    expect(bar.props('chips')).toEqual([{ key: 'nickname', label: 'First' }])
    bar.vm.$emit('remove', 'nickname')
    await flushPromises()
    expect(bar.props('chips')).toEqual([])
    expect(fields[1].element.value).toBe('draft-account')
  })

  it('wotbtools-admin sees admin content', async () => {
    roles = ['wotbtools-admin']
    const wrapper = mountPage()
    await flushPromises()
    expect(wrapper.find('.hof-admin-denied').exists()).toBe(false)
    expect(hofAdminApi.hofAdminList).toHaveBeenCalled()
  })

  it('normal user sees denied state and no admin API call', async () => {
    roles = ['wotbtools-user']
    const wrapper = mountPage()
    await flushPromises()
    expect(wrapper.find('.hof-admin-denied').exists()).toBe(true)
    expect(hofAdminApi.hofAdminList).not.toHaveBeenCalled()
  })

  it('anonymous triggers login before rendering admin content', async () => {
    authenticated = false
    roles = []
    const wrapper = mountPage()
    await flushPromises()
    expect(api.login).toHaveBeenCalledWith('hof-admin')
    expect(hofAdminApi.hofAdminList).not.toHaveBeenCalled()
  })

  it('delete requires confirmation then calls delete API', async () => {
    displayLocale = 'ru'
    hofAdminApi.hofAdminList.mockResolvedValue({
      items: [{
        id: 7, arenaId: 'a1', accountId: 111, nickname: 'Player1', tankId: 6481, tankName: 'FV4005',
        battleType: 'RANDOM', arenaBonusType: 1, damageDealt: 5000, mapName: 'rockfield',
        version: '11.18.0', battleTime: null, createdAt: '2024-01-01T00:00:00Z',
        replayHash: 'h', replayFileName: 'x.wotbreplay', replaySize: 12345,
        replayUploadedBy: 'up-sub', replayAvailable: true
      }],
      page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    const wrapper = mountPage()
    await flushPromises()
    const format = new Intl.NumberFormat(displayLocale)
    expect(wrapper.get('.hof-admin-table .dmg').text()).toBe(format.format(5000))
    expect(wrapper.get('.hof-admin-table').text()).toContain(format.format(12345))
    await wrapper.findAll('.actions .danger')[0].trigger('click')
    expect(hofAdminApi.hofAdminDelete).not.toHaveBeenCalled()
    expect(wrapper.find('.hof-delete-modal').exists()).toBe(true)
    expect(wrapper.get('.hof-delete-table').text()).toContain(format.format(5000))
    await wrapper.findAll('.modal-actions .danger')[0].trigger('click')
    expect(hofAdminApi.hofAdminDelete).toHaveBeenCalledWith(7)
  })

  it('hundred tab renders submission list with status filter', async () => {
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [pendingItem, currentItem, rejectedItem],
      page: 1, size: 50, totalItems: 3, totalPages: 1
    })
    const wrapper = mountPage()
    await flushPromises()
    await switchToHundred(wrapper)

    expect(hofAdminApi.hofAdminHundredList).toHaveBeenCalledWith({
      page: 1, size: 50, status: '', nation: '', vehicleType: '', vehicleId: null
    })
    const table = wrapper.find('.hof-hundred .hof-queue')
    expect(table.exists()).toBe(true)
    expect(table.text()).toContain('FV4005')
    expect(table.text()).toContain('SnapUser')
    expect(table.text()).toContain('E 100')
    expect(table.text()).toContain('hundredAdmin.status.PENDING')
    expect(table.text()).toContain('hundredAdmin.status.CURRENT')
    expect(table.text()).toContain('RejectedUser')
    const actionButtons = wrapper.findAll('.hof-hundred [data-testid="hof-queue-open"]')
    expect(actionButtons).toHaveLength(3)
    expect(wrapper.find('.hof-hundred .hof-queue .danger').exists()).toBe(false)
    expect(wrapper.find('.hof-hundred .hof-review-pane').exists()).toBe(false)
    const filters = wrapper.findAll('.hof-hundred .hof-admin-filters select')
    expect(filters).toHaveLength(3)
    await filters[0].setValue('EUROPE')
    await flushPromises()
    expect(hofAdminApi.hofAdminHundredList).toHaveBeenLastCalledWith({
      page: 1, size: 50, status: '', nation: 'EUROPE', vehicleType: '', vehicleId: null
    })
    await filters[1].setValue('MEDIUM_TANK')
    const input = wrapper.get('.hof-hundred [role=combobox]')
    const callsBefore = hofAdminApi.hofAdminHundredList.mock.calls.length
    await input.setValue('prog')
    await input.trigger('keydown', { key: 'Enter' })
    expect(hofAdminApi.hofAdminHundredList).toHaveBeenCalledTimes(callsBefore + 1)
    await filters[2].setValue('CURRENT')
    await flushPromises()
    expect(hofAdminApi.hofAdminHundredList).toHaveBeenLastCalledWith({
      page: 1, size: 50, status: 'CURRENT', nation: 'EUROPE', vehicleType: 'MEDIUM_TANK', vehicleId: 385
    })
  })

  it('hundred summary shows approved values instead of claimed values', async () => {
    const approvedItem = {
      ...currentItem,
      claimedAverageDamage: 3800,
      claimedBattleCount: 100,
      approvedAverageDamage: 3814,
      approvedBattleCount: 103,
    }
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [approvedItem], page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    const wrapper = mountPage()
    await flushPromises()
    await switchToHundred(wrapper)

    const queue = wrapper.find('.hof-hundred .hof-queue')
    expect(queue.text()).toMatch(/3,?814/)
    expect(queue.text()).not.toMatch(/3,?800/)
  })

  it('PENDING row opens review modal with screenshot and validation items', async () => {
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [pendingItem],
      page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    hofAdminApi.hofAdminHundredDetail.mockResolvedValue(pendingDetail)
    const wrapper = mountPage()
    await flushPromises()
    await switchToHundred(wrapper)

    await wrapper.find('.hof-hundred [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()

    expect(hofAdminApi.hofAdminHundredDetail).toHaveBeenCalledWith(11)
    const modal = wrapper.find('.hof-review-pane')
    expect(modal.exists()).toBe(true)
    const img = modal.find('img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe('/api/screenshots/11.png')
    const items = modal.findAll('.val-list li')
    expect(items.length).toBe(4)
    expect(items[0].classes()).toContain('val-ok')
    expect(items[1].classes()).toContain('val-bad')
    expect(items[2].classes()).toContain('val-ok')
    expect(items[3].classes()).toContain('val-ok')
    expect(modal.findAll('.hundred-inputs input')).toHaveLength(0)
  })

  it('shows only valid counts, reports loading and failure, and refreshes without changing tabs or list filters', async () => {
    const pending = countContext()
    const wrapper = mountPage(pending)
    await flushPromises()
    const summary = () => wrapper.find('[data-testid=hof-pending-summary]')
    const refresh = () => wrapper.get('[data-testid=hof-pending-refresh]')
    expect(summary().exists()).toBe(false)
    pending.status.value = 'loading'
    await flushPromises()
    expect(summary().text()).toContain('pendingCount.loading')
    expect(refresh().element.disabled).toBe(true)
    pending.snapshot.value = { hundred: 7, mark3: 5, total: 12, sampledAt: Date.UTC(2026, 0, 1) }
    pending.status.value = 'ready'
    await flushPromises()
    expect(summary().text()).toContain('pendingCount.totals(hundred=7,mark3=5,total=12')
    const reloads = hofAdminApi.hofAdminList.mock.calls.length
    await refresh().trigger('click')
    expect(pending.retry).toHaveBeenCalledOnce()
    expect(hofAdminApi.hofAdminList).toHaveBeenCalledTimes(reloads)
    expect(wrapper.get('[role=tab][aria-selected=true]').text()).toBe('hofAdmin.recordsTab')
    pending.status.value = 'loading'
    await flushPromises()
    expect(summary().text()).toContain('pendingCount.updating')
    pending.status.value = 'unknown'
    pending.reason.value = 'forbidden'
    await flushPromises()
    expect(summary().text()).toContain('pendingCount.forbidden')
    expect(summary().text()).not.toContain('total=12')
    pending.snapshot.value = { hundred: 0, mark3: 0, total: 0, sampledAt: Date.UTC(2026, 0, 1) }
    pending.status.value = 'ready'
    await flushPromises()
    expect(summary().text()).toContain('pendingCount.empty(hundred=0,mark3=0,total=0')
    pending.status.value = 'hidden'
    await flushPromises()
    expect(summary().exists()).toBe(false)
  })

  it.each(['success', 'conflict'])('invalidates the captured count scope after a departed review settles with %s', async result => {
    const pending = countContext()
    const write = Promise.withResolvers()
    hofAdminApi.hofAdminHundredApprove.mockReturnValueOnce(write.promise)
    const wrapper = mountPage(pending)
    await openReviewWithEvidence(wrapper, replayEvidence)
    await approveBtn(wrapper).trigger('click')
    expect(pending.captureInvalidation).not.toHaveBeenCalled()
    await approveBtn(wrapper).trigger('click')
    expect(pending.captureInvalidation).toHaveBeenCalledOnce()
    expect(pending.settled).not.toHaveBeenCalled()
    wrappers.splice(wrappers.indexOf(wrapper), 1)
    wrapper.unmount()
    if (result === 'success') write.resolve({})
    else write.reject(new Error('409'))
    await flushPromises()
    expect(pending.settled).toHaveBeenCalledOnce()
    expect(hofAdminApi.hofAdminHundredApprove).toHaveBeenCalledOnce()
    expect(hofAdminApi.hofAdminHundredList).toHaveBeenCalledTimes(1)
  })

  it('approve flow confirms then calls approve API and refreshes list', async () => {
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [pendingItem],
      page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    hofAdminApi.hofAdminHundredDetail.mockResolvedValue(pendingDetail)
    hofAdminApi.hofAdminHundredReplays.mockResolvedValue(replayEvidence)
    const wrapper = mountPage()
    await flushPromises()
    await switchToHundred(wrapper)

    await wrapper.find('.hof-hundred [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()

    const approveBtn = () => wrapper.findAll('.hof-review-pane button').find(b => b.text() === 'hundredAdmin.approve')
    await approveBtn().trigger('click')
    expect(hofAdminApi.hofAdminHundredApprove).not.toHaveBeenCalled()
    expect(wrapper.find('.hof-review-pane').text()).toContain('hundredAdmin.approveConfirm')

    await approveBtn().trigger('click')
    await flushPromises()
    expect(hofAdminApi.hofAdminHundredApprove).toHaveBeenCalledWith(11)
    expect(hofAdminApi.hofAdminHundredList).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.hof-review-pane').exists()).toBe(false)
  })

  it('通过请求在途时队列里的其它记录不可切换，结果不会落到别的记录上', async () => {
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [pendingItem, { ...pendingItem, id: 12 }], page: 1, size: 50, totalItems: 2, totalPages: 1
    })
    hofAdminApi.hofAdminHundredDetail.mockResolvedValue(pendingDetail)
    hofAdminApi.hofAdminHundredReplays.mockResolvedValue(replayEvidence)
    let release
    hofAdminApi.hofAdminHundredApprove.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const wrapper = mountPage()
    await flushPromises()
    await switchToHundred(wrapper)
    await wrapper.findAll('.hof-hundred [data-testid="hof-queue-open"]')[0].trigger('click')
    await flushPromises()
    const approveBtn = () => wrapper.findAll('.hof-review-pane button').find(b => b.text() === 'hundredAdmin.approve')
    await approveBtn().trigger('click')
    await approveBtn().trigger('click')
    const other = wrapper.findAll('.hof-hundred [data-testid="hof-queue-open"]')[1]
    expect(other.attributes('disabled')).toBeDefined()
    hofAdminApi.hofAdminHundredDetail.mockClear()
    await other.trigger('click')
    expect(hofAdminApi.hofAdminHundredDetail).not.toHaveBeenCalled()
    release({ status: 'CURRENT' })
    await flushPromises()
    expect(hofAdminApi.hofAdminHundredApprove).toHaveBeenCalledWith(11)
  })

  it('reject select renders stable category values from $tm object', async () => {
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [pendingItem], page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    hofAdminApi.hofAdminHundredDetail.mockResolvedValue(pendingDetail)
    const wrapper = mountPage()
    await flushPromises()
    await switchToHundred(wrapper)
    await wrapper.find('.hof-hundred [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()

    const rejectBtn = () => wrapper.findAll('.hof-review-pane button').find(b => b.text() === 'hundredAdmin.reject')
    await rejectBtn().trigger('click')
    const select = wrapper.find('.hof-review-pane select')
    const values = select.findAll('option').map(o => o.attributes('value'))
    expect(values).toEqual(['', 'SCREENSHOT_MISMATCH', 'SCREENSHOT_UNREADABLE', 'INSUFFICIENT_PROOF', 'SUSPECTED_FRAUD', 'OTHER'])
    await select.setValue('SCREENSHOT_MISMATCH')
    await wrapper.findAll('.hof-review-pane .modal-actions button').find(b => b.text() === 'hundredAdmin.reject').trigger('click')
    await flushPromises()
    expect(hofAdminApi.hofAdminHundredReject).toHaveBeenCalledWith(11, { rejectReason: 'SCREENSHOT_MISMATCH' })
  })

  it('reject OTHER requires text and sends it with category value', async () => {
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [pendingItem], page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    hofAdminApi.hofAdminHundredDetail.mockResolvedValue(pendingDetail)
    const pending = countContext()
    const wrapper = mountPage(pending)
    await flushPromises()
    await switchToHundred(wrapper)
    await wrapper.find('.hof-hundred [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()
    await wrapper.findAll('.hof-review-pane button').find(b => b.text() === 'hundredAdmin.reject').trigger('click')

    const select = wrapper.find('.hof-review-pane select')
    await select.setValue('OTHER')
    await wrapper.findAll('.hof-review-pane .modal-actions button').find(b => b.text() === 'hundredAdmin.reject').trigger('click')
    await flushPromises()
    expect(hofAdminApi.hofAdminHundredReject).not.toHaveBeenCalled()
    expect(pending.captureInvalidation).not.toHaveBeenCalled()

    await wrapper.find('.hof-review-pane textarea').setValue('手工复核发现异常')
    await wrapper.findAll('.hof-review-pane .modal-actions button').find(b => b.text() === 'hundredAdmin.reject').trigger('click')
    await flushPromises()
    expect(pending.settled).toHaveBeenCalledOnce()
    expect(hofAdminApi.hofAdminHundredReject).toHaveBeenCalledWith(11, {
      rejectReason: 'OTHER',
      rejectReasonText: '手工复核发现异常'
    })
  })

  it('delete current renders stable category values from $tm object', async () => {
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [currentItem], page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    hofAdminApi.hofAdminHundredDetail.mockResolvedValue(currentDetail)
    const pending = countContext()
    const wrapper = mountPage(pending)
    await flushPromises()
    await switchToHundred(wrapper)

    await wrapper.find('.hof-hundred [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()
    expect(hofAdminApi.hofAdminHundredDetail).toHaveBeenCalledWith(12)
    expect(hofAdminApi.hofAdminHundredReplays).not.toHaveBeenCalled()
    expect(wrapper.find('.hof-review-pane .replay-evidence-list').exists()).toBe(false)
    expect(hofAdminApi.hofAdminHundredDelete).not.toHaveBeenCalled()

    await wrapper.findAll('.hof-review-pane button').find(b => b.text() === 'hundredAdmin.delete').trigger('click')
    const select = wrapper.find('.hof-review-pane select')
    const values = select.findAll('option').map(o => o.attributes('value'))
    expect(values).toEqual(['', 'CHEATING_FORGERY', 'WRONG_REVIEW', 'PLAYER_IDENTITY_ISSUE', 'DATA_ERROR', 'ADMIN_CORRECTION', 'OTHER'])
    await select.setValue('DATA_ERROR')
    await wrapper.findAll('.hof-review-pane .modal-actions button').find(b => b.text() === 'hundredAdmin.delete').trigger('click')
    await flushPromises()
    expect(pending.captureInvalidation).not.toHaveBeenCalled()
    expect(hofAdminApi.hofAdminHundredDelete).toHaveBeenCalledWith(12, { deleteReason: 'DATA_ERROR' })
  })

  it('rejected submission keeps reason text but no longer requests or exposes evidence', async () => {
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [rejectedItem], page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    hofAdminApi.hofAdminHundredDetail.mockResolvedValue(rejectedDetail)
    const wrapper = mountPage()
    await flushPromises()
    await switchToHundred(wrapper)

    await wrapper.find('.hof-hundred [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()

    const modal = wrapper.find('.hof-review-pane')
    expect(hofAdminApi.hofAdminHundredDetail).toHaveBeenCalledWith(13)
    expect(hofAdminApi.hofAdminHundredReplays).not.toHaveBeenCalled()
    expect(modal.find('.hundred-proof').exists()).toBe(false)
    expect(modal.findAll('.replay-evidence-item')).toHaveLength(0)
    expect(modal.text()).toContain('截图不足以证明百场成绩')
    expect(modal.text()).toContain('截图只显示总伤害，无法证明场均。')
    expect(modal.findAll('button').map(button => button.text())).not.toContain('hundredAdmin.approve')
    expect(modal.findAll('button').map(button => button.text())).not.toContain('hundredAdmin.reject')
    // 百场删除状态无关：非 CURRENT 详情也提供删除入口
    expect(modal.findAll('button').map(button => button.text())).toContain('hundredAdmin.delete')
  })

  it('hundred single-record delete flow opens and submits for every status', async () => {
    for (const status of ['PENDING', 'CURRENT', 'SUPERSEDED', 'REJECTED', 'CANCELLED', 'DELETED']) {
      hofAdminApi.hofAdminHundredDelete.mockClear()
      hofAdminApi.hofAdminHundredList.mockResolvedValue({
        items: [currentItem], page: 1, size: 50, totalItems: 1, totalPages: 1
      })
      hofAdminApi.hofAdminHundredDetail.mockResolvedValue({ ...currentDetail, status })
      const wrapper = mountPage()
      await flushPromises()
      await switchToHundred(wrapper)

      await wrapper.find('.hof-hundred [data-testid="hof-queue-open"]').trigger('click')
      await flushPromises()
      const pane = wrapper.find('.hof-review-pane')
      // 六种状态均提供单条删除入口（PENDING 保留 approve/reject，不替换）
      expect(pane.findAll('button').map(b => b.text())).toContain('hundredAdmin.delete')

      await pane.findAll('button').find(b => b.text() === 'hundredAdmin.delete').trigger('click')
      await flushPromises()
      const form = wrapper.find('.hof-review-pane .hundred-action-area')
      expect(form.exists()).toBe(true)
      const select = form.find('select')
      const values = select.findAll('option').map(o => o.attributes('value'))
      expect(values).toEqual(['', 'CHEATING_FORGERY', 'WRONG_REVIEW', 'PLAYER_IDENTITY_ISSUE', 'DATA_ERROR', 'ADMIN_CORRECTION', 'OTHER'])
      await select.setValue('ADMIN_CORRECTION')
      await form.find('textarea').setValue('cleanup')
      await form.findAll('.modal-actions button').find(b => b.text() === 'hundredAdmin.delete').trigger('click')
      await flushPromises()
      expect(hofAdminApi.hofAdminHundredDelete).toHaveBeenCalledWith(12, { deleteReason: 'ADMIN_CORRECTION', deleteReasonText: 'cleanup' })
      wrapper.unmount()
    }
  })

  it('mark3 non-current detail keeps delete hidden while hundred non-current exposes it', async () => {
    hofAdminApi.hofAdminMark3List.mockResolvedValue({
      items: [mark3PendingItem], page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    hofAdminApi.hofAdminMark3Detail.mockResolvedValue({ ...mark3PendingDetail, status: 'REJECTED' })
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [rejectedItem], page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    hofAdminApi.hofAdminHundredDetail.mockResolvedValue(rejectedDetail)

    const wrapper = mountPage()
    await flushPromises()
    await switchToMark3(wrapper)
    await wrapper.find('.hof-mark3 [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()
    // 三环仍仅 CURRENT 可删
    expect(wrapper.findAll('.hof-review-pane button').map(b => b.text()))
      .not.toContain('mark3Admin.delete')
  })

  const replayEvidence = [
    { id: 101, slot: 1, originalFilename: 'b1.wotbreplay', fileSize: 1024, arenaId: 'a1', sha256: 'x'.repeat(64), createdAt: '2024-01-01T00:00:00Z' },
    { id: 102, slot: 2, originalFilename: 'b2.wotbreplay', fileSize: 2048, arenaId: 'a2', sha256: 'y'.repeat(64), createdAt: '2024-01-01T00:00:00Z' },
    { id: 103, slot: 3, originalFilename: 'b3.wotbreplay', fileSize: 3 * 1024 * 1024, arenaId: 'a3', sha256: 'z'.repeat(64), createdAt: '2024-01-01T00:00:00Z' },
    { id: 104, slot: 4, originalFilename: 'b4.wotbreplay', fileSize: 4 * 1024, arenaId: 'a4', sha256: 'w'.repeat(64), createdAt: '2024-01-01T00:00:00Z' },
    { id: 105, slot: 5, originalFilename: 'b5.wotbreplay', fileSize: 5, arenaId: 'a5', sha256: 'v'.repeat(64), createdAt: '2024-01-01T00:00:00Z' }
  ]

  async function openReviewWithEvidence(wrapper, replays = replayEvidence, detail = pendingDetail) {
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [pendingItem], page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    hofAdminApi.hofAdminHundredDetail.mockResolvedValue(detail)
    hofAdminApi.hofAdminHundredReplays.mockResolvedValue(replays)
    const w = wrapper
    await flushPromises()
    await switchToHundred(w)
    await w.find('.hof-hundred [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()
    return w
  }

  it('review modal loads 5 replay evidence rows with filename/size and per-row download', async () => {
    const wrapper = mountPage()
    await openReviewWithEvidence(wrapper)

    expect(hofAdminApi.hofAdminHundredReplays).toHaveBeenCalledWith(11)
    const items = wrapper.findAll('.replay-evidence-item')
    expect(items.length).toBe(5)
    expect(items[0].text()).toContain('#1')
    expect(items[0].text()).toContain('b1.wotbreplay')
    expect(items[0].text()).toContain('1.0 KB')
    expect(items[2].text()).toContain('3.00 MB')

    await items[0].find('button').trigger('click')
    await flushPromises()
    expect(hofAdminApi.hofAdminHundredReplayDownload).toHaveBeenCalledWith(11, 101)
  })

  it('legacy PENDING without replay evidence shows explicit warning and no JS error', async () => {
    const wrapper = mountPage()
    await openReviewWithEvidence(wrapper, [])

    expect(wrapper.findAll('.replay-evidence-item').length).toBe(0)
    const warn = wrapper.find('.hundred-legacy-warn')
    expect(warn.exists()).toBe(true)
    expect(warn.text()).toContain('hundredAdmin.legacyNoReplays')
  })

  it('evidence API failure shows error message', async () => {
    const wrapper = mountPage()
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [pendingItem], page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    hofAdminApi.hofAdminHundredDetail.mockResolvedValue(pendingDetail)
    hofAdminApi.hofAdminHundredReplays.mockRejectedValue({ code: 'NETWORK_ERROR' })
    await flushPromises()
    await switchToHundred(wrapper)
    await wrapper.find('.hof-hundred [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('.hof-review-evidence .error').exists()).toBe(true)
    expect(wrapper.find('.hof-review-evidence .error').text()).toContain('err:NETWORK_ERROR')
  })

  it('screenshot click opens zoom lightbox and close button dismisses it', async () => {
    const wrapper = mountPage()
    await openReviewWithEvidence(wrapper)

    await wrapper.find('.hundred-proof').trigger('click')
    expect(wrapper.find('.screenshot-zoom').exists()).toBe(true)
    expect(wrapper.find('.screenshot-zoom img').attributes('src')).toBe('/api/screenshots/11.png')

    await wrapper.find('.screenshot-zoom .btn-sm').trigger('click')
    expect(wrapper.find('.screenshot-zoom').exists()).toBe(false)
  })

  it('download screenshot triggers browser download of the data URL', async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const wrapper = mountPage()
    await openReviewWithEvidence(wrapper)

    await wrapper.findAll('.hundred-proof-row .btn-sm')[0].trigger('click')
    expect(clickSpy).toHaveBeenCalled()
    clickSpy.mockRestore()
  })

  function approveBtn(wrapper) {
    return wrapper.findAll('.hof-review-pane button').find(b => b.text() === 'hundredAdmin.approve')
  }

  it('legacy PENDING with 0 evidence disables approve but keeps reject available', async () => {
    const wrapper = mountPage()
    await openReviewWithEvidence(wrapper, [])

    expect(approveBtn(wrapper).attributes('disabled')).toBeDefined()
    const rejectBtn = wrapper.findAll('.hof-review-pane button').find(b => b.text() === 'hundredAdmin.reject')
    expect(rejectBtn.attributes('disabled')).toBeUndefined()
    await approveBtn(wrapper).trigger('click')
    expect(wrapper.find('.hof-review-pane').text()).not.toContain('hundredAdmin.approveConfirm')
    expect(hofAdminApi.hofAdminHundredApprove).not.toHaveBeenCalled()
  })

  it('evidence API failure disables approve', async () => {
    const wrapper = mountPage()
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [pendingItem], page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    hofAdminApi.hofAdminHundredDetail.mockResolvedValue(pendingDetail)
    hofAdminApi.hofAdminHundredReplays.mockRejectedValue({ code: 'NETWORK_ERROR' })
    await flushPromises()
    await switchToHundred(wrapper)
    await wrapper.find('.hof-hundred [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()

    expect(approveBtn(wrapper).attributes('disabled')).toBeDefined()
    expect(wrapper.findAll('.hof-review-pane button').find(b => b.text() === 'hundredAdmin.reject').attributes('disabled')).toBeUndefined()
  })

  it('4 evidence disables approve', async () => {
    const wrapper = mountPage()
    await openReviewWithEvidence(wrapper, replayEvidence.slice(0, 4))
    expect(approveBtn(wrapper).attributes('disabled')).toBeDefined()
  })

  it('manual PENDING without a screenshot stays blocked even with exactly 5 replays', async () => {
    const wrapper = mountPage()
    await openReviewWithEvidence(wrapper, replayEvidence, { ...pendingDetail, proofScreenshot: null })
    expect(approveBtn(wrapper).attributes('disabled')).toBeDefined()
  })

  it('exactly 5 evidence enables approve', async () => {
    const wrapper = mountPage()
    await openReviewWithEvidence(wrapper, replayEvidence)
    expect(approveBtn(wrapper).attributes('disabled')).toBeUndefined()
  })

  it('loads the Mark 3 review tab with the same filters and no SUPERSEDED status', async () => {
    const wrapper = mountPage()
    await flushPromises()
    await switchToMark3(wrapper)

    expect(hofAdminApi.hofAdminMark3List).toHaveBeenLastCalledWith({
      page: 1, size: 50, status: '', nation: '', vehicleType: '', vehicleId: null,
    })
    const selects = wrapper.findAll('.hof-mark3 select')
    const statusValues = selects[2].findAll('option').map(option => option.element.value)
    expect(statusValues).toEqual(['', 'PENDING', 'CURRENT', 'REJECTED', 'CANCELLED', 'DELETED'])

    await selects[0].setValue('EUROPE')
    await flushPromises()
    expect(hofAdminApi.hofAdminMark3List).toHaveBeenLastCalledWith({
      page: 1, size: 50, status: '', nation: 'EUROPE', vehicleType: '', vehicleId: null,
    })
  })

  it('reviews two Mark 3 screenshots and five replays, then approves without a score payload', async () => {
    hofAdminApi.hofAdminMark3List.mockResolvedValue({
      items: [mark3PendingItem], page: 1, size: 50, totalItems: 1, totalPages: 1,
    })
    hofAdminApi.hofAdminMark3Detail.mockResolvedValue(mark3PendingDetail)
    hofAdminApi.hofAdminMark3Replays.mockResolvedValue(replayEvidence)
    const wrapper = mountPage()
    await flushPromises()
    await switchToMark3(wrapper)
    await wrapper.find('.hof-mark3 [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()

    const modal = wrapper.find('.hof-review-pane')
    expect(modal.findAll('.mark3-admin-screenshots .hundred-proof')).toHaveLength(2)
    expect(modal.findAll('.replay-evidence-item')).toHaveLength(5)
    expect(modal.find('input[type="number"]').exists()).toBe(false)

    const approve = modal.findAll('button').find(button => button.text() === 'mark3Admin.approve')
    expect(approve.attributes('disabled')).toBeUndefined()
    await approve.trigger('click')
    await flushPromises()
    expect(modal.text()).toContain('mark3Admin.approveConfirm')

    const confirm = modal.findAll('button').find(button => button.text() === 'mark3Admin.approve')
    await confirm.trigger('click')
    await flushPromises()
    expect(hofAdminApi.hofAdminMark3Approve).toHaveBeenCalledWith(31)
    expect(hofAdminApi.hofAdminMark3Approve.mock.calls[0]).toHaveLength(1)
  })

  it('limits the Mark 3 reject detail field to the backend maximum', async () => {
    hofAdminApi.hofAdminMark3List.mockResolvedValue({
      items: [mark3PendingItem], page: 1, size: 50, totalItems: 1, totalPages: 1,
    })
    hofAdminApi.hofAdminMark3Detail.mockResolvedValue(mark3PendingDetail)
    hofAdminApi.hofAdminMark3Replays.mockResolvedValue(replayEvidence)
    const wrapper = mountPage()
    await flushPromises()
    await switchToMark3(wrapper)
    await wrapper.find('.hof-mark3 [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()

    const modal = wrapper.find('.hof-review-pane')
    await modal.findAll('button').find(button => button.text() === 'mark3Admin.reject').trigger('click')
    expect(modal.find('textarea').attributes('maxlength')).toBe('500')
  })


  const recordsPage = {
    items: [
      {
        id: 7, arenaId: 'a1', accountId: 111, nickname: 'Player1', tankId: 6481, tankName: 'FV4005',
        battleType: 'RANDOM', arenaBonusType: 1, damageDealt: 5000, mapName: 'rockfield',
        version: '11.18.0', battleTime: null, createdAt: '2024-01-01T00:00:00Z',
        replayHash: 'h', replayFileName: 'x.wotbreplay', replaySize: 100,
        replayUploadedBy: 'up-sub', replayAvailable: true
      },
      {
        id: 8, arenaId: 'a2', accountId: 222, nickname: 'Player2', tankId: 113, tankName: 'Vindicator UM',
        battleType: 'RATING', arenaBonusType: 2, damageDealt: 4200, mapName: 'himmelsdorf',
        version: '11.18.0', battleTime: null, createdAt: '2024-01-02T00:00:00Z',
        replayHash: 'h2', replayFileName: 'y.wotbreplay', replaySize: 200,
        replayUploadedBy: 'up-sub', replayAvailable: false
      }
    ],
    page: 1, size: 50, totalItems: 2, totalPages: 1
  }

  async function confirmBulk(wrapper, keyword = 'DELETE') {
    const modal = wrapper.find('.bulk-delete-modal')
    const confirm = modal.findAll('button').find(button => button.text() === 'hofAdmin.bulkDelete')
    expect(confirm.attributes('disabled')).toBeDefined()
    await modal.find('.admin-confirm-input').setValue(keyword)
    await confirm.trigger('click')
    await flushPromises()
    return modal
  }

  it('bulk deletes Hall of Fame records behind one DELETE confirmation and lists per-record failures', async () => {
    hofAdminApi.hofAdminList.mockResolvedValue(recordsPage)
    hofAdminApi.hofAdminBulkDeleteRecords.mockResolvedValue({
      requested: 2,
      deleted: 1,
      failed: 1,
      results: [
        { id: 7, deleted: true },
        { id: 8, deleted: false, errorCode: 'HOF_RECORD_NOT_FOUND' }
      ]
    })
    const wrapper = mountPage()
    await flushPromises()

    expect(wrapper.find('.hof-bulk-bar').exists()).toBe(false)
    await wrapper.find('.hof-admin-table thead input[type="checkbox"]').setValue(true)
    expect(wrapper.find('.hof-bulk-count').text()).toBe('hofAdmin.selectedCount(count=2)')

    await wrapper.findAll('.hof-bulk-bar button').find(button => button.text() === 'hofAdmin.bulkDelete').trigger('click')
    const modal = wrapper.find('.bulk-delete-modal')
    expect(modal.text()).toContain('hofAdmin.bulkDeleteHint(count=2)')
    expect(modal.find('select').exists()).toBe(false)
    expect(hofAdminApi.hofAdminBulkDeleteRecords).not.toHaveBeenCalled()

    await confirmBulk(wrapper)
    expect(hofAdminApi.hofAdminBulkDeleteRecords).toHaveBeenCalledTimes(1)
    expect(hofAdminApi.hofAdminBulkDeleteRecords).toHaveBeenCalledWith([7, 8])
    expect(modal.text()).toContain('hofAdmin.bulkSummary(requested=2,deleted=1,failed=1)')
    expect(modal.text()).toContain('#8')
    expect(modal.text()).toContain('code:HOF_RECORD_NOT_FOUND')
    expect(hofAdminApi.hofAdminList).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.hof-bulk-count').text()).toBe('hofAdmin.selectedCount(count=1)')
  })

  it('reuses the existing Hundred delete-reason rule for bulk deletion', async () => {
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [pendingItem, currentItem], page: 1, size: 50, totalItems: 2, totalPages: 1
    })
    hofAdminApi.hofAdminBulkDeleteHundred.mockResolvedValue({
      requested: 2,
      deleted: 1,
      failed: 1,
      results: [
        { id: 12, deleted: true },
        { id: 11, deleted: false, errorCode: 'HUNDRED_SUBMISSION_NOT_FOUND' }
      ]
    })
    const wrapper = mountPage()
    await flushPromises()
    await switchToHundred(wrapper)
    await wrapper.find('.hof-hundred .hof-queue-all input').setValue(true)

    await wrapper.findAll('.hof-hundred .hof-bulk-bar button').find(button => button.text() === 'hofAdmin.bulkDelete').trigger('click')
    const modal = wrapper.find('.bulk-delete-modal')
    expect(modal.text()).toContain('hofAdmin.bulkDeleteHintModeration(count=2)')
    expect(modal.find('select').findAll('option').map(option => option.attributes('value')))
      .toEqual(['', 'CHEATING_FORGERY', 'WRONG_REVIEW', 'PLAYER_IDENTITY_ISSUE', 'DATA_ERROR', 'ADMIN_CORRECTION', 'OTHER'])

    await confirmBulk(wrapper)
    expect(hofAdminApi.hofAdminBulkDeleteHundred).not.toHaveBeenCalled()
    expect(modal.text()).toContain('hundredAdmin.deleteReasonRequired')

    await modal.find('select').setValue('OTHER')
    await modal.find('.admin-confirm-input').setValue('DELETE')
    await modal.findAll('button').find(button => button.text() === 'hofAdmin.bulkDelete').trigger('click')
    await flushPromises()
    expect(hofAdminApi.hofAdminBulkDeleteHundred).not.toHaveBeenCalled()
    expect(modal.get('.error').text()).toContain('hundredAdmin.deleteReasonText')

    await modal.find('select').setValue('ADMIN_CORRECTION')
    await modal.find('textarea').setValue('cleanup')
    await modal.find('.admin-confirm-input').setValue('DELETE')
    await modal.findAll('button').find(button => button.text() === 'hofAdmin.bulkDelete').trigger('click')
    await flushPromises()
    expect(hofAdminApi.hofAdminBulkDeleteHundred).toHaveBeenCalledWith([11, 12], { reason: 'ADMIN_CORRECTION', reasonText: 'cleanup' })
    expect(modal.text()).toContain('code:HUNDRED_SUBMISSION_NOT_FOUND')
    expect(hofAdminApi.hofAdminHundredList).toHaveBeenCalledTimes(2)
  })

  it('bulk deletes Mark 3 submissions with the same moderation payload shape', async () => {
    hofAdminApi.hofAdminMark3List.mockResolvedValue({
      items: [mark3PendingItem], page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    hofAdminApi.hofAdminBulkDeleteMark3.mockResolvedValue({
      requested: 1, deleted: 1, failed: 0, results: [{ id: 31, deleted: true }]
    })
    const wrapper = mountPage()
    await flushPromises()
    await switchToMark3(wrapper)
    await wrapper.find('.hof-mark3 .hof-queue-all input').setValue(true)
    expect(wrapper.find('.hof-mark3 .hof-bulk-count').text()).toBe('hofAdmin.selectedCount(count=1)')

    await wrapper.findAll('.hof-mark3 .hof-bulk-bar button').find(button => button.text() === 'hofAdmin.bulkDelete').trigger('click')
    const modal = wrapper.find('.bulk-delete-modal')
    expect(modal.find('select').findAll('option').map(option => option.attributes('value')))
      .toEqual(['', 'CHEATING_FORGERY', 'WRONG_REVIEW', 'PLAYER_IDENTITY_ISSUE', 'DATA_ERROR', 'ADMIN_CORRECTION', 'OTHER'])
    await modal.find('select').setValue('DATA_ERROR')
    await modal.find('.admin-confirm-input').setValue('DELETE')
    await modal.findAll('button').find(button => button.text() === 'hofAdmin.bulkDelete').trigger('click')
    await flushPromises()

    expect(hofAdminApi.hofAdminBulkDeleteMark3).toHaveBeenCalledWith([31], { reason: 'DATA_ERROR' })
    expect(modal.text()).toContain('hofAdmin.bulkSummary(requested=1,deleted=1,failed=0)')
    expect(hofAdminApi.hofAdminMark3List).toHaveBeenCalledTimes(2)
  })

  it('renders the WotB server together with the account id in the Hundred and Mark 3 tables and details', async () => {
    hofAdminApi.hofAdminHundredList.mockResolvedValue({
      items: [currentItem], page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    hofAdminApi.hofAdminMark3List.mockResolvedValue({
      items: [mark3PendingItem], page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    hofAdminApi.hofAdminHundredDetail.mockResolvedValue(currentDetail)
    hofAdminApi.hofAdminMark3Detail.mockResolvedValue(mark3PendingDetail)
    const wrapper = mountPage()
    await flushPromises()

    await switchToHundred(wrapper)
    expect(wrapper.find('.hof-hundred .hof-review-pane').exists()).toBe(false)
    await wrapper.find('.hof-hundred [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.hof-review-pane').text()).toContain('CN·game-456')
    await wrapper.find('[data-testid="hof-review-back"]').trigger('click')
    await flushPromises()

    await switchToMark3(wrapper)
    expect(wrapper.find('.hof-mark3 .hof-queue').exists()).toBe(true)
    await wrapper.find('.hof-mark3 [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.hof-review-pane').text()).toContain('EU·game-333')
  })

  it.each(['hundred', 'mark3'])('releases inactive %s overlays across breakpoints and caches its list', async (kind) => {
    const list = kind === 'hundred' ? hofAdminApi.hofAdminHundredList : hofAdminApi.hofAdminMark3List
    const detail = kind === 'hundred' ? hofAdminApi.hofAdminHundredDetail : hofAdminApi.hofAdminMark3Detail
    list.mockResolvedValue({ items: [pendingItem], totalPages: 1, totalItems: 1 })
    detail.mockResolvedValue(pendingDetail)
    const app = document.createElement('div')
    app.id = 'app'
    document.body.appendChild(app)
    const wrapper = mount(HoFAdminPage, { attachTo: app, global: { mocks: { $t: translate, $tm: optionMessages } } })
    try {
      await flushPromises()
      const tab = kind === 'hundred' ? 2 : 3
      await wrapper.findAll('.hof-admin-tabs button')[tab].trigger('click')
      await flushPromises()
      await wrapper.find('[data-testid="hof-queue-open"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('.hof-review-pane').exists()).toBe(true)
      await wrapper.findAll('.hof-admin-tabs button')[0].trigger('click')
      await flushPromises()
      breakpointState.expanded.value = false
      await flushPromises()
      expect(document.body.querySelector('.hof-review-pane')).toBeNull()
      expect(app.inert).not.toBe(true)
      await wrapper.findAll('.hof-admin-tabs button')[tab].trigger('click')
      await flushPromises()
      expect(list).toHaveBeenCalledTimes(1)
      expect(document.body.querySelector('.hof-review-pane[role="dialog"]')).not.toBeNull()
      expect(app.inert).toBe(true)
      await wrapper.findAll('.hof-admin-tabs button')[0].trigger('click')
      await flushPromises()
      expect(document.body.querySelector('.hof-review-pane')).toBeNull()
      expect(app.inert).toBe(false)
    } finally {
      wrapper.unmount()
      app.remove()
    }
  })

  it('review detail is a labelled region with step controls that closes on Escape inside the pane', async () => {
    const wrapper = mountPage()
    await openReviewWithEvidence(wrapper)
    const pane = wrapper.find('.hof-review-pane')
    expect(pane.element.tagName).toBe('SECTION')
    expect(pane.attributes('aria-label')).toBe('hofAdmin.reviewDetail')
    expect(wrapper.find('[data-testid="hof-review-prev"]').attributes('aria-label')).toBe('hofAdmin.reviewPrev')
    expect(wrapper.find('[data-testid="hof-review-decision"]').attributes('role')).toBe('group')

    pane.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.find('.hof-review-pane').exists()).toBe(false)
  })
  it('steps through the queue with previous and next and keeps the current item highlighted', async () => {
    hofAdminApi.hofAdminHundredList.mockResolvedValue({ items: [pendingItem, currentItem], page: 1, size: 50, totalItems: 2, totalPages: 1 })
    hofAdminApi.hofAdminHundredDetail.mockImplementation(async id => (id === pendingItem.id ? pendingDetail : currentDetail))
    hofAdminApi.hofAdminHundredReplays.mockResolvedValue(replayEvidence)
    const wrapper = mountPage()
    await flushPromises()
    await switchToHundred(wrapper)
    await wrapper.find('.hof-hundred [data-testid="hof-queue-open"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.hof-queue-item.is-current').text()).toContain(pendingItem.nicknameSnapshot)
    expect(wrapper.find('[data-testid="hof-review-prev"]').attributes('disabled')).toBeDefined()
    await wrapper.find('[data-testid="hof-review-next"]').trigger('click')
    await flushPromises()
    expect(hofAdminApi.hofAdminHundredDetail).toHaveBeenLastCalledWith(currentItem.id)
    expect(wrapper.find('.hof-queue-item.is-current').text()).toContain(currentItem.nicknameSnapshot)
    expect(wrapper.find('[data-testid="hof-review-next"]').attributes('disabled')).toBeDefined()
  })
  it('shows the claimed and confirmed columns side by side', async () => {
    const wrapper = mountPage()
    await openReviewWithEvidence(wrapper)
    const compare = wrapper.find('.hof-review-compare')
    expect(compare.text()).toContain('hofAdmin.reviewClaimed')
    expect(compare.text()).toContain('hofAdmin.reviewAfterApprove')
    expect(compare.text()).toContain('hofAdmin.reviewDamage')
  })

  it('screenshot lightbox is its own dialog; Escape closes only the lightbox', async () => {
    const wrapper = mountPage()
    await openReviewWithEvidence(wrapper)
    await wrapper.find('.hundred-proof').trigger('click')
    const lightbox = wrapper.find('.screenshot-zoom [role="dialog"]')
    expect(lightbox.exists()).toBe(true)
    await pressEscape()
    expect(wrapper.find('.screenshot-zoom').exists()).toBe(false)
    expect(wrapper.find('.hof-review-pane').exists()).toBe(true)
  })

  it('renders tabs as a tablist and icon-only row actions with accessible names (no emoji glyphs)', async () => {
    hofAdminApi.hofAdminList.mockResolvedValue({
      items: [{
        id: 7, accountId: 111, nickname: 'Player1', tankId: 6481, tankName: 'FV4005',
        battleType: 'RANDOM', damageDealt: 5000, mapName: 'rockfield', createdAt: '2024-01-01T00:00:00Z',
        replayHash: 'h', replaySize: 100, replayAvailable: true
      }],
      page: 1, size: 50, totalItems: 1, totalPages: 1
    })
    const wrapper = mountPage()
    await flushPromises()

    const tablist = wrapper.find('.hof-admin-tabs')
    expect(tablist.attributes('role')).toBe('tablist')
    const tabs = tablist.findAll('[role="tab"]')
    expect(tabs).toHaveLength(4)
    expect(tabs[0].attributes('aria-selected')).toBe('true')
    await tabs[1].trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.hof-admin-tabs [role="tab"]')[1].attributes('aria-selected')).toBe('true')
    await wrapper.findAll('.hof-admin-tabs [role="tab"]')[0].trigger('click')
    await flushPromises()

    const actions = wrapper.findAll('td.actions button')
    expect(actions.map(button => button.attributes('aria-label'))).toEqual(['hofAdmin.download', 'hofAdmin.delete'])
    for (const button of actions) {
      expect(button.find('svg').exists()).toBe(true)
      expect(button.text()).toBe('')
    }
    expect(wrapper.find('.hof-admin-table').text()).not.toMatch(/[⬇🗑✓✗]/u)
    expect(wrapper.find('th.actions').exists()).toBe(true)
  })

  it('applies the shared control styles to section-owned filters and bulk confirm controls', async () => {
    const sheets = []
    const inject = (component, file) => {
      expect(component.__scopeId).toMatch(/^data-v-/)
      const path = fileURLToPath(new URL(file, import.meta.url))
      const { descriptor } = parse(readFileSync(path, 'utf8'), { filename: path })
      for (const block of descriptor.styles) {
        const source = block.src ? readFileSync(resolve(dirname(path), block.src), 'utf8') : block.content
        const { code, errors } = compileStyle({ source, id: component.__scopeId, scoped: block.scoped, filename: path })
        expect(errors).toEqual([])
        const sheet = document.createElement('style')
        sheet.textContent = code
        document.head.appendChild(sheet)
        sheets.push(sheet)
      }
    }
    inject(VehiclePicker, './VehiclePicker.vue')
    inject(HoFAdminRecords, './HoFAdminRecords.vue')
    inject(HoFAdminModeration, './HoFAdminModeration.vue')
    inject(HoFAdminBulkDeleteDialog, './HoFAdminBulkDeleteDialog.vue')
    hofAdminApi.hofAdminHundredList.mockResolvedValue({ items: [pendingItem], page: 1, size: 50, totalItems: 1, totalPages: 1 })
    const wrapper = mount(HoFAdminPage, {
      attachTo: document.body,
      global: { mocks: { $t: translate, $tm: optionMessages }, provide: { [DIALOG_INLINE_KEY]: true } },
    })
    wrappers.push(wrapper)
    try {
      await flushPromises()
      const styled = (element) => {
        const style = getComputedStyle(element.element)
        return { boxSizing: style.boxSizing, minWidth: style.minWidth }
      }
      const control = { boxSizing: 'border-box', minWidth: '0' }
      const sectionControls = () => [
        ...wrapper.findAll('.hof-admin-filters input'),
        ...wrapper.findAll('.hof-admin-filters select'),
      ]

      const sizes = wrapper.find('.page-size [role=radiogroup]')
      expect(sizes.findAll('[role=radio]').map(button => button.text())).toEqual(['20', '50', '100'])
      await sizes.get('[data-value="20"]').trigger('click')
      await flushPromises()
      expect(hofAdminApi.hofAdminList).toHaveBeenLastCalledWith(expect.objectContaining({ size: 20, page: 1 }))

      const records = sectionControls()
      expect(records).toHaveLength(10)
      for (const element of records) expect(styled(element)).toEqual(control)

      await switchToHundred(wrapper)
      const hundred = sectionControls()
      expect(hundred).toHaveLength(4)
      for (const element of hundred) expect(styled(element)).toEqual(control)
      await wrapper.find('.hof-hundred .hof-queue-all input').setValue(true)
      await wrapper.findAll('.hof-hundred .hof-bulk-bar button').find(button => button.text() === 'hofAdmin.bulkDelete').trigger('click')
      const modal = wrapper.find('.bulk-delete-modal')
      expect(styled(modal.find('.admin-confirm-input'))).toEqual(control)
      expect(getComputedStyle(modal.find('select').element).width).toBe('100%')
      await modal.findAll('button').find(button => button.text() === 'hofAdmin.cancel').trigger('click')

      await switchToMark3(wrapper)
      const mark3 = sectionControls()
      expect(mark3).toHaveLength(4)
      for (const element of mark3) expect(styled(element)).toEqual(control)
    } finally {
      for (const sheet of sheets) sheet.remove()
    }
  })
})
