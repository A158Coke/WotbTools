// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    locale: ref('zh'),
    t: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key),
    te: key => key === 'agentTanks.nations.ussr',
  }),
}))

const data = vi.hoisted(() => ({
  fetchTankEncyclopedia: vi.fn(async () => ({
    1: { name: 'T-26', tier: 1, is_premium: false },
    2: { name: 'MT-25', tier: 6, is_premium: false },
    15153: { name: 'BZ-79', tier: 11, is_premium: true },
    27905: { name: 'Object 432U', tier: 11, is_premium: true },
  })),
  fetchTankData: vi.fn(),
  tankImageUrl: vi.fn(id => `https://assets.test/tank_images/${id}.webp`),
  loadTankIconCrops: vi.fn(async () => ({
    1: { canvas_w: 256, canvas_h: 128, x: 0, y: 0, w: 128, h: 100 },
  })),
}))
vi.mock('../scene/agentData.js', () => data)

const research = vi.hoisted(() => ({ loadTechTree: vi.fn(), loadTankModules: vi.fn() }))
vi.mock('../utils/researchCatalog.js', async (importOriginal) => ({
  ...(await importOriginal()),
  loadTechTree: research.loadTechTree,
  loadTankModules: research.loadTankModules,
}))

import AgentTechTree from './AgentTechTree.vue'
import { ALLOWED_VIEWS } from '../app/navigation.js'

const TREE = {
  meta: { nation: 'ussr', gameVersion: '11.21.0.1235', count: 2, premiumRows: 2 },
  nodes: [
    { stem: 'T-26', tankId: 1, listId: 1, tier: 1, price: 0, priceRaw: '0', tags: [], x: 1, y: 5 },
    { stem: 'MT25', tankId: 2, listId: 2, tier: 6, price: 960000, priceRaw: '960000', tags: [], x: 6, y: 9 },
    { stem: 'R230_Object_432U', tankId: 27905, listId: 109, tier: 11, price: 7800000, priceRaw: '7800000', tags: [], x: 11, y: 8, preview: true },
  ],
  pending: [{ stem: 'R228_KR_1', x: 11, y: 5 }],
  edges: [
    { from: 'T-26', to: 'MT25', cost: { xp: 31000 }, costRaw: '31000', sourceModule: 'gun', sourceKind: 'gun' },
  ],
}

const originalMatchMedia = window.matchMedia

function stubPortraitMatchMedia(matches) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query) => ({
      matches: query.includes('orientation: portrait') ? matches : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  })
}

async function mountView(query = {}, router) {
  const activeRouter = router ?? createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div/>' } }] })
  await activeRouter.push({ query: { view: 'agent-techtree', ...query } })
  await activeRouter.isReady()
  const wrapper = mount(AgentTechTree, { global: { plugins: [activeRouter] } })
  await flushPromises()
  return { wrapper, router: activeRouter }
}

beforeEach(() => {
  vi.clearAllMocks()
  research.loadTechTree.mockImplementation(async nation => ({ ...TREE, meta: { ...TREE.meta, nation } }))
})

afterEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  })
  vi.useRealTimers()
})

describe('视图注册', () => {
  it('agent-techtree 是合法深链视图', () => {
    expect(ALLOWED_VIEWS).toContain('agent-techtree')
  })
})

