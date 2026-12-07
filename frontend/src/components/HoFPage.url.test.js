// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { ApiError } from '../utils/http.js'
import { createMemoryHistory, createRouter } from 'vue-router'
import HoFPage from './HoFPage.vue'
import { DIALOG_INLINE_KEY } from '../shared/dialog.js'

let authenticated = true
let tokenClaims = null
const api = vi.hoisted(() => ({
  login: vi.fn(() => Promise.resolve(undefined)),
  logout: vi.fn(() => Promise.resolve(undefined))
}))

const lbApi = vi.hoisted(() => ({
  hofList: vi.fn(() => Promise.resolve({ items: [], page: 1, size: 50, totalItems: 0, totalPages: 0 })),
  hofVehicleOptions: vi.fn(() => Promise.resolve([])),
  hofUpload: vi.fn(() => Promise.resolve({ status: 'ok', arenaId: 'a1' })),
  hofDownload: vi.fn(() => Promise.resolve(undefined)),
  hofHundredList: vi.fn(() => Promise.resolve({ vehicleId: null, vehicleName: '', items: [], page: 1, size: 50, totalItems: 0, totalPages: 0 })),
  hofHundredSubmit: vi.fn(() => Promise.resolve({ id: 1, status: 'PENDING' })),
  hofHundredCancel: vi.fn(() => Promise.resolve({ id: 1, status: 'CANCELLED' })),
  hofHundredMyStatus: vi.fn(() => Promise.resolve({ current: [], pending: [], rejected: [] })),
  hofMark3List: vi.fn(() => Promise.resolve({ vehicleId: null, vehicleName: '', items: [], page: 1, size: 50, totalItems: 0, totalPages: 0 })),
  hofMark3Submit: vi.fn(() => Promise.resolve({ id: 3, status: 'PENDING' })),
  hofMark3Cancel: vi.fn(() => Promise.resolve({ id: 3, status: 'CANCELLED' })),
  hofMark3MyStatus: vi.fn(() => Promise.resolve({ current: [], pending: [], rejected: [] }))
}))

const connectivityState = vi.hoisted(() => ({ state: null }))
vi.mock('../composables/useConnectivity.js', async () => {
  const { ref } = await import('vue')
  connectivityState.state = ref('online')
  connectivityState.settled = ref(true)
  return { useConnectivity: () => ({ connectivity: connectivityState.state, settled: connectivityState.settled, isSettled: () => connectivityState.settled.value, whenSettled: () => Promise.resolve() }) }
})

vi.mock('../composables/useAuth.js', () => ({
  useAuth: () => ({
    isAuthenticated: () => authenticated,
    login: api.login,
    logout: api.logout,
    initPromise: Promise.resolve(true),
    tokenParsed: ref(tokenClaims)
  })
}))

vi.mock('../api/hall-of-fame.js', () => lbApi)

const layout = vi.hoisted(() => ({ compact: false }))
vi.mock('../composables/useBreakpoint.js', async () => {
  const { computed } = await import('vue')
  return { useBreakpoint: () => ({ isCompact: computed(() => layout.compact), isExpanded: computed(() => !layout.compact) }) }
})

vi.mock('../utils/helpers.js', () => ({
  mapLabel: () => '',
  fileKey: file => [file.webkitRelativePath || file.name, file.size, file.lastModified].join(':')
}))

vi.mock('../utils/display.js', () => ({
  apiErrorLabel: (t, te, error) => (error?.code ? 'err:' + error.code : 'api-error'),
  replayValueLabel: (t, te, value) => value,
  formatDateTimeMinute: value => value || ''
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    locale: ref('zh'),
    t: key => key,
    te: () => true
  })
}))


