// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick, ref } from 'vue'

const i18n = vi.hoisted(() => ({ t: vi.fn((key) => key) }))
const connectivityState = vi.hoisted(() => ({ state: null }))
vi.mock('../composables/useConnectivity.js', async () => {
  const { ref } = await import('vue')
  connectivityState.state = ref('online')
  connectivityState.settled = ref(true)
  return { useConnectivity: () => ({ connectivity: connectivityState.state, settled: connectivityState.settled, isSettled: () => connectivityState.settled.value, whenSettled: () => Promise.resolve() }) }
})

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: i18n.t }) }))

const parseAgentShotsFromBytes = vi.hoisted(() => vi.fn())
const parseAgentPlaybackFromBytes = vi.hoisted(() => vi.fn())
vi.mock('../api/agent-replay-facets.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    parseAgentShotsFromBytes,
    parseAgentPlaybackFromBytes,
  }
})

vi.mock('../scene/assetProvider.js', () => ({
  assetProvider: {
    configured: () => false,
    json: vi.fn(async () => { throw new Error('asset source unconfigured') }),
    bytes: async () => { throw new Error('asset source unconfigured') },
  },
}))

vi.mock('../scene/agentData.js', () => ({
  tankImageUrl: (id) => `img:${id}`,
  storeShotsForViewer: vi.fn(),
  shotViewerQuery: vi.fn(),
  fetchTankData: vi.fn(async () => ({ configs: [] })),
  fetchShotTankData: vi.fn(async () => ({ configs: [] })),
}))

const observers = []
class ResizeObserverStub {
  constructor(cb) { this.cb = cb; observers.push(this) }
  observe() {}
  disconnect() {}
  emit(width) { this.cb([{ contentRect: { width } }]) }
}
globalThis.ResizeObserver = ResizeObserverStub

vi.mock('../platform/screenForm.js', () => ({ forcedLandscapeDevice: async () => 'android-phone-app', isIosDevice: () => false }))

import { ONBOARDING_KEY } from '../shared/onboarding.js'
import { DIALOG_INLINE_KEY } from '../shared/dialog.js'
import ReplayShotsPane from './ReplayShotsPane.vue'
import { assetProvider } from '../scene/assetProvider.js'
import { fetchShotTankData, fetchTankData, storeShotsForViewer, shotViewerQuery } from '../scene/agentData.js'

function mkFile(name = 'cn.wotbreplay') {
  return new File([new Uint8Array([1, 2, 3, 4])], name)
}

const baseOthers = { total_launches: 0, skipped_no_endpoint: 0, skipped_no_target_state: 0, muzzle_fallback: 0 }

const guideSurfaces = {}
const guideActive = ref(false)
const guideHost = { guideActive, registerSurface: (id, surface) => { guideSurfaces[id] = surface } }
afterEach(() => {
  guideActive.value = false
  fetchShotTankData.mockReset()
  fetchShotTankData.mockImplementation(async () => ({ configs: [] }))
  assetProvider.json.mockReset()
  assetProvider.json.mockImplementation(async () => { throw new Error('asset source unconfigured') })
  document.body.innerHTML = ''
})

async function mountPane(props = {}) {
  const wrapper = mount(ReplayShotsPane, {
    props: { file: mkFile(), active: true, ...props },
    global: { mocks: { $t: i18n.t }, provide: { [ONBOARDING_KEY]: guideHost, [DIALOG_INLINE_KEY]: true } },
    attachTo: document.body,
  })
  const shouldDecode = props.active !== false && !props.blockedReason && props.file !== null
  if (shouldDecode) {
    await vi.waitFor(() => {
      if (!wrapper.text().includes('agentShots.no_shots') && wrapper.findAll('.shot-row').length === 0) {
        throw new Error('still parsing')
      }
    }, { timeout: 3000 })
  }
  await flushPromises()
  return wrapper
}