describe('树态', () => {
  it('渲染国别页签、单元格（名称联表 tank_cache）与研发连线', async () => {
    const { wrapper } = await mountView()
    expect(wrapper.find('[data-testid="techtree-nation-ussr"]').exists()).toBe(true)
    const cells = wrapper.findAll('[data-testid^="techtree-cell-"]')
    expect(cells).toHaveLength(3)
    expect(wrapper.find('[data-testid="techtree-cell-T-26"]').text()).toContain('T-26')
    expect(wrapper.find('[data-testid="techtree-cell-MT25"]').text()).toContain('31k')
    const previewCell = wrapper.find('[data-testid="techtree-cell-R230_Object_432U"]')
    expect(previewCell.classes()).toContain('is-preview')
    expect(previewCell.text()).toContain('Object 432U')
    expect(previewCell.text()).toContain('XI')
    expect(wrapper.findAll('path.tt-edge')).toHaveLength(1)
  })

  it('pending（已登记未实装）渲染为占位，不造名称', async () => {
    const { wrapper } = await mountView()
    const pending = wrapper.find('[data-testid="techtree-pending-R228_KR_1"]')
    expect(pending.exists()).toBe(true)
    expect(pending.classes()).toContain('is-pending')
  })

  it('科技树加载失败 → 错误态 + 重试，不渲染半残网格', async () => {
    research.loadTechTree.mockRejectedValue(new Error('404'))
    const { wrapper } = await mountView()
    expect(wrapper.find('[data-testid="techtree-error"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="techtree-grid"]').exists()).toBe(false)
  })

  it('等级条（客户端 LevelCell 语义）：minLevel..maxLevel 逐列罗马数字（other 树列 1..7 = IV..X）', async () => {
    research.loadTechTree.mockResolvedValue({
      meta: { nation: 'other', premiumRows: 1 },
      nodes: [
        { stem: 'A', tankId: 1, tier: 4, x: 1, y: 4 },
        { stem: 'B', tankId: 2, tier: 5, x: 2, y: 4 },
      ],
      pending: [],
      edges: [],
    })
    const { wrapper } = await mountView({ nation: 'other' })
    const ruler = wrapper.findAll('.tt-ruler-cell')
    expect(ruler).toHaveLength(2)
    expect(ruler[0].text()).toBe('IV')
    expect(ruler[1].text()).toBe('V')
  })

  it('XI 预览列：等级条窗口含 11（真实数据列连续 1..11 → I..XI）', async () => {
    research.loadTechTree.mockImplementation(async nation => ({
      meta: { nation, premiumRows: 2 },
      nodes: [
        ...Array.from({ length: 10 }, (_, i) => ({
          stem: `V${i + 1}`, tankId: i + 1, tier: i + 1, x: i + 1, y: 5,
        })),
        { stem: 'R230_Object_432U', tankId: 27905, tier: 11, x: 11, y: 8, preview: true },
      ],
      pending: [],
      edges: [],
    }))
    const { wrapper } = await mountView()
    const ruler = wrapper.findAll('.tt-ruler-cell')
    expect(ruler).toHaveLength(11)
    expect(ruler[0].text()).toBe('I')
    expect(ruler[9].text()).toBe('X')
    expect(ruler[10].text()).toBe('XI')
  })

  it('金币车只由卡片边框标记（金）：不渲染金币车带、「高级」徽标', async () => {
    const { wrapper } = await mountView()
    const premium = wrapper.find('[data-testid="techtree-cell-R230_Object_432U"]')
    expect(premium.classes()).toContain('is-premium')
    expect(premium.classes()).not.toContain('is-collector')
    expect(wrapper.find('[data-testid="techtree-cell-T-26"]').classes()).not.toContain('is-premium')
    expect(wrapper.find('[data-testid="techtree-premium-band"]').exists()).toBe(false)
    expect(wrapper.find('.tt-pill.is-premium').exists()).toBe(false)
  })

  it('收藏车用蓝色边框类；同时是金币车时金色优先', async () => {
    data.fetchTankEncyclopedia.mockResolvedValueOnce({
      1: { name: 'T-26', tier: 1, is_collector: true },
      2: { name: 'MT-25', tier: 6 },
      27905: { name: 'Object 432U', tier: 11, is_premium: true, is_collector: true },
    })
    const { wrapper } = await mountView()
    expect(wrapper.find('[data-testid="techtree-cell-T-26"]').classes()).toContain('is-collector')
    const both = wrapper.find('[data-testid="techtree-cell-R230_Object_432U"]')
    expect(both.classes()).toContain('is-premium')
    expect(both.classes()).not.toContain('is-collector')
  })
})

describe('坦克入口', () => {
  it('点击坦克 → 坦克百科详情；科技树页签参数不带过去', async () => {
    const { wrapper, router } = await mountView({ nation: 'ussr' })
    await wrapper.find('[data-testid="techtree-cell-T-26"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ view: 'agent-tankopedia', tank: '1' })
    expect(router.currentRoute.value.query.nation).toBeUndefined()
  })

  it('旧深链 ?tank=：自动转到坦克百科详情（研发弹窗在详情页里）', async () => {
    const { router } = await mountView({ tank: '1' })
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ view: 'agent-tankopedia', tank: '1' })
  })
})

it('nation keyboard navigation moves focus until activation', async () => {
  const { wrapper, router } = await mountView()
  const tabs = wrapper.findAll('[role="tab"]')
  await tabs[0].trigger('keydown', { key: 'End' })
  expect(tabs.at(-1).attributes('tabindex')).toBe('0')
  expect(router.currentRoute.value.query.nation).toBeUndefined()
  await tabs[1].trigger('click')
  await flushPromises()
  expect(wrapper.findAll('[role="tab"][tabindex="0"]')).toHaveLength(1)
  await tabs.at(-1).trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.query.nation).toBe('european')
  wrapper.unmount()
})