describe('HoFPage URL 状态', () => {
  async function mountAt(query) {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })
    await router.push({ path: '/', query: { view: 'hof', ...query } })
    const wrapper = mount(HoFPage, { global: { plugins: [router], mocks: { $t: key => key }, provide: { [DIALOG_INLINE_KEY]: true } } })
    await flushPromises()
    return { wrapper, router }
  }

  beforeEach(() => {
    connectivityState.state.value = 'online'
    vi.clearAllMocks()
    layout.compact = false
    lbApi.hofList.mockResolvedValue({ items: [], page: 1, size: 50, totalItems: 0, totalPages: 5 })
    lbApi.hofVehicleOptions.mockResolvedValue([])
    lbApi.hofHundredList.mockResolvedValue({ items: [], page: 1, size: 50, totalItems: 0, totalPages: 0 })
    lbApi.hofHundredMyStatus.mockResolvedValue({ current: [], pending: [], rejected: [] })
  })

  it('打开带筛选的链接：按 URL 请求单场榜', async () => {
    await mountAt({ page: '3', tank: '4657', bt: 'RATING', nick: 'abc', limit: '100' })
    expect(lbApi.hofList).toHaveBeenCalledWith(expect.objectContaining({ page: 3, size: 100, tankId: 4657, battleType: 'RATING', nickname: 'abc' }))
  })

  it('深链车辆不在选项里：选择器仍显示为已选，未知车名回退为 #id', async () => {
    const { wrapper } = await mountAt({ tank: '4657' })
    const box = wrapper.find('.hof-vehicle-select input[role="combobox"]')
    expect(box.attributes('data-value')).toBe('4657')
    expect(box.element.value).toBe('#4657')
    expect(wrapper.find('.lb-filter-hint strong').text()).toBe('#4657')
  })

  it('深链车辆能从 Tier X 车表或榜单行解析出车名时显示真实车名，而不是 #id', async () => {
    const { wrapper } = await mountAt({ tank: '385' })
    expect(wrapper.find('.hof-vehicle-select input[role="combobox"]').element.value).toBe('Progetto 65')

    lbApi.hofVehicleOptions.mockResolvedValue([{ tankId: 4657, tankName: '#4657', nation: 'GERMANY', type: 'HEAVY_TANK', tier: 8 }])
    lbApi.hofList.mockResolvedValue({
      items: [{ id: 9, rank: 1, nickname: 'A', tankId: 4657, tankName: 'Löwe', battleType: 'RANDOM', damageDealt: 5000, mapName: 'm', replayAvailable: false }],
      page: 1, size: 50, totalItems: 1, totalPages: 1,
    })
    const second = await mountAt({ tank: '4657' })
    expect(second.wrapper.find('.hof-vehicle-select input[role="combobox"]').element.value).toBe('Löwe')
    const labels = second.wrapper.findAll('.hof-vehicle-select [role="option"] .vp-label').map(label => label.text())
    expect(labels).toContain('Löwe')
    expect(labels).not.toContain('#4657')
  })

  it('打开百场链接：直接进入百场 Tab 并按车辆请求', async () => {
    await mountAt({ tab: 'hundred', tank: '12345', page: '2' })
    expect(lbApi.hofHundredList).toHaveBeenCalledWith(expect.objectContaining({ page: 2, vehicleId: 12345 }))
    expect(lbApi.hofList).not.toHaveBeenCalled()
  })

  it('切换 Tab 写进 URL；后退恢复上一个 Tab', async () => {
    const { wrapper, router } = await mountAt({})
    expect(router.currentRoute.value.query).toEqual({ view: 'hof' })
    const tabs = wrapper.findAll('.tabs button')
    await tabs[1].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ view: 'hof', tab: 'hundred' })
    lbApi.hofList.mockClear()
    await router.push({ query: { view: 'hof', page: '2' } })
    await flushPromises()
    expect(wrapper.findAll('.tabs button')[0].classes()).toContain('active')
    expect(lbApi.hofList).toHaveBeenCalledWith(expect.objectContaining({ page: 2 }))
    router.back()
    await vi.waitFor(() => expect(wrapper.findAll('.tabs button')[1].classes()).toContain('active'))
  })

  it('离开名人堂（view 变了）后不再改写 URL', async () => {
    const { router } = await mountAt({})
    await router.replace({ query: { view: 'replay' } })
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ view: 'replay' })
  })
})


