// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import ArmorShotHud from './ArmorShotHud.vue'
import ArmorSideConfig from './ArmorSideConfig.vue'
const mocks = vi.hoisted(() => ({
  init: vi.fn(), fetch: vi.fn(), query: vi.fn(), coarse: { value: false },
  tank: vi.fn(), devices: vi.fn(), modules: vi.fn(),
}))
vi.mock('../scene/tankViewer.js', () => ({ initTankViewer: mocks.init }))
vi.mock('../scene/agentData.js', () => ({
  fetchReplayShots: mocks.fetch,
  shotViewerQuery: mocks.query,
  fetchTankData: mocks.tank,
  loadTankIconCrops: async () => null,
  tankImageUrl: id => "/tank_images/" + id + ".webp",
}))
vi.mock('../utils/researchCatalog.js', async (importOriginal) => ({
  ...(await importOriginal()),
  loadDevices: mocks.devices,
  loadTankModules: mocks.modules,
}))
vi.mock('../scene/webglSupport.js', async (original) => ({ ...(await original()), detectWebGL: () => ({ supported: true }) }))
vi.mock('../composables/useBreakpoint.js', () => ({ usePointer: () => ({ coarse: mocks.coarse }) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ locale: { value: 'zh' }, t: (key, args) => args ? `${key} ${args.current}/${args.total}` : key, te: () => false }) }))
import { installHarness } from '../test/AgentArmorViewTestHarness.js'
const { deferred, restoredMedia, scenes, setup, shots } = installHarness(mocks)
describe('Shooter/Target 主炮配置解耦（射击方决定炮弹，受击方决定装甲）', () => {
  async function openTools(wrapper) {
    await wrapper.get('[data-testid="armor-loadout-target"]').trigger('click')
    await flushPromises()
  }

  it('同车型普通检视：缺省 scfg 时射击方 HUD 不跟随受击方 config', async () => {
    const { wrapper } = await setup({ query: { view: 'agent-armor', tank: '1', config: '0' } })
    expect(wrapper.getComponent(ArmorShotHud).props('scfg')).toBeNull()
  })

  it('显式 scfg 时射击方 HUD 使用 scfg，不受受击方 config 影响', async () => {
    const { wrapper } = await setup({ query: { view: 'agent-armor', tank: '1', shooter: '1', config: '0', scfg: '2' } })
    expect(wrapper.getComponent(ArmorShotHud).props('scfg')).toBe('2')
  })

  it('受击方换主炮（换发动机/履带也一样）保留射击方 shell 下标', async () => {
    const { wrapper, router } = await setup({ query: { view: 'agent-armor', tank: '1', shell: '2' } })
    await openTools(wrapper)
    const targetEditor = wrapper.findAllComponents(ArmorSideConfig).at(1)
    targetEditor.vm.$emit('apply', { configChanged: true, config: 1, engine: null, track: null, dev: null })
    await flushPromises()
    expect(router.currentRoute.value.query.config).toBe('1')
    expect(router.currentRoute.value.query.shell).toBe('2')
  })

  it('受击方只换发动机/履带不写 scfg、不清 shell', async () => {
    const { wrapper, router } = await setup({ query: { view: 'agent-armor', tank: '1', shell: '2' } })
    await openTools(wrapper)
    const targetEditor = wrapper.findAllComponents(ArmorSideConfig).at(1)
    targetEditor.vm.$emit('apply', { configChanged: false, engine: 5, track: null, dev: null })
    await flushPromises()
    expect(router.currentRoute.value.query.engine).toBe('5')
    expect(router.currentRoute.value.query.scfg).toBeUndefined()
    expect(router.currentRoute.value.query.shell).toBe('2')
  })

  it('并驾齐驱：独立卡片只在系数可用时显示，切换同步 URL 与 viewer', async () => {
    mocks.init.mockImplementationOnce(options => {
      const scene = {
        destroy: vi.fn(), setDistance: vi.fn(), options, setPitchDeviceBonus: vi.fn(), setPitchDeviceAvailable: vi.fn(),
        setEquipmentOverride: vi.fn(), setEqualizer: vi.fn(), equalizerAvailable: vi.fn(() => true), equalizerHasBonus: vi.fn(() => true),
      }
      scenes.push(scene)
      options.onLoadState({ state: 'ready' })
      return scene
    })
    const { wrapper, router } = await setup({ query: { view: 'agent-armor', tank: '1', equalize: '1' } })
    const card = wrapper.get('[data-testid="armor-equalize"]')
    expect(card.classes()).toContain('is-on')
    expect(card.text()).toContain('Tier Equalizer')
    expect(wrapper.find('#corner-tr [data-testid="armor-equalize"]').exists()).toBe(false)
    await card.get('input').setValue(false)
    await flushPromises()
    expect(router.currentRoute.value.query.equalize).toBe('0')
    expect(scenes.at(-1).setEqualizer).toHaveBeenCalledWith(false)
  })

  it('十级车无系数也参与模式：开关可用并显示无加成', async () => {
    mocks.init.mockImplementationOnce(options => {
      const scene = {
        destroy: vi.fn(), setDistance: vi.fn(), options, setPitchDeviceBonus: vi.fn(), setPitchDeviceAvailable: vi.fn(),
        setEquipmentOverride: vi.fn(), setEqualizer: vi.fn(), equalizerAvailable: vi.fn(() => true), equalizerHasBonus: vi.fn(() => false),
      }
      scenes.push(scene)
      options.onLoadState({ state: 'ready' })
      return scene
    })
    const { wrapper, router } = await setup({ query: { view: 'agent-armor', tank: '1' } })
    const card = wrapper.get('[data-testid="armor-equalize"]')
    expect(card.classes()).not.toContain('is-disabled')
    expect(card.text()).toContain('armor.equalize_no_bonus')
    await card.get('input').setValue(true)
    await flushPromises()
    expect(router.currentRoute.value.query.equalize).toBe('1')
  })

  it('无客户端系数时卡片仍常驻但禁用（fail-closed）', async () => {
    const { wrapper } = await setup({ query: { view: 'agent-armor', tank: '1' } })
    const card = wrapper.get('[data-testid="armor-equalize"]')
    expect(card.classes()).toContain('is-disabled')
    expect(card.get('input').attributes('disabled')).toBeDefined()
    expect(wrapper.find('#corner-tr [data-testid="armor-equalize"]').exists()).toBe(false)
    expect(wrapper.get('.armor-left-stack [data-testid="armor-equalize"]').exists()).toBe(true)
  })

  it('场景内换车立即同步 URL 的 tank/shooter，且不重建场景', async () => {
    const { wrapper, router } = await setup({ query: { view: 'agent-armor', tank: '1' } })
    scenes[0].options.onTankSelection({ target: 15153, shooter: 30497 })
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ tank: '15153', shooter: '30497' })
    expect(scenes).toHaveLength(1)
    expect(wrapper.find('[data-testid="armor-stage"]').exists()).toBe(true)
  })

  it('射击方换主炮写 scfg 并清除旧 shell 下标；换发动机不清 shell', async () => {
    const { wrapper, router } = await setup({ query: { view: 'agent-armor', tank: '1', shell: '2' } })
    await openTools(wrapper)
    const shooterEditor = wrapper.findAllComponents(ArmorSideConfig).at(0)
    shooterEditor.vm.$emit('apply', { configChanged: true, config: 1, engine: null, track: null, dev: null })
    await flushPromises()
    expect(router.currentRoute.value.query.scfg).toBe('1')
    expect(router.currentRoute.value.query.shell).toBeUndefined()
    shooterEditor.vm.$emit('apply', { configChanged: false, engine: 7, track: null, dev: null })
    await flushPromises()
    expect(router.currentRoute.value.query.sengine).toBe('7')
    expect(router.currentRoute.value.query.scfg).toBe('1')
  })
})