beforeEach(() => {
    connectivityState.state.value = 'online'
  observers.length = 0
  parseAgentShotsFromBytes.mockReset()
  parseAgentPlaybackFromBytes.mockReset()
  parseAgentPlaybackFromBytes.mockResolvedValue({ vehicles: [] })
  storeShotsForViewer.mockClear()
  shotViewerQuery.mockReset()
  shotViewerQuery.mockImplementation(async (shot) => ({
    view: 'agent-armor', tank: String(shot.target_tank_id || shot.shooter_tank_id),
    ...(shot.shooter_tank_id ? { shooter: String(shot.shooter_tank_id) } : {}),
    shot: String(shot.index),
    ...(shot.is_author && shot.shell_slot != null ? { shell: String(shot.shell_slot) } : {}),
    ...(shot.target_config_idx != null ? { config: String(shot.target_config_idx) } : {}),
    world: '1', heatmap: '1',
  }))
  fetchTankData.mockClear()
})

describe('ReplayShotsPane 文件与激活契约', () => {
  it('没有文件 → 提示先选回放，不解码', async () => {
    const wrapper = await mountPane({ file: null })
    expect(wrapper.get('[data-testid="shots-empty"]').text()).toBe('workspace.capability_upload_hint')
    expect(parseAgentShotsFromBytes).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('多文件未选场次 → 显示工作台给的阻断原因，不解码', async () => {
    const wrapper = await mountPane({ blockedReason: 'workspace.single_replay_required' })
    expect(wrapper.get('[data-testid="shots-blocked"]').text()).toBe('workspace.single_replay_required')
    expect(parseAgentShotsFromBytes).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('未激活时不解码；首次激活才解码一次（切走再切回不重新解码）', async () => {
    parseAgentShotsFromBytes.mockResolvedValue({ shots: [], author_path: 'ok', author_eid: 1, others: baseOthers })
    const wrapper = await mountPane({ active: false })
    await flushPromises()
    expect(parseAgentShotsFromBytes).not.toHaveBeenCalled()
    await wrapper.setProps({ active: true })
    await flushPromises()
    expect(parseAgentShotsFromBytes).toHaveBeenCalledTimes(1)
    await wrapper.setProps({ active: false })
    await wrapper.setProps({ active: true })
    await flushPromises()
    expect(parseAgentShotsFromBytes).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})


describe('ReplayShotsPane → 装甲查看器交接', () => {
  const hitShot = {
    shots: [{
      index: 2, time_s: 41.2, damage: 0, is_kill: false,
      shooter_eid: 100, shooter_name: 'A158', shooter_tank_id: 19969, is_author: true, shell_slot: 3,
      target_name: 'Maus', target_eid: 200, target_tank_id: 13825, target_config_idx: 1,
      hit_flags: 0x28, game_hit_result: 0, shell_id: 79242,
    }],
    author_path: 'ok', author_eid: 100, others: baseOthers,
  }

  it('compact（手机）：点行主体统一打开全屏检视面板，不再直跳 3D；点详情按钮或行尾 3D 按钮才进入装甲查看器', async () => {
    parseAgentShotsFromBytes.mockResolvedValue(hitShot)
    const navigate = vi.fn()
    const wrapper = await mountPane({ navigate })
    observers.at(-1).emit(420)
    await nextTick()
    expect(wrapper.get('[data-testid="replay-shots-pane"]').classes()).toContain('is-compact')
    expect(wrapper.find('.shots-scope-switch').exists()).toBe(false)
    await wrapper.get('[data-testid="shot-row-2"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="shot-inspector"]').exists()).toBe(true)
    expect(navigate).not.toHaveBeenCalled()
    await wrapper.get('[data-testid="shot-open-viewer"]').trigger('click')
    await flushPromises()
    expect(navigate).toHaveBeenCalledWith({ query: expect.objectContaining({ view: 'agent-armor', shot: '2' }) })
    wrapper.unmount()
  })

it('行尾 3D 按钮无需先点行选中即可直达装甲查看器；连续点击不同发仅保留最新请求（viewerRequestSeq）', async () => {
    const twoShots = {
      shots: [
        hitShot.shots[0],
        { ...hitShot.shots[0], index: 5, time_s: 52.0, target_tank_id: 24577 },
      ],
      author_path: 'ok', author_eid: 100, others: baseOthers,
    }
    parseAgentShotsFromBytes.mockResolvedValue(twoShots)
    const resolvers = []
    shotViewerQuery.mockImplementation((shot) => new Promise((resolve) => {
      resolvers.push({ shot, resolve })
    }))
    const navigate = vi.fn()
    const wrapper = await mountPane({ navigate })
    observers.at(-1).emit(420)
    await nextTick()
    // 未先点行选中（selectedIndex=null），直接点行尾 3D 按钮
    await wrapper.get('[data-testid="shot-row-viewer-2"]').trigger('click')
    await wrapper.get('[data-testid="shot-row-viewer-5"]').trigger('click')
    expect(resolvers).toHaveLength(2)
    // 后发先到、先发迟到，旧请求不得覆盖新导航
    resolvers[1].resolve({ view: 'agent-armor', shot: '5' })
    await flushPromises()
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenLastCalledWith({ query: { view: 'agent-armor', shot: '5' } })
    resolvers[0].resolve({ view: 'agent-armor', shot: '2' })
    await flushPromises()
    expect(navigate).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('并驾齐驱回放：射击快照交接携带 game_mode，供查看器自动开启 equalize', async () => {
    parseAgentPlaybackFromBytes.mockResolvedValue({ vehicles: [], game_mode: 'pure_equalizer' })
    parseAgentShotsFromBytes.mockResolvedValue(hitShot)
    const navigate = vi.fn()
    const wrapper = await mountPane({ navigate })
    observers.at(-1).emit(420)
    await nextTick()
    await wrapper.get('[data-testid="shot-row-2"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="shot-open-viewer"]').trigger('click')
    await flushPromises()
    expect(storeShotsForViewer).toHaveBeenCalledWith(
      expect.any(Array), expect.objectContaining({ gameMode: 'pure_equalizer' }),
    )
    wrapper.unmount()
  })

  it('离线：行主体仍打开本地详情；行尾或详情 3D 入口在能力检查处拒绝导航', async () => {
    parseAgentShotsFromBytes.mockResolvedValue(hitShot)
    const navigate = vi.fn()
    const wrapper = await mountPane({ navigate })
    connectivityState.state.value = 'offline'
    observers.at(-1).emit(420)
    await nextTick()
    await wrapper.get('[data-testid="shot-row-viewer-2"]').trigger('click')
    await flushPromises()
    expect(navigate).not.toHaveBeenCalled()
    await wrapper.get('[data-testid="shot-row-2"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="shot-inspector"]').exists()).toBe(true)
    connectivityState.state.value = 'online'
    wrapper.unmount()
  })

  it('行尾 3D 点击后、导航前断网：第二次能力检查拒绝导航', async () => {
    parseAgentShotsFromBytes.mockResolvedValue(hitShot)
    let finishQuery
    shotViewerQuery.mockImplementationOnce(() => new Promise((resolve) => { finishQuery = resolve }))
    const navigate = vi.fn()
    const wrapper = await mountPane({ navigate })
    observers.at(-1).emit(420)
    await nextTick()
    await wrapper.get('[data-testid="shot-row-viewer-2"]').trigger('click')
    await flushPromises()
    connectivityState.state.value = 'offline'
    finishQuery({ view: 'agent-armor', shot: '2' })
    await flushPromises()
    expect(navigate).not.toHaveBeenCalled()
    connectivityState.state.value = 'online'
    wrapper.unmount()
  })

  it('命中弹：先交出射击数据，再把场景参数整个交给 router', async () => {
    parseAgentShotsFromBytes.mockResolvedValue(hitShot)
    const navigate = vi.fn()
    const wrapper = await mountPane({ navigate })
    await wrapper.get('[data-testid="shot-row-2"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="shot-open-viewer"]').trigger('click')
    await flushPromises()

    expect(storeShotsForViewer).toHaveBeenCalledTimes(1)
    expect(storeShotsForViewer.mock.calls[0][0]).toHaveLength(1)
    expect(navigate).toHaveBeenCalledWith({
      query: {
        view: 'agent-armor', tank: '13825', shooter: '19969', shot: '2',
        shell: '3', config: '1', world: '1', heatmap: '1',
      },
    })
    wrapper.unmount()
  })

  it('未命中弹（无目标实体）不给入口，也不交接数据', async () => {
    parseAgentShotsFromBytes.mockResolvedValue({
      shots: [{ ...hitShot.shots[0], index: 3, target_eid: null, target_name: '', target_tank_id: 0 }],
      author_path: 'ok', author_eid: 100, others: baseOthers,
    })
    const navigate = vi.fn()
    const wrapper = await mountPane({ navigate })
    await wrapper.get('[data-testid="shot-row-3"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="shot-inspector"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="shot-row-viewer-3"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="shot-open-viewer"]').exists()).toBe(false)
    expect(storeShotsForViewer).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

it('shooting inputs come from the asset pack: compact projection over tank/{id}.json + shell table fetch', async () => {
  const { fetchShotTankData: realFetchShotTankData } = await vi.importActual('../scene/agentData.js')
  const packTank = {
    name: 'T-34', nation: 'ussr', is_premium: false,
    configs: [
      { pitch_limits: { max: 15, min: -7 }, shell_global_ids: [13, 42], armor: { hull_front: 50 } },
      { shell_global_ids: [42, 91] },
    ],
  }
  const requested = []
  assetProvider.json.mockImplementation(async (path) => {
    requested.push(path)
    if (path === '/tank/101.json') return packTank
    throw new Error(`asset ${path}: HTTP 404`)
  })
  expect(await realFetchShotTankData(101)).toEqual({
    configs: [
      { pitch_limits: { max: 15, min: -7 }, shell_global_ids: [13, 42] },
      { shell_global_ids: [42, 91] },
    ],
  })
  expect(requested).toEqual(['/tank/101.json'])
  await expect(realFetchShotTankData('not-a-tank')).rejects.toThrow('HTTP 404')
})


describe('ReplayShotsPane viewer snapshot lifecycle', () => {
  it('click captures one immutable version for handoff and async query resolution', async () => {
    const live = { index: 1, time_s: 5, shooter_eid: 7, shooter_tank_id: 3649, target_eid: 101, target_tank_id: 1, shell_id: 5914 }
    parseAgentShotsFromBytes.mockResolvedValue({ shots: [live], author_eid: 7, author_path: 'ok' })
    let finishQuery
    shotViewerQuery.mockImplementationOnce(() => new Promise((resolve) => { finishQuery = resolve }))
    const navigate = vi.fn()
    const wrapper = await mountPane({ navigate })
    await wrapper.get('[data-testid="shot-row-1"]').trigger('click')
    await wrapper.get('[data-testid="shot-open-viewer"]').trigger('click')
    await flushPromises()
    live.shooter_config_idx = 0
    expect(shotViewerQuery.mock.calls[0][0].shooter_config_idx).toBeUndefined()
    expect(storeShotsForViewer).not.toHaveBeenCalled()
    finishQuery({ view: 'agent-armor', scfg: '2' })
    await flushPromises()
    expect(storeShotsForViewer.mock.calls[0][0][0].shooter_config_idx).toBeUndefined()
    expect(navigate).toHaveBeenCalledWith({ query: { view: 'agent-armor', scfg: '2' } })
    wrapper.unmount()
  })

  it('changing battle during query resolution cancels stale navigation', async () => {
    parseAgentShotsFromBytes.mockResolvedValue({ shots: [{ index: 1, shooter_eid: 7, shooter_tank_id: 1, target_eid: 9, target_tank_id: 2 }], author_eid: 7 })
    let finishQuery
    shotViewerQuery.mockImplementationOnce(() => new Promise((resolve) => { finishQuery = resolve }))
    const navigate = vi.fn()
    const wrapper = await mountPane({ navigate })
    await wrapper.get('[data-testid="shot-row-1"]').trigger('click')
    await wrapper.get('[data-testid="shot-open-viewer"]').trigger('click')
    await flushPromises()
    await wrapper.setProps({ file: null })
    finishQuery({ view: 'agent-armor' })
    await flushPromises()
    expect(storeShotsForViewer).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})


describe('ReplayShotsPane 搭载配置注解', () => {
  function arrangeMountedLoadouts() {
    const shooter = Promise.withResolvers()
    const target = Promise.withResolvers()
    assetProvider.json.mockImplementation(async (path) => {
      if (path === '/tank/3649.json') return shooter.promise
      if (path === '/tank/1.json') return target.promise
      throw new Error('unexpected asset ' + path)
    })
    parseAgentPlaybackFromBytes.mockResolvedValue({
      vehicles: [
        { eid: 7, tank_id: 3649, turret_local: 12, gun_local: 14, is_author: true },
        { eid: 101, tank_id: 1, turret_local: 18, gun_local: 21 },
      ],
    })
    const shot = { shooter_eid: 7, shooter_tank_id: 3649, target_eid: 101, target_tank_id: 1 }
    parseAgentShotsFromBytes.mockResolvedValue({
      shots: [{ ...shot, index: 1, time_s: 5 }, { ...shot, index: 2, time_s: 10 }],
      author_eid: 7, author_path: 'ok',
    })
    return {
      resolveShooter: () => shooter.resolve({
        configs: [{ turret_local: 12, gun_local: 14 }, { turret_local: 12, gun_local: 15 }],
      }),
      resolveTarget: () => target.resolve({
        configs: [{ turret_local: 18, gun_local: 20 }, { turret_local: 18, gun_local: 21 }],
      }),
    }
  }

  it('shows the local list immediately and waits for both loadouts before storing and opening 3D', async () => {
    const { shotViewerQuery: buildQuery } = await vi.importActual('../scene/agentData.js')
    shotViewerQuery.mockImplementation(buildQuery)
    const loadouts = arrangeMountedLoadouts()
    const navigate = vi.fn()
    const wrapper = await mountPane({ navigate })
    expect(wrapper.findAll('.shot-row')).toHaveLength(2)
    await wrapper.get('[data-testid="shot-row-1"]').trigger('click')
    const open = wrapper.get('[data-testid="shot-open-viewer"]')
    await open.trigger('click')
    expect(open.attributes('aria-busy')).toBe('true')

    loadouts.resolveShooter()
    await flushPromises()
    expect(shotViewerQuery).not.toHaveBeenCalled()
    expect(storeShotsForViewer).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()

    loadouts.resolveTarget()
    await flushPromises()
    expect(navigate).toHaveBeenCalledWith({ query: expect.objectContaining({ shot: '1', config: '1', scfg: '0' }) })
    expect(storeShotsForViewer.mock.calls[0][0]).toEqual([
      expect.objectContaining({ index: 1, shooter_config_idx: 0, target_config_idx: 1 }),
      expect.objectContaining({ index: 2, shooter_config_idx: 0, target_config_idx: 1 }),
    ])
    expect(open.attributes('aria-busy')).toBeUndefined()
    wrapper.unmount()
  })

  it('does not publish or open a snapshot when the replay changes during loadout lookup', async () => {
    const loadouts = arrangeMountedLoadouts()
    const navigate = vi.fn()
    const wrapper = await mountPane({ navigate })
    await wrapper.get('[data-testid="shot-row-1"]').trigger('click')
    await wrapper.get('[data-testid="shot-open-viewer"]').trigger('click')
    await wrapper.setProps({ file: null })
    loadouts.resolveShooter()
    loadouts.resolveTarget()
    await flushPromises()
    expect(shotViewerQuery).not.toHaveBeenCalled()
    expect(storeShotsForViewer).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('远端资产请求挂起不得阻塞本地列表发布（WASM 解析完成即出结果）', async () => {
    assetProvider.json.mockImplementationOnce(() => new Promise(() => {}))
    parseAgentPlaybackFromBytes.mockResolvedValue({
      vehicles: [{ eid: 7, nickname: 'A', team: 1, tank_id: 3649, is_author: true, shell_ids: [5914], max_hp: 100 }],
    })
    parseAgentShotsFromBytes.mockResolvedValue({
      shots: [{
        index: 1, time_s: 5, damage: 100, target_name: '林肝美', is_kill: false,
        shooter_eid: 7, target_eid: 101, hit_flags: 0, game_hit_result: 255, shell_id: 5914,
      }],
      author_path: 'ok',
      author_eid: 7,
      others: { ...baseOthers, total_launches: 1 },
    })
    const wrapper = await mountPane()
    expect(wrapper.find('[data-testid="shots-no-shots"]').exists()).toBe(false)
    expect(wrapper.findAll('.shot-row')).toHaveLength(1)
    wrapper.unmount()
  })

  it('俯仰锚定资产挂起：有界等待后降级发布，不被单个请求拖死（评审 P1：真实挂起路径）', async () => {
    vi.useFakeTimers()
    fetchShotTankData.mockImplementation(() => new Promise(() => {}))
    parseAgentPlaybackFromBytes.mockResolvedValue({
      vehicles: [{ eid: 7, nickname: 'A', team: 1, tank_id: 3649, is_author: true }],
    })
    parseAgentShotsFromBytes.mockResolvedValue({
      shots: [{
        index: 1, time_s: 5, damage: 100, target_name: 'B', is_kill: false,
        shooter_eid: 7, shooter_tank_id: 3649, target_eid: 101, hit_flags: 0, game_hit_result: 255, shell_id: 5914,
      }],
      author_path: 'ok',
      author_eid: 7,
      others: baseOthers,
    })
    const wrapper = mount(ReplayShotsPane, {
      props: { file: mkFile(), active: true },
      global: { mocks: { $t: i18n.t } },
      attachTo: document.body,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(parseAgentShotsFromBytes).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1501)
    expect(parseAgentShotsFromBytes).toHaveBeenCalledTimes(1)
    const limits = parseAgentShotsFromBytes.mock.calls.at(-1)[1]
    expect(!limits || Object.keys(limits).length === 0).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    await nextTick()
    expect(wrapper.findAll('.shot-row')).toHaveLength(1)
    wrapper.unmount()
  })
})


describe('ReplayShotsPane 弹表迟到补齐（评审 P2 回归）', () => {
  it('迟到的弹表经响应式视图写入并触发重绘（修复前：原始数组写入不重绘）', async () => {
    let resolveTable
    assetProvider.json.mockImplementation((path) => (
      path === '/data/shellKinds.json'
        ? new Promise((resolve) => { resolveTable = resolve })
        : Promise.reject(new Error('asset source unconfigured'))
    ))
    parseAgentShotsFromBytes.mockResolvedValue({
      shots: [{
        index: 1, time_s: 5, damage: 100, is_kill: false,
        shooter_eid: 100, shooter_name: 'A', target_eid: 200, target_name: 'B',
        hit_flags: 16, game_hit_result: 3, shell_id: 5914,
      }],
      author_path: 'ok', author_eid: 100, others: baseOthers,
    })
    const wrapper = await mountPane()
    await wrapper.get('[data-testid="shot-row-1"]').trigger('click')
    await flushPromises()
    const inspector = () => wrapper.get('[data-testid="shot-inspector"]')
    expect(inspector().text()).not.toContain('APCR')
    resolveTable({ '5914': { type: 'apcr', penetration: 245, damage: 100 } })
    await flushPromises()
    await nextTick()
    expect(inspector().text()).toContain('APCR')
    expect(inspector().text()).toContain('245 mm')
    wrapper.unmount()
  })
})