describe('HoFPage 手机布局', () => {
  beforeEach(() => {
    connectivityState.state.value = 'online'
    vi.clearAllMocks()
    layout.compact = true
    lbApi.hofVehicleOptions.mockResolvedValue([])
    lbApi.hofList.mockResolvedValue({
      items: [{
        id: 1, rank: 1, nickname: 'A', tankId: 7, tankName: 'Leopard 1', battleType: 'RANDOM',
        damageDealt: 10483, mapName: 'm', version: '11.15.0_eu', battleTime: '2026-08-20T10:00:00Z',
        createdAt: '2026-08-21T12:30:00Z', replayAvailable: true,
      }],
      page: 1, size: 50, totalItems: 1, totalPages: 1,
    })
  })

  async function mountCompact(query = {}) {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })
    await router.push({ path: '/', query: { view: 'hof', ...query } })
    const wrapper = mount(HoFPage, { global: { plugins: [router], mocks: { $t: key => key }, provide: { [DIALOG_INLINE_KEY]: true } } })
    await flushPromises()
    return wrapper
  }

  it('默认紧凑表格 + 原地高频筛选（无 Sheet）；支持原地展开次高频筛选与表格/卡片无损切换', async () => {
    const wrapper = await mountCompact()
    const single = wrapper.get('[data-hof-pane="single"]')
    expect(single.find('.tablewrap').exists()).toBe(true)
    expect(single.find('[data-testid="hof-cards"]').exists()).toBe(false)
    expect(single.find('[data-testid="hof-primary-filters"] .hof-vehicle-select').exists()).toBe(true)
    expect(single.find('[data-testid="hof-primary-filters"] .lb-nick-input').exists()).toBe(true)
    expect(single.find('[data-testid="hof-more-filters"]').exists()).toBe(false)
    expect(wrapper.find('.sheet').exists()).toBe(false)
    expect(wrapper.findAll('.dialog-scrim').every(scrim => (scrim.attributes('style') || '').includes('display: none'))).toBe(true)

    await single.get('[data-testid="filter-toggle"]').trigger('click')
    expect(single.get('[data-testid="filter-toggle"]').attributes('aria-expanded')).toBe('true')
    expect(single.find('[data-testid="hof-more-filters"]').exists()).toBe(true)
    expect(wrapper.find('.sheet').exists()).toBe(false)
    expect(wrapper.findAll('.dialog-scrim').every(scrim => (scrim.attributes('style') || '').includes('display: none'))).toBe(true)
    await single.get('[data-testid="filter-toggle"]').trigger('click')
    expect(single.find('[data-testid="hof-more-filters"]').exists()).toBe(false)

    await single.get('[data-testid="hof-layout-cards"]').trigger('click')
    expect(single.find('[data-testid="hof-cards"]').exists()).toBe(true)
    expect(single.find('.tablewrap').exists()).toBe(false)
    const cardText = single.get('[data-testid="hof-cards"] .lb-card').text()
    expect(cardText).toContain('11.15.0')
    expect(cardText).toContain('2026-08-21T12:30:00Z')
    expect(cardText).toContain('hof.version')
    expect(cardText).toContain('hof.upload_time')

    await single.get('[data-testid="hof-layout-table"]').trigger('click')
    expect(single.find('.tablewrap').exists()).toBe(true)
    wrapper.unmount()
  })

  it('已生效的筛选显示为 chip；移除 chip 清掉该条件并重新请求', async () => {
    const wrapper = await mountCompact({ bt: 'RATING', nick: 'abc' })
    const chips = wrapper.findAll('[data-testid="filter-chip"]').map(c => c.attributes('data-key'))
    expect(chips).toEqual(['bt', 'nick'])
    lbApi.hofList.mockClear()
    await wrapper.find('[data-testid="filter-chip"][data-key="bt"]').trigger('click')
    await flushPromises()
    expect(lbApi.hofList).toHaveBeenCalledWith(expect.objectContaining({ battleType: '', nickname: 'abc', page: 1 }))
    wrapper.unmount()
  })

  it('三环手机端默认紧凑表格 + 3 维筛选顶部常驻，切卡片后右侧主值仍高亮三环场数', async () => {
    lbApi.hofMark3List.mockResolvedValue({
      vehicleId: null,
      vehicleName: '',
      items: [
        { id: 31, rank: 1, vehicleId: 385, vehicleName: 'Progetto 65', nickname: 'Fast', approvedBattleCount: 76, approvedAverageDamage: 3980, approvedWinRate: 68.25, approvedAt: '2026-08-24T00:00:00Z' },
        { id: 32, rank: 2, vehicleId: 385, vehicleName: 'Progetto 65', nickname: 'HigherDmg', approvedBattleCount: 84, approvedAverageDamage: 4320, approvedWinRate: 70.5, approvedAt: '2026-08-25T00:00:00Z' },
      ],
      page: 1,
      size: 50,
      totalItems: 2,
      totalPages: 1,
    })
    const wrapper = await mountCompact({ tab: 'mark3' })
    const mark3 = wrapper.get('[data-hof-pane="mark3"]')
    expect(mark3.find('.tablewrap').exists()).toBe(true)
    expect(mark3.find('[data-testid="filter-toggle"]').exists()).toBe(false)
    expect(mark3.findAll('.mark3-filter select')).toHaveLength(2)
    expect(mark3.find('.mark3-vehicle-select').exists()).toBe(true)

    await mark3.get('[data-testid="hof-layout-cards"]').trigger('click')
    const cards = mark3.findAll('[data-testid="mark3-cards"] .lb-card')
    expect(cards).toHaveLength(2)
    expect(cards[0].get('.lb-card-value').text()).toContain('76')
    expect(cards[0].get('.lb-card-value').text()).toContain('mark3.battleCount')
    expect(cards[0].get('.lb-card-value').text()).not.toContain('3,980')
    expect(cards[0].get('.lb-card-meta').text()).toContain('mark3.avgDamage')
    expect(cards[0].get('.lb-card-meta').text()).toContain('3,980')
    expect(cards[1].get('.lb-card-value').text()).toContain('84')
    wrapper.unmount()
  })
})