describe('XI armor upgrade handoff', () => {
  async function editors(wrapper) {
    await wrapper.get('[data-testid="armor-loadout-target"]').trigger('click')
    await flushPromises()
    return wrapper.findAllComponents(ArmorSideConfig)
  }

  it('shot replay defaults both sides to stock and only explicit what-if upgrades', async () => {
    const { wrapper } = await setup({ query: { view: 'agent-armor', shot: '6', tank: '15153', shooter: '30497' } })
    const [shooter, target] = await editors(wrapper)
    expect(target.props('upgrade')).toBe('stock')
    expect(shooter.props('upgrade')).toBe('stock')
    expect(wrapper.getComponent(ArmorShotHud).props('upgrade')).toBe('stock')
  })

  it.each([
    ['target', { target: 15154, shooter: 30497 }, { tank: '15154', shooter: '30497', config: 'top', upgrade: 'top', scfg: '0', sengine: '2', strack: '3', sdev: '4', supgrade: 'custom', sabilities: '401', shell: '1' }],
    ['shooter', { target: 15153, shooter: 15153 }, { tank: '15153', shooter: '15153', config: '0', engine: '2', track: '3', dev: '4', upgrade: 'stock', scfg: 'top', supgrade: 'top' }],
  ])('switches the %s to top modules while preserving the other side', async (changedSide, ids, expected) => {
    const { wrapper, router } = await setup({ query: {
      view: 'agent-armor', shot: '6', tank: '15153', shooter: '30497',
      config: '0', engine: '2', track: '3', dev: '4', upgrade: 'stock',
      scfg: '0', sengine: '2', strack: '3', sdev: '4', supgrade: 'custom', sabilities: '401', shell: '1',
    } })
    scenes[0].options.onTankSelection({ ...ids, changedSide })
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ view: 'agent-armor', shot: '6', ...expected })
    const [shooter, target] = await editors(wrapper)
    expect(target.props('upgrade')).toBe(expected.upgrade)
    expect(shooter.props('upgrade')).toBe(expected.supgrade)
    expect(scenes).toHaveLength(1)
  })

  it('keeps shooter default independent when only the same target has an explicit upgrade', async () => {
    const { wrapper } = await setup({ query: { view: 'agent-armor', tank: '15153', upgrade: 'top', abilities: '101,201' } })
    const [shooter, target] = await editors(wrapper)
    expect(target.props('upgrade')).toBe('top')
    expect(target.props('abilities')).toBe('101,201')
    expect(shooter.props('upgrade')).toBeNull()
    expect(wrapper.getComponent(ArmorShotHud).props('upgrade')).toBeNull()
  })

  it('rebuilds on target upgrade and keeps shooter ammunition and upgrade independent', async () => {
    const { wrapper, router } = await setup({ query: {
      view: 'agent-armor', tank: '15153', shooter: '30497', shell: '2', supgrade: 'top', sabilities: '401',
    } })
    const [, target] = await editors(wrapper)
    target.vm.$emit('apply', { config: 0, configChanged: false, upgrade: 'top', abilities: [101, 201] })
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ upgrade: 'top', abilities: '101,201', supgrade: 'top', sabilities: '401', shell: '2' })
    expect(scenes).toHaveLength(2)
    expect(scenes[0].destroy).toHaveBeenCalledOnce()
    expect(wrapper.getComponent(ArmorShotHud).props('abilities')).toBe('401')
    expect(wrapper.get('[data-testid="armor-loadout-target"]').attributes('aria-expanded')).toBe('true')
    await router.replace({ query: { view: 'agent-armor', tank: '15153', shooter: '30497' } })
    await flushPromises()
    expect(scenes).toHaveLength(3)
    expect(wrapper.findAllComponents(ArmorSideConfig).at(1).props('upgrade')).toBeNull()
    await router.replace({ query: { view: 'agent-armor', tank: '15153', shooter: '30497', upgrade: 'stock' } })
    await flushPromises()
    expect(scenes).toHaveLength(4)
    expect(wrapper.findAllComponents(ArmorSideConfig).at(1).props('upgrade')).toBe('stock')
    expect(wrapper.findAllComponents(ArmorSideConfig).at(0).props('upgrade')).toBeNull()
  })

  it('pins the currently selected tanks before an upgrade rebuild', async () => {
    const { wrapper, router } = await setup({ query: { view: 'agent-armor', tank: '1', shooter: '2' } })
    scenes[0].options.onTankSelection({ target: 15153, shooter: 30497 })
    const [shooter] = await editors(wrapper)
    shooter.vm.$emit('apply', { configChanged: false, upgrade: 'top', abilities: [401] })
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ tank: '15153', shooter: '30497', supgrade: 'top', sabilities: '401' })
    expect(router.currentRoute.value.query.upgrade).toBeUndefined()
    expect(scenes).toHaveLength(2)
  })

  it('rebuilds for an external ability-only change without sharing the target choices with the shooter', async () => {
    const initial = { view: 'agent-armor', tank: '15153', upgrade: 'top', abilities: '101', supgrade: 'top', sabilities: '401' }
    const { wrapper, router } = await setup({ query: initial })
    await router.replace({ query: { ...initial, abilities: '102' } })
    await flushPromises()
    expect(scenes).toHaveLength(2)
    expect(scenes[0].destroy).toHaveBeenCalledOnce()
    const [shooter, target] = await editors(wrapper)
    expect(target.props('abilities')).toBe('102')
    expect(shooter.props('abilities')).toBe('401')
    expect(wrapper.getComponent(ArmorShotHud).props('abilities')).toBe('401')
  })
})

describe('armor camera actions', () => {
  it('offers front and hull-down in static inspection without changing the URL or recreating the scene', async () => {
    const { wrapper, router } = await setup({ query: { view: 'agent-armor', tank: '15153' } })
    const scene = scenes[0]
    scene.setCameraPreset = vi.fn()
    await wrapper.get('[data-testid="armor-camera-front"]').trigger('click')
    await wrapper.get('[data-testid="armor-camera-hull-down"]').trigger('click')
    expect(scene.setCameraPreset.mock.calls).toEqual([
      ['front', { preserveView: true }],
      ['hull_down', { preserveView: true }],
    ])
    expect(router.currentRoute.value.query).toEqual({ view: 'agent-armor', tank: '15153' })
    expect(scenes).toHaveLength(1)
    scene.options.onLoadState({ state: 'loading' })
    await flushPromises()
    expect(wrapper.get('[data-testid="armor-camera-front"]').attributes('disabled')).toBeDefined()
  })

  it('does not offer static camera actions over recorded shots', async () => {
    const { wrapper } = await setup()
    expect(wrapper.find('[data-testid="armor-camera-front"]').exists()).toBe(false)
  })
})
