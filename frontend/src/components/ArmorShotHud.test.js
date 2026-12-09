// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount as mountVue } from '@vue/test-utils'
import ArmorShotHud from './ArmorShotHud.vue'

const data = vi.hoisted(() => ({ fetchTankData: vi.fn() }))
vi.mock('../scene/agentData.js', () => data)
const research = vi.hoisted(() => ({ loadDevices: vi.fn() }))
vi.mock('../utils/researchCatalog.js', async (importOriginal) => ({
  ...(await importOriginal()),
  loadDevices: research.loadDevices,
}))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: key => key }) }))

const distanceState = { distance: 100, min: 3, max: 500, readOnly: false }
const mount = (component, options) => mountVue(component, { ...options, props: { distanceState, ...options.props } })

const TANK = {
  tank_id: 1,
  configs: [
    { label: 'Gun A', shells: [{ type: 'ap', damage: 400, penetration: 200 }, { type: 'he', damage: 500, penetration: 60 }] },
    { label: 'Gun B', shells: [{ type: 'ap', damage: 300, penetration: 220 }, { type: 'ap_cr_premium', damage: 280, penetration: 300 }, { type: 'he', damage: 400, penetration: 70 }] },
  ],
}
const CATALOG = { devices: [{ id: 103, icon: 'calibrated' }, { id: 110, icon: 'enhanced' }, { id: 122, icon: 'improvedPitchLimitsSystem' }] }

beforeEach(() => {
  data.fetchTankData.mockReset().mockResolvedValue(TANK)
  research.loadDevices.mockReset().mockResolvedValue(CATALOG)
})
afterEach(() => { document.body.innerHTML = '' })