describe('全端统一拓扑画布与缩放控制', () => {
  it('竖屏统一渲染 techtree-grid + 连线 + 等级标尺 + 缩放栏，废除 tierRows 与车种筛选', async () => {
    stubPortraitMatchMedia(true)
    const { wrapper, router } = await mountView({ nation: 'ussr' })

    expect(wrapper.find('[data-testid="techtree-grid"]').exists()).toBe(true)
    expect(wrapper.findAll('path.tt-edge')).toHaveLength(1)
    expect(wrapper.find('.tt-ruler').exists()).toBe(true)
    expect(wrapper.find('[data-testid="techtree-zoom-controls"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="techtree-tiers"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="techtree-type-filter"]').exists()).toBe(false)

    // 竖屏初始为 72% 适度缩放
    expect(wrapper.find('[data-testid="techtree-zoom-reset"]').text()).toBe('72%')
    expect(wrapper.find('.tt-body').attributes('style')).toContain('scale(0.72)')

    // 缩放操作：放大、缩小、重置、适应全树
    await wrapper.find('[data-testid="techtree-zoom-in"]').trigger('click')
    expect(wrapper.find('[data-testid="techtree-zoom-reset"]').text()).toBe('84%')

    await wrapper.find('[data-testid="techtree-zoom-out"]').trigger('click')
    expect(wrapper.find('[data-testid="techtree-zoom-reset"]').text()).toBe('72%')

    await wrapper.find('[data-testid="techtree-zoom-reset"]').trigger('click')
    expect(wrapper.find('[data-testid="techtree-zoom-reset"]').text()).toBe('100%')

    const scrollEl = wrapper.find('[data-testid="techtree-grid"]').element
    const fitBtn = wrapper.find('[data-testid="techtree-zoom-fit"]')

    // 3 列树（648px 宽）在 390px 视口可完整放下（~55% >= 46%），显示 fit 模式与 zoom_fit 语义
    Object.defineProperty(scrollEl, 'clientWidth', { configurable: true, value: 390 })
    Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, value: 600 })
    await fitBtn.trigger('click')
    expect(Number.parseInt(wrapper.find('[data-testid="techtree-zoom-reset"]').text(), 10)).toBe(55)
    expect(fitBtn.attributes('data-fit-mode')).toBe('fit')
    expect(fitBtn.attributes('aria-label')).toBe('research.zoom_fit')

    // 视口缩窄到 240px（理想比例 32% < 46%）：钳制到 46% 触控底线、禁用缩小并切换为 zoom_min 语义
    Object.defineProperty(scrollEl, 'clientWidth', { configurable: true, value: 240 })
    Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, value: 600 })
    await fitBtn.trigger('click')
    expect(Number.parseInt(wrapper.find('[data-testid="techtree-zoom-reset"]').text(), 10)).toBe(46)
    expect(fitBtn.attributes('data-fit-mode')).toBe('min')
    expect(fitBtn.attributes('aria-label')).toBe('research.zoom_min')
    expect(wrapper.find('[data-testid="techtree-zoom-out"]').attributes('disabled')).toBeDefined()

    // 竖屏缩放态点击坦克节点仍正确跳转坦克百科
    await wrapper.find('[data-testid="techtree-cell-T-26"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ view: 'agent-tankopedia', tank: '1' })
    wrapper.unmount()
  })

  it('同国家返回沿用会话缩放记忆，切换新国家复位为默认缩放', async () => {
    stubPortraitMatchMedia(true)
    const { wrapper, router } = await mountView({ nation: 'ussr' })
    await wrapper.find('[data-testid="techtree-zoom-in"]').trigger('click')
    expect(wrapper.find('[data-testid="techtree-zoom-reset"]').text()).toBe('84%')

    // 模拟跳转坦克详情后返回同一国家科技树
    wrapper.unmount()
    const returned = await mountView({ nation: 'ussr' }, router)
    expect(returned.wrapper.find('[data-testid="techtree-zoom-reset"]').text()).toBe('84%')

    // 切换未调过的新国家 → 复位到竖屏默认 72%
    await returned.wrapper.find('[data-testid="techtree-nation-germany"]').trigger('click')
    await flushPromises()
    expect(returned.wrapper.find('[data-testid="techtree-zoom-reset"]').text()).toBe('72%')
    returned.wrapper.unmount()
  })

  it('双指捏合连续缩放并短暂抑制松手误点击卡片跳转', async () => {
    vi.useFakeTimers()
    stubPortraitMatchMedia(true)
    const { wrapper, router } = await mountView({ nation: 'ussr' })
    const scrollEl = wrapper.find('[data-testid="techtree-grid"]').element

    scrollEl.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 200 }))
    scrollEl.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 200 }))
    scrollEl.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, pointerType: 'touch', clientX: 250, clientY: 200, cancelable: true }))
    await nextTick()

    // 间距从 100 扩到 150 -> 0.72 * 1.5 = 1.08 (108%)
    expect(wrapper.find('[data-testid="techtree-zoom-reset"]').text()).toBe('108%')

    scrollEl.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, pointerType: 'touch', clientX: 250, clientY: 200 }))
    scrollEl.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 200 }))

    // 松手瞬间触发误点卡片应被抑制
    await wrapper.find('[data-testid="techtree-cell-T-26"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.view).toBe('agent-techtree')

    // 抑制窗口结束后正常点击卡片可跳转
    vi.advanceTimersByTime(400)
    await wrapper.find('[data-testid="techtree-cell-T-26"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ view: 'agent-tankopedia', tank: '1' })
    wrapper.unmount()
  })
})