describe('ArmorShotHud（右侧弹种与装备图标）', () => {
  it('弹种提示中的穿深只在最后取整', async () => {
    const shells = [
      { type: 'ap', name: 'AP M73', penetration: 200.49 }, { type: 'ap_cr_premium', penetration: 300.49 },
      { type: 'heat', penetration: 310.5 }, { type: 'he', penetration: 60.5 },
      { type: 'he', type_id: 0, penetration: 200.49 }, { type: 'unknown', penetration: 201.49 },
    ]
    data.fetchTankData.mockResolvedValueOnce({ configs: [{ shells }] })
    const wrapper = mount(ArmorShotHud, { props: { shooterId: 1, eqcal: '0' } })
    await flushPromises()
    for (const [eqcal, expected] of [['0', [200, 300, 311, 61, 200, 201]], ['1', [213, 319, 332, 65, 213, 201]]]) {
      await wrapper.setProps({ eqcal })
      for (let shell = 0; shell < expected.length; shell++) {
        await wrapper.setProps({ shell })
        const button = wrapper.get(`[data-testid="hud-shell-${shell}"]`)
        expect(button.text()).toBe('')
        expect(button.attributes('title')).toContain(`${expected[shell]}mm`)
        expect(button.attributes('aria-label')).toBe(button.attributes('title'))
      }
    }
    await wrapper.setProps({ shell: 0, eqenh: '1', eqpitch: '1', pitchAvailable: true })
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toContain(' · 213mm · ')
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toMatch(/^AP M73 · 213mm/)
    expect(data.fetchTankData).toHaveBeenCalledOnce()
    expect(shells[0].penetration).toBe(200.49)
  })

  it('并驾齐驱：HUD 弹种穿深与期望伤害按射手车五系数缩放', async () => {
    data.fetchTankData.mockResolvedValueOnce({
      configs: [{ shells: [{ type: 'ap', damage: 400, penetration: 200 }] }],
      equalizer: { health: 1, penetration: 2, module_health: 1, damage: 1.5, armor: 1 },
    })
    const wrapper = mount(ArmorShotHud, { props: { shooterId: 1, equalize: false } })
    await flushPromises()
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toContain('200mm')
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toMatch(/ · 400$/)
    await wrapper.setProps({ equalize: true })
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toContain('400mm')
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toMatch(/ · 600$/)
  })

  it('突击弹图标提示按当前距离计算期望伤害（APCR 专用）', async () => {
    data.fetchTankData.mockResolvedValueOnce({
      mechanics: [{
        name: 'TrayShell',
        kinds: ['ARMOR_PIERCING_CR'],
        sectors: [
          { distance: 50, factor: 1.4 },
          { distance: 120, factor: 1.2 },
          { distance: 200, factor: 1.0 },
          { distance: 720, factor: 0.8 },
        ],
      }],
      configs: [{
        shells: [
          { type: 'ap_cr', type_id: 1, damage: 310, penetration: 255 },
          { type: 'ap', type_id: 0, damage: 310, penetration: 255 },
          { type: 'he', type_id: 3, damage: 520, penetration: 62 },
        ],
      }],
    })
    const wrapper = mount(ArmorShotHud, { props: { shooterId: 1 } })
    await flushPromises()
    const title = index => wrapper.get(`[data-testid="hud-shell-${index}"]`).attributes('title')
    for (const [distance, damage] of [[30, 434], [100, 372], [150, 310], [500, 248]]) {
      await wrapper.setProps({ distanceState: { ...distanceState, distance } })
      expect(title(0).endsWith(` · ${damage}`)).toBe(true)
    }
    await wrapper.setProps({ distanceState: { ...distanceState, distance: 50, exactDistance: 50.4 } })
    expect(title(0).endsWith(' · 372')).toBe(true)
    await wrapper.setProps({ distanceState: { ...distanceState, distance: 50, exactDistance: 50 } })
    expect(title(0).endsWith(' · 434')).toBe(true)
    await wrapper.setProps({ distanceState: null })
    expect(title(0).endsWith(' · 434')).toBe(false)
    await wrapper.setProps({ distanceState: { ...distanceState, distance: 150 } })
    expect(title(1).endsWith(' · 310')).toBe(true)
    expect(title(2).endsWith(' · 520')).toBe(true)
  })

  it('按各炮弹near/far衰减，包含有衰减的HEAT；HE/缺far/等值保持', async () => {
    data.fetchTankData.mockResolvedValueOnce({ shells: [
      { type: 'ap', penetration: 300, penetration_far: 260 },
      { type: 'ap_cr', penetration: 300, penetration_far: 220 },
      { type: 'heat', penetration: 300, penetration_far: 280 },
      { type: 'heat', penetration: 300, penetration_far: 300 },
      { type: 'he', penetration: 60, penetration_far: 20 },
      { type: 'ap', penetration: 300 },
    ] })
    const wrapper = mount(ArmorShotHud, { props: { shooterId: 1 } })
    await flushPromises()
    for (const [distance, values] of [[3, [300,300,300,300,60,300]], [100,[300,300,300,300,60,300]], [300,[280,260,290,300,60,300]], [500,[260,220,280,300,60,300]]]) {
      await wrapper.setProps({ distanceState: { ...distanceState, distance } })
      for (let shell = 0; shell < values.length; shell++) {
        await wrapper.setProps({ shell })
        expect(wrapper.get(`[data-testid="hud-shell-${shell}"]`).attributes('title')).toContain(` · ${values[shell]}mm · `)
      }
    }
    await wrapper.setProps({ shell: 0, eqcal: '1' })
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toContain(' · 276mm · ')
  })

  it('回放校准默认值参与穿深，显式关闭优先', async () => {
    const wrapper = mount(ArmorShotHud, { props: { shooterId: 1, calibratedDefault: true } })
    await flushPromises()
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toContain(' · 233mm · ')
    await wrapper.setProps({ eqcal: '0' })
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toContain(' · 220mm · ')
    await wrapper.setProps({ eqcal: null })
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toContain(' · 233mm · ')
  })

  it('缺失和非法穿深显示破折号，不伪造成零', async () => {
    data.fetchTankData.mockResolvedValueOnce({ configs: [{ shells: [undefined, null, NaN, Infinity, -1, 0].map(penetration => ({ type: 'ap', penetration })) }] })
    const wrapper = mount(ArmorShotHud, { props: { shooterId: 1, eqcal: '1' } })
    await flushPromises()
    for (let shell = 0; shell < 6; shell++) {
      await wrapper.setProps({ shell })
      expect(wrapper.get(`[data-testid="hud-shell-${shell}"]`).attributes('title')).toContain(shell === 5 ? ' · 0mm · ' : ' · —mm · ')
    }
  })

  it('按射击方配置渲染弹种图标与装备图标', async () => {
    const wrapper = mount(ArmorShotHud, { props: { shooterId: 1, scfg: 1 } })
    await flushPromises()
    expect(wrapper.emitted('ready').at(-1)).toEqual([true])
    expect(wrapper.findAll('[data-testid^="hud-shell-"]')).toHaveLength(3)
    expect(wrapper.find('[data-testid="hud-calibrated"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="hud-enhanced"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="hud-shell-0"]').attributes('aria-pressed')).toBe('true')
  })

  it('目标车可用 122 时显示俯仰配件按钮；默认值来自回放，点击发出反向值', async () => {
    const wrapper = mount(ArmorShotHud, {
      props: { shooterId: 1, scfg: 1, pitchAvailable: true, pitchDefault: true },
    })
    await flushPromises()
    const button = wrapper.find('[data-testid="hud-pitch-device"]')
    expect(button.exists()).toBe(true)
    expect(button.attributes('aria-pressed')).toBe('true')
    await button.trigger('click')
    expect(wrapper.emitted('pitch').at(-1)).toEqual([false])

    const manual = mount(ArmorShotHud, {
      props: { shooterId: 1, scfg: 1, pitchAvailable: true, eqpitch: '0' },
    })
    await flushPromises()
    expect(manual.find('[data-testid="hud-pitch-device"]').attributes('aria-pressed')).toBe('false')
  })

  it('目标车没有 122 槽位时不显示俯仰配件按钮', async () => {
    const wrapper = mount(ArmorShotHud, { props: { shooterId: 1, scfg: 1, pitchAvailable: false } })
    await flushPromises()
    expect(wrapper.find('[data-testid="hud-pitch-device"]').exists()).toBe(false)
  })

  it('缺省 scfg/config 时使用最后一档（与 viewer 的缺省一致）', async () => {
    const wrapper = mount(ArmorShotHud, { props: { shooterId: 1 } })
    await flushPromises()
    expect(wrapper.findAll('[data-testid^="hud-shell-"]')).toHaveLength(3)
    expect(wrapper.find('[data-testid="hud-shell-0"]').attributes('aria-pressed')).toBe('true')
  })

  it('config shells 为空时回退坦克顶层弹表；完全没有弹表时不发 ready', async () => {
    data.fetchTankData.mockResolvedValueOnce({
      tank_id: 1,
      configs: [{ label: 'Gun A', shells: [] }],
      shells: [{ type: 'ap', damage: 300, penetration: 220 }],
    })
    const fallback = mount(ArmorShotHud, { props: { shooterId: 1 } })
    await flushPromises()
    expect(fallback.emitted('ready').at(-1)).toEqual([true])
    expect(fallback.findAll('[data-testid^="hud-shell-"]')).toHaveLength(1)

    data.fetchTankData.mockResolvedValueOnce({ tank_id: 1, configs: [] })
    const none = mount(ArmorShotHud, { props: { shooterId: 1 } })
    await flushPromises()
    expect(none.emitted('ready').at(-1)).toEqual([false])
    expect(none.findAll('[data-testid^="hud-shell-"]')).toHaveLength(0)
  })

  it('点按弹种图标展开可见参数面板，触屏无需依赖 title；再点收起', async () => {
    const wrapper = mount(ArmorShotHud, { props: { shooterId: 1 }, attachTo: document.body })
    await flushPromises()
    const detail = () => document.querySelector('[data-testid="armor-shell-detail"]')
    const button = index => wrapper.get(`[data-testid="hud-shell-${index}"]`)
    expect(detail()).toBeNull()
    expect(button(0).attributes('aria-expanded')).toBe('false')

    await button(0).trigger('click')
    await flushPromises()
    expect(detail()).not.toBeNull()
    expect(button(0).attributes('aria-expanded')).toBe('true')
    expect(detail().textContent).toContain('220')
    expect(detail().textContent).toContain('mm')
    expect(detail().textContent).toContain('300')
    expect(detail().textContent).toContain('armor.shell_distance_basis')

    await button(0).trigger('click')
    await flushPromises()
    expect(detail()).toBeNull()
    expect(button(0).attributes('aria-expanded')).toBe('false')

    await button(1).trigger('click')
    await flushPromises()
    expect(wrapper.emitted('shell').at(-1)).toEqual([1])
    expect(detail()).not.toBeNull()
    expect(detail().textContent).toContain('300')
    expect(detail().textContent).toContain('280')
    expect(button(1).attributes('aria-expanded')).toBe('true')
    expect(button(0).attributes('aria-expanded')).toBe('false')
    // 父级把点击结果同步回 shell prop：同一下标不得误收起
    await wrapper.setProps({ shell: 1 })
    await flushPromises()
    expect(detail()).not.toBeNull()

    // 外部改选弹种（如 URL 回退）时收起，避免面板继续展示旧弹种
    await wrapper.setProps({ shell: 0 })
    await flushPromises()
    expect(detail()).toBeNull()
    wrapper.unmount()
  })

  it('切换到无弹表配置时 ready 变 false，交还原生控件', async () => {
    data.fetchTankData.mockResolvedValueOnce({
      tank_id: 1,
      configs: [
        { label: 'Gun A', shells: [{ type: 'ap', damage: 300, penetration: 220 }] },
        { label: 'Empty', shells: [] },
      ],
    })
    const wrapper = mount(ArmorShotHud, { props: { shooterId: 1, scfg: 0 } })
    await flushPromises()
    expect(wrapper.emitted('ready').at(-1)).toEqual([true])
    await wrapper.setProps({ scfg: 1 })
    await flushPromises()
    expect(wrapper.emitted('ready').at(-1)).toEqual([false])
    expect(wrapper.findAll('[data-testid^="hud-shell-"]')).toHaveLength(0)
  })

  it('点击弹种与装备图标发出事件；URL 覆盖优先于回放真值', async () => {
    const wrapper = mount(ArmorShotHud, {
      props: { shooterId: 1, scfg: 1, calibratedDefault: true, enhancedDefault: true, eqcal: '0' },
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="hud-calibrated"]').attributes('aria-pressed')).toBe('false')
    expect(wrapper.get('[data-testid="hud-enhanced"]').attributes('aria-pressed')).toBe('true')
    await wrapper.get('[data-testid="hud-shell-2"]').trigger('click')
    await wrapper.get('[data-testid="hud-calibrated"]').trigger('click')
    await wrapper.get('[data-testid="hud-enhanced"]').trigger('click')
    expect(wrapper.emitted('shell').at(-1)).toEqual([2])
    expect(wrapper.emitted('calibrated').at(-1)).toEqual([true])
    expect(wrapper.emitted('enhanced').at(-1)).toEqual([false])
  })

  it('defaults XI shooter to top and only reloads when an explicit stock is selected', async () => {
    let resolveStock
    data.fetchTankData.mockReturnValueOnce(new Promise(resolve => { resolveStock = resolve }))
    const wrapper = mount(ArmorShotHud, { props: { shooterId: 1 } })
    expect(data.fetchTankData).toHaveBeenLastCalledWith(1, { upgrade: 'top', abilities: null })
    const upgraded = structuredClone(TANK)
    upgraded.configs[1].shells[0].penetration = 330
    data.fetchTankData.mockResolvedValueOnce(upgraded)
    await wrapper.setProps({ upgrade: 'top', abilities: '101,201' })
    await flushPromises()
    expect(data.fetchTankData).toHaveBeenLastCalledWith(1, { upgrade: 'top', abilities: '101,201' })
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toContain('330mm')
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toContain(' · 330mm · ')
    resolveStock(TANK)
    await flushPromises()
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toContain('330mm')
    data.fetchTankData.mockResolvedValueOnce(TANK)
    await wrapper.setProps({ upgrade: 'stock' })
    await flushPromises()
    expect(data.fetchTankData).toHaveBeenLastCalledWith(1, { upgrade: 'stock', abilities: '101,201' })
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toContain('220mm')
    expect(wrapper.get('[data-testid="hud-shell-0"]').attributes('title')).toContain(' · 220mm · ')
  })

  it('custom（部分研发）射手：HUD 与场景同口径，不折叠成 top', async () => {
    const wrapper = mount(ArmorShotHud, { props: { shooterId: 1, upgrade: 'custom', abilities: '1' } })
    await flushPromises()
    expect(data.fetchTankData).toHaveBeenLastCalledWith(1, { upgrade: 'custom', abilities: '1' })
    const partial = structuredClone(TANK)
    partial.configs[0].shells[0].damage = 400
    data.fetchTankData.mockResolvedValueOnce(partial)
    await wrapper.setProps({ upgrade: 'custom', abilities: '1,19,20,21,22' })
    await flushPromises()
    expect(data.fetchTankData).toHaveBeenLastCalledWith(1, { upgrade: 'custom', abilities: '1,19,20,21,22' })
    wrapper.unmount()
  })

  it('卸载后迟到资产不会重新发出ready', async () => {
    let resolve
    data.fetchTankData.mockReturnValueOnce(new Promise(done => { resolve = done }))
    const onReady = vi.fn()
    const wrapper = mount(ArmorShotHud, { props: { shooterId: 1, onReady } })
    expect(onReady).toHaveBeenLastCalledWith(false)
    wrapper.unmount()
    resolve(TANK)
    await flushPromises()
    expect(onReady).toHaveBeenCalledOnce()
  })
})
