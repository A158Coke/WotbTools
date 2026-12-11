// @vitest-environment happy-dom
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const { storeShotsForViewer, shotViewerQuery } = vi.hoisted(() => ({
  storeShotsForViewer: vi.fn(),
  shotViewerQuery: vi.fn(),
}))
vi.mock('../scene/agentData.js', () => ({
  storeShotsForViewer,
  shotViewerQuery,
  fetchTankEncyclopedia: vi.fn(async () => ({})),
  fetchShotTankData: vi.fn(),
}))
vi.mock('../scene/assetProvider.js', () => ({ assetProvider: { json: vi.fn() } }))
vi.mock('../composables/useConnectivity.js', async () => {
  const { ref } = await import('vue')
  const state = ref('online')
  const settled = ref(true)
  return { useConnectivity: () => ({ connectivity: state, settled, isSettled: () => settled.value, whenSettled: () => Promise.resolve() }) }
})
vi.mock('../api/agent-replay-facets.js', () => ({
  parseAgentShotsFromBytes: vi.fn(),
  enrichShotsFromRoster: vi.fn(),
}))
vi.mock('../replay-local/canonical/facts', () => ({
  resolveReplayClock: vi.fn(() => ({ startRaw: 14 })),
}))
const handoff = vi.hoisted(() => ({
  buildPitchLimits: vi.fn(async () => ({ Alpha: { dep: 15, ele: 7 } })),
  annotateMountedConfigs: vi.fn(),
}))
vi.mock('../scene/shotHandoff.ts', async (importOriginal) => {
  const actual = await importOriginal()
  handoff.annotateMountedConfigs.mockImplementation(actual.annotateMountedConfigs)
  return {
    ...actual,
    buildPitchLimits: handoff.buildPitchLimits,
    annotateMountedConfigs: handoff.annotateMountedConfigs,
  }
})

const i18n = vi.hoisted(() => ({ t: vi.fn((key, params) => {
  if (!params || typeof params !== 'object') return key
  return `${key}(${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(',')})`
}) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: i18n.t }) }))

import ReplayEventStreamPane from './ReplayEventStreamPane.vue'
import { parseAgentShotsFromBytes, enrichShotsFromRoster } from '../api/agent-replay-facets.js'
import { fetchTankEncyclopedia } from '../scene/agentData.js'
import { assetProvider } from '../scene/assetProvider.js'

const FACET = {
  shots: [
    { t_fire: 30, shooter_eid: 1, target_eid: 2, flight_secs: 0, hit: true, ricochet: false, is_kill: false, game_hit_result: 3, is_author: true },
  ],
  damage_events: [{ t: 30.2, victim_eid: 2, damage: 250, hp: 430, source_eid: 1, cause: 0 }],
  chat_channels: [{ id: 1549648, channel_name: '#chat:channels/battle/team' }],
  kills: [{ t: 32, killer_eid: 1, victim_eid: 2, cause: 0 }],
  chat_events: [{ t: 22, kind: 'message', raw_type: 1, channel: 1549648, sender: 'Alpha', text: 'gg' }],
  notifications: [{ t: 21, subject: 9, code: 11515 }],
  vehicles: [
    { eid: 1, nickname: 'Alpha', tank_name: 'T-62A', team: 1 },
    { eid: 2, nickname: 'Bravo', tank_name: 'E 100', team: 2 },
  ],
}

function makeSession(facet = FACET) {
  return { loadScene: vi.fn().mockResolvedValue(facet) }
}

function mountPane({ session = makeSession(), navigate = vi.fn(), active = true } = {}) {
  return mount(ReplayEventStreamPane, {
    props: { file: new File(['x'], 'a.wotbreplay'), active, playbackSession: session, navigate },
    global: { mocks: { $t: i18n.t } },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  assetProvider.json.mockReset()
  fetchTankEncyclopedia.mockReset()
  fetchTankEncyclopedia.mockResolvedValue({})
})

afterEach(() => { vi.useRealTimers() })

describe('ReplayEventStreamPane', () => {
  it('loads facet via playbackSession cache channel and renders merged stream', async () => {
    const session = makeSession()
    const w = mountPane({ session })
    await flushPromises()
    expect(session.loadScene).toHaveBeenCalledTimes(1)
    const rows = w.findAll('.es-row')
    expect(rows.length).toBe(3)
    expect(w.find('[data-testid="event-list"]').exists()).toBe(true)
  })

  it('renders merged shot row with both identities and damage', async () => {
    const w = mountPane()
    await flushPromises()
    const body = w.find('[data-kind="shot"]')
    const text = body.text()
    expect(text).toContain('Alpha')
    expect(text).toContain('T-62A')
    expect(text).toContain('Bravo')
    expect(text).toContain('E 100')
    expect(text).toContain('250')
  })

  it('filters via chips without re-parsing', async () => {
    const session = makeSession()
    const w = mountPane({ session })
    await flushPromises()
    await w.find('[data-filter="chat"]').trigger('click')
    expect(w.findAll('.es-row')).toHaveLength(1)
    expect(w.find('[data-kind="chat"]').exists()).toBe(true)
    expect(w.find('[data-kind="chat"]').text()).toContain('[team]')
    expect(session.loadScene).toHaveBeenCalledTimes(1)
  })

  it('emits seek with event time on click（由统一回放面板转交给当前 2D/3D 视图）', async () => {
    const w = mountPane()
    await flushPromises()
    await w.find('[data-kind="chat"]').trigger('click')
    expect(w.emitted('seek')).toEqual([[22]])
  })

  it('armor button hands off through the existing shot-replay entry', async () => {
    const navigate = vi.fn()
    parseAgentShotsFromBytes.mockResolvedValue({
      shots: [{ time_s: 30, shooter_eid: 1, target_eid: 2, ball_a: [0, 0, 0] }],
    })
    shotViewerQuery.mockResolvedValue({ shooter: '10005', shot: '0' })
    const w = mountPane({ navigate })
    await flushPromises()
    await w.find('[data-kind="shot"]').trigger('click')
    await flushPromises()
    expect(storeShotsForViewer).toHaveBeenCalledTimes(1)
    expect(shotViewerQuery).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith({ query: { shooter: '10005', shot: '0' } })
  })

  it('armor hand-off skips when no matching shots-facet row (identity miss)', async () => {
    const navigate = vi.fn()
    parseAgentShotsFromBytes.mockResolvedValue({ shots: [] })
    shotViewerQuery.mockResolvedValue(null)
    const w = mountPane({ navigate })
    await flushPromises()
    await w.find('[data-kind="shot"]').trigger('click')
    await flushPromises()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('does not parse while inactive', async () => {
    const session = makeSession()
    mountPane({ session, active: false })
    await flushPromises()
    expect(session.loadScene).not.toHaveBeenCalled()
  })

  it('逐模块损伤行带受损组件名（不同组件不混淆）', async () => {
    const facet = {
      ...FACET,
      module_damage_events: [
        { clock: 33, victim_eid: 2, component_code: 31, component: 'engine', state_code: 1, state: 'damaged' },
        { clock: 34, victim_eid: 2, component_code: 35, component: 'left_track', state_code: 1, state: 'damaged' },
      ],
    }
    const w = mountPane({ session: makeSession(facet) })
    await flushPromises()
    const texts = w.findAll('[data-kind="moduleDamage"]').map((n) => n.text())
    expect(texts.some((x) => x.includes('engine'))).toBe(true)
    expect(texts.some((x) => x.includes('left_track'))).toBe(true)
  })

  it('超过单次渲染上限可「显示更多」继续到达（评审 4595548573）', async () => {
    const facet = { ...FACET, notifications: Array.from({ length: 810 }, (_, i) => ({ t: 1 + i * 0.01, subject: 1, code: 11515 })) }
    const w = mountPane({ session: makeSession(facet) })
    await flushPromises()
    await w.find('[data-filter="all"]').trigger('click')
    expect(w.findAll('.es-row').length).toBe(800)
    await w.find('[data-testid="es-more"]').trigger('click')
    expect(w.findAll('.es-row').length).toBeGreaterThan(800)
  })

  it('死亡/复活行带车辆身份（评审 4595548578）', async () => {
    const facet = {
      ...FACET,
      vehicles: [
        { eid: 1, nickname: 'Alpha', tank_name: 'T-62A', team: 1 },
        { eid: 2, nickname: 'Bravo', tank_name: 'E 100', team: 2, death_times: [32, 60], resurrection_times: [45] },
      ],
    }
    const w = mountPane({ session: makeSession(facet) })
    await flushPromises()
    const death = w.find('[data-kind="death"]')
    expect(death.text()).toContain('Bravo')
    expect(death.text()).toContain('E 100')
    const revive = w.find('[data-kind="revive"]')
    expect(revive.text()).toContain('Bravo')
  })

  it('离页（pageActive=false）后迟到 query 不导航（评审 4595575111）', async () => {
    const navigate = vi.fn()
    let resolveQuery
    parseAgentShotsFromBytes.mockResolvedValue({ shots: [{ time_s: 30, shooter_eid: 1, target_eid: 2, ball_a: [0, 0, 0] }] })
    shotViewerQuery.mockImplementation(() => new Promise((res) => { resolveQuery = res }))
    const w = mountPane({ navigate })
    await flushPromises()
    await w.find('[data-kind="shot"]').trigger('click')
    await flushPromises()
    await w.setProps({ pageActive: false })
    resolveQuery({ shooter: '10005', shot: '0' })
    await flushPromises()
    expect(storeShotsForViewer).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('卸载后迟到 query 不导航（评审 4595575111）', async () => {
    const navigate = vi.fn()
    let resolveQuery
    parseAgentShotsFromBytes.mockResolvedValue({ shots: [{ time_s: 30, shooter_eid: 1, target_eid: 2, ball_a: [0, 0, 0] }] })
    shotViewerQuery.mockImplementation(() => new Promise((res) => { resolveQuery = res }))
    const w = mountPane({ navigate })
    await flushPromises()
    await w.find('[data-kind="shot"]').trigger('click')
    await flushPromises()
    w.unmount()
    resolveQuery({ shooter: '10005', shot: '0' })
    await flushPromises()
    expect(storeShotsForViewer).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('catch/defend 主文本显示原始目标，不猜据点编号；tooltip 保留', async () => {
    const facet = {
      ...FACET,
      chat_events: [
        { t: 15, kind: 'command', raw_type: 20, channel: 1549648, sender: 'A', command: 57, command_name: 'catch_point', target: 2 },
        { t: 16, kind: 'command', raw_type: 20, channel: 1549648, sender: 'A', command: 58, command_name: 'defend_point', target: 3 },
      ],
    }
    const w = mountPane({ session: makeSession(facet) })
    await flushPromises()
    const rows = w.findAll('[data-kind="marker"]')
    expect(rows).toHaveLength(2)
    const titles = rows.map((n) => n.text())
    expect(titles.some((x) => x.includes('cmd_catch_point_raw') && x.includes('who=A') && x.includes('target=2'))).toBe(true)
    expect(titles.some((x) => x.includes('cmd_defend_point_raw') && x.includes('who=A') && x.includes('target=3'))).toBe(true)
    expect(titles.some((x) => x.includes('cell='))).toBe(false)
    expect(rows[0].attributes('title')).toContain('marker_raw_target')
    expect(rows[0].attributes('title')).toContain('target=2')
    expect(rows[1].attributes('title')).toContain('target=3')
    expect(w.find('[data-filter="marker"]').exists()).toBe(true)
  })

  it('attention_to_cell 显示地图格 B3；0x2e 标记带玩家/坦克身份', async () => {
    const facet = {
      ...FACET,
      chat_events: [{
        t: 24, kind: 'command', raw_type: 20, channel: 1549648, sender: 'Alpha',
        command: 28, command_name: 'attention_to_cell', target: 6,
      }],
      markers: [
        { t: 26, entity_id: 1, account_id: 1001, marker_type: 1, at: [1, 2, 3] },
        { t: 27, entity_id: 1, account_id: 1001, marker_type: 5, target_eid: 2 },
        { t: 28, entity_id: 1, account_id: 1001, marker_type: 4, target_eid: 2 },
      ],
    }
    const w = mountPane({ session: makeSession(facet) })
    await flushPromises()
    const rows = w.findAll('[data-kind="marker"]')
    expect(rows).toHaveLength(4)
    const titles = rows.map((n) => n.text())
    expect(titles.some((x) => x.includes('marker_cell') && x.includes('cell=B3'))).toBe(true)
    expect(titles.some((x) => x.includes('marker_moving') && x.includes('who=Alpha · T-62A'))).toBe(true)
    expect(titles.some((x) => x.includes('marker_retreat') && x.includes('who=Alpha · T-62A') && x.includes('target=Bravo · E 100'))).toBe(true)
    expect(titles.some((x) => x.includes('marker_attack') && x.includes('target=Bravo · E 100'))).toBe(true)
    const facetUnknown = {
      ...FACET,
      markers: [{ t: 29, entity_id: 1, account_id: 1001, marker_type: 6 }],
    }
    const w2 = mountPane({ session: makeSession(facetUnknown) })
    await flushPromises()
    expect(w2.find('[data-kind="marker"]').text()).toContain('marker_unknown')
    expect(w2.find('[data-kind="marker"]').text()).toContain('type=6')
  })

  it('指令目标按 eid 联表，不再显示 #数字', async () => {
    const facet = {
      ...FACET,
      chat_events: [{
        t: 22, kind: 'command', raw_type: 20, channel: 1549648, sender: 'Alpha',
        command: 29, command_name: 'attack_enemy', target: 2, // 车辆 eid（真实语料形状）
      }],
    }
    const w = mountPane({ session: makeSession(facet) })
    await flushPromises()
    const text = w.find('[data-kind="command"]').text()
    expect(text).toContain('who=Alpha · T-62A')
    expect(text).toContain('target=Bravo · E 100')
    expect(text).not.toContain('#2')
  })

  it('车型名取 tank_cache，占位 tank_<id> 不上 UI', async () => {
    fetchTankEncyclopedia.mockResolvedValue({ 100: { name: 'T-62A' }, 200: { name: 'E 100' } })
    const facet = {
      ...FACET,
      vehicles: [
        { eid: 1, nickname: 'Alpha', tank_id: 100, tank_name: 'tank_100', team: 1 },
        { eid: 2, nickname: 'Bravo', tank_id: 200, tank_name: 'tank_200', team: 2 },
      ],
    }
    const w = mountPane({ session: makeSession(facet) })
    await flushPromises()
    const text = w.find('[data-kind="shot"]').text()
    expect(text).toContain('Alpha · T-62A')
    expect(text).toContain('Bravo · E 100')
    expect(text).not.toContain('tank_100')
    expect(text).not.toContain('tank_200')
  })

  it('通知主体按名册解析到玩家/坦克（code 保持原始）', async () => {
    const facet = { ...FACET, notifications: [{ t: 21, subject: 2, code: 11515 }] }
    const w = mountPane({ session: makeSession(facet) })
    await flushPromises()
    const text = w.find('[data-kind="notice"]').text()
    expect(text).toContain('notice_label_actor')
    expect(text).toContain('who=Bravo · E 100')
    expect(text).toContain('code=11515')
  })

  it('未知在场动作显示中性提示 + 原始码（不冒充进入频道）', async () => {
    const facet = {
      ...FACET,
      chat_events: [{ t: 10, kind: 'other', raw_type: 22, channel: 1549648, sender: 'Alpha' }],
    }
    const w = mountPane({ session: makeSession(facet) })
    await flushPromises()
    const row = w.find('[data-kind="presence"]')
    expect(row.exists()).toBe(true)
    expect(row.text()).toContain('raw=22')
    expect(row.text()).not.toContain('presence_join')
  })

  it('搭载配置富化覆盖全部可导航行（下一发也有证据，评审 4597024398）', async () => {
    const navigate = vi.fn()
    parseAgentShotsFromBytes.mockResolvedValue({
      shots: [
        { time_s: 30, shooter_eid: 1, target_eid: 2, ball_a: [0, 0, 0], shooter_tank_id: 10005, target_tank_id: 10017 },
        { time_s: 45, shooter_eid: 1, target_eid: 2, ball_a: [0, 0, 0], shooter_tank_id: 10005, target_tank_id: 10017 },
      ],
    })
    parseAgentShotsFromBytes.mockResolvedValue({
      shots: [
        { time_s: 30, shooter_eid: 1, target_eid: 2, ball_a: [0, 0, 0], shooter_tank_id: 10005, target_tank_id: 10017 },
        { time_s: 45, shooter_eid: 1, target_eid: 2, ball_a: [0, 0, 0], shooter_tank_id: 10005, target_tank_id: 10017 },
      ],
    })
    shotViewerQuery.mockResolvedValue({ shooter: '10005', shot: '0' })
    const w = mountPane({ navigate })
    await flushPromises()
    await w.find('[data-kind="shot"]').trigger('click')
    await flushPromises()
    expect(handoff.annotateMountedConfigs.mock.calls[0][0]).toHaveLength(2)
  })

  it('等到晚到的目标配置后再保存整组射击，保留请求失败前已确认的配置', async () => {
    const lateTarget = Promise.withResolvers()
    const missingNeighbor = Promise.withResolvers()
    const navigate = vi.fn()
    parseAgentShotsFromBytes.mockResolvedValue({
      shots: [
        { time_s: 30, shooter_eid: 1, target_eid: 2, ball_a: [0, 0, 0], shooter_tank_id: 100, target_tank_id: 200 },
        { time_s: 45, shooter_eid: 1, target_eid: 2, ball_a: [0, 0, 0], shooter_tank_id: 100, target_tank_id: 200 },
        { time_s: 60, shooter_eid: 1, target_eid: 3, ball_a: [0, 0, 0], shooter_tank_id: 100, target_tank_id: 300 },
      ],
    })
    shotViewerQuery.mockResolvedValue({ shooter: '100', shot: '0' })
    const facet = {
      ...FACET,
      vehicles: [
        { eid: 1, nickname: 'Alpha', tank_id: 100, turret_local: 5, gun_local: 'gun_a' },
        { eid: 2, nickname: 'Bravo', tank_id: 200, turret_local: 6, gun_local: 'gun_b' },
        { eid: 3, nickname: 'Charlie', tank_id: 300, turret_local: 7, gun_local: 'gun_c' },
      ],
    }
    assetProvider.json.mockImplementation((url) => {
      if (url === '/tank/100.json') return Promise.resolve({ configs: [{ turret_local: 5, gun_local: 'gun_a' }] })
      if (url === '/tank/200.json') return lateTarget.promise
      if (url === '/tank/300.json') return missingNeighbor.promise
      return Promise.resolve(null)
    })
    const w = mountPane({ session: makeSession(facet), navigate })
    await flushPromises()
    vi.useFakeTimers()
    await w.find('[data-kind="shot"]').trigger('click')
    await vi.advanceTimersByTimeAsync(1600)
    vi.useRealTimers()
    expect(shotViewerQuery).not.toHaveBeenCalled()
    expect(storeShotsForViewer).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()

    lateTarget.resolve({ configs: [{ turret_local: 6, gun_local: 'stock' }, { turret_local: 6, gun_local: 'gun_b' }] })
    missingNeighbor.reject(new Error('tank config request timed out'))
    await flushPromises()
    expect(shotViewerQuery).toHaveBeenCalledWith(expect.objectContaining({ shooter_config_idx: 0, target_config_idx: 1 }))
    expect(storeShotsForViewer).toHaveBeenCalledTimes(1)
    const rows = storeShotsForViewer.mock.calls[0][0]
    expect(rows).toHaveLength(3)
    expect([rows[0].shooter_config_idx, rows[0].target_config_idx]).toEqual([0, 1])
    expect([rows[1].shooter_config_idx, rows[1].target_config_idx]).toEqual([0, 1])
    expect(rows[2].shooter_config_idx).toBe(0)
    expect(rows[2].target_config_idx).toBeUndefined()
    expect(navigate).toHaveBeenCalledTimes(1)
  })

  it('join/leave/channel_created 保留动作区别（评审 4595675895）', async () => {
    const facet = {
      ...FACET,
      chat_events: [
        { t: 10, kind: 'join', raw_type: 0, channel: 1549648, sender: 'Alpha' },
        { t: 11, kind: 'leave', raw_type: 2, channel: 1549648, sender: 'Alpha' },
        { t: 12, kind: 'channel_created', raw_type: 7, channel: 1549648, sender: 'Alpha' },
      ],
    }
    const w = mountPane({ session: makeSession(facet) })
    await flushPromises()
    const titles = w.findAll('[data-kind="presence"]').map((n) => n.text())
    expect(titles.some((x) => x.includes('presence_join'))).toBe(true)
    expect(titles.some((x) => x.includes('presence_leave'))).toBe(true)
    expect(titles.some((x) => x.includes('presence_channel_created'))).toBe(true)
  })

  it('0x2b 另域文本与 0x2f 正文都保留（不做跨域去重，评审 4596693945）', async () => {
    const facet = {
      ...FACET,
      chat_events: [{ t: 10, kind: 'message', raw_type: 1, channel: 11, sender: 'A', text: '?' }],
      chat_messages: [{ t: 10.2, tag: 1, seq: 22, text: '?' }],
    }
    const w = mountPane({ session: makeSession(facet) })
    await flushPromises()
    const chats = w.findAll('[data-kind="chat"]')
    expect(chats).toHaveLength(2)
  })

  it('生成的查看器查询返回后才导航', async () => {
    const navigate = vi.fn()
    let resolveQuery
    parseAgentShotsFromBytes.mockResolvedValue({ shots: [{ time_s: 30, shooter_eid: 1, target_eid: 2, ball_a: [0, 0, 0] }] })
    shotViewerQuery.mockImplementation(() => new Promise((res) => { resolveQuery = res }))
    const w = mountPane({ navigate })
    await flushPromises()
    await w.find('[data-kind="shot"]').trigger('click')
    await flushPromises()
    resolveQuery({ shooter: '10005', shot: '0' })
    await flushPromises()
    expect(navigate).toHaveBeenCalled()
  })

  it('switching file reloads and cleared stale facet (review P1)', async () => {
    const sessions = []
    const makeSession2 = (facet) => {
      let resolveFn
      const p = new Promise((res) => { resolveFn = res })
      sessions.push({ facet, resolveFn })
      return { loadScene: vi.fn(() => p) }
    }
    const sessionA = makeSession2(FACET)
    const w = mountPane({ session: sessionA })
    const fileB = new File(['y'], 'b.wotbreplay')
    sessions[0].resolveFn(FACET)
    await flushPromises()
    expect(w.findAll('.es-row').length).toBe(3)
    const sessionB = makeSession2({ shots: [{ t_fire: 5, shooter_eid: 9 }] })
    await w.setProps({ file: fileB, playbackSession: sessionB })
    await flushPromises()
    expect(w.findAll('.es-row').length).toBe(0)
    expect(sessionB.loadScene).toHaveBeenCalledTimes(1)
    sessions[1].resolveFn({ shots: [{ t_fire: 5, shooter_eid: 9 }] })
    await flushPromises()
    expect(w.findAll('.es-row').length).toBe(1)
  })

  it('hand-off enriches shots with roster and passes derived battle clock', async () => {
    const navigate = vi.fn()
    parseAgentShotsFromBytes.mockResolvedValue({
      shots: [{ time_s: 30, shooter_eid: 1, target_eid: 2, ball_a: [0, 0, 0] }],
    })
    shotViewerQuery.mockResolvedValue({ shooter: '10005', shot: '0' })
    const w = mountPane({ navigate })
    await flushPromises()
    await w.find('[data-kind="shot"]').trigger('click')
    await flushPromises()
    expect(handoff.buildPitchLimits).toHaveBeenCalledTimes(1)
    expect(handoff.annotateMountedConfigs).toHaveBeenCalledTimes(1)
    expect(parseAgentShotsFromBytes.mock.calls[0][1]).toEqual({ Alpha: { dep: 15, ele: 7 } })
    expect(enrichShotsFromRoster).toHaveBeenCalledTimes(1)
    expect(storeShotsForViewer.mock.calls[0][1]).toEqual({ battleStartRaw: 14 })
    expect(navigate).toHaveBeenCalled()
  })

  it('hand-off aborts when the pane went inactive during the async query (review P2)', async () => {
    const navigate = vi.fn()
    let resolveQuery
    parseAgentShotsFromBytes.mockResolvedValue({
      shots: [{ time_s: 30, shooter_eid: 1, target_eid: 2, ball_a: [0, 0, 0] }],
    })
    shotViewerQuery.mockImplementation(() => new Promise((res) => { resolveQuery = res }))
    const w = mountPane({ navigate })
    await flushPromises()
    await w.find('[data-kind="shot"]').trigger('click')
    await flushPromises()
    expect(shotViewerQuery).toHaveBeenCalledTimes(1)
    await w.setProps({ active: false })
    resolveQuery({ shooter: '10005', shot: '0' })
    await flushPromises()
    expect(storeShotsForViewer).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('hand-off aborts when the file changed during the async query (review P2)', async () => {
    const navigate = vi.fn()
    let resolveQuery
    parseAgentShotsFromBytes.mockResolvedValue({
      shots: [{ time_s: 30, shooter_eid: 1, target_eid: 2, ball_a: [0, 0, 0] }],
    })
    shotViewerQuery.mockImplementation(() => new Promise((res) => { resolveQuery = res }))
    const w = mountPane({ navigate })
    await flushPromises()
    await w.find('[data-kind="shot"]').trigger('click')
    await flushPromises()
    expect(shotViewerQuery).toHaveBeenCalledTimes(1)
    await w.setProps({ file: new File(['y'], 'b.wotbreplay'), playbackSession: makeSession() })
    await flushPromises()
    resolveQuery({ shooter: '10005', shot: '0' })
    await flushPromises()
    expect(storeShotsForViewer).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('向 loadScene 透传受控 signal：切 file / active=false / 卸载时立即 abort，重新展开可恢复加载', async () => {
    const signals = []
    const resolvers = []
    const session = {
      loadScene: vi.fn((_file, opts) => {
        signals.push(opts?.signal)
        return new Promise((res, rej) => {
          resolvers.push({ res, rej })
          opts?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')), { once: true })
        })
      }),
    }
    const w = mountPane({ session, active: true })
    await flushPromises()
    expect(signals).toHaveLength(1)
    expect(signals[0]).toBeInstanceOf(AbortSignal)
    expect(signals[0].aborted).toBe(false)

    // 折叠（active -> false）立即 abort，不报错
    await w.setProps({ active: false })
    await flushPromises()
    expect(signals[0].aborted).toBe(true)
    expect(w.find('.es-err').exists()).toBe(false)

    // 重新展开后重新发起加载并正常渲染
    await w.setProps({ active: true })
    await flushPromises()
    expect(signals).toHaveLength(2)
    expect(signals[1].aborted).toBe(false)
    resolvers[1].res(FACET)
    await flushPromises()
    expect(w.findAll('.es-row')).toHaveLength(3)

    // 切换 file 时先 abort 在途加载（再切另一场触发新 signal）
    await w.setProps({ file: new File(['b'], 'b.wotbreplay') })
    await flushPromises()
    expect(signals).toHaveLength(3)
    expect(signals[2].aborted).toBe(false)
    await w.setProps({ file: new File(['c'], 'c.wotbreplay') })
    await flushPromises()
    expect(signals[2].aborted).toBe(true)
    expect(signals).toHaveLength(4)
    expect(signals[3].aborted).toBe(false)

    // 卸载时 abort 剩余在途请求
    w.unmount()
    expect(signals[3].aborted).toBe(true)
  })

  it('pageActive=false 中止在途加载，切回 pageActive=true 自动恢复并不重复解析', async () => {
    const signals = []
    const resolvers = []
    const session = {
      loadScene: vi.fn((_file, opts) => {
        signals.push(opts?.signal)
        return new Promise((res, rej) => {
          resolvers.push({ res, rej })
          opts?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')), { once: true })
        })
      }),
    }
    const w = mountPane({ session, active: true })
    await flushPromises()
    expect(signals).toHaveLength(1)
    expect(signals[0].aborted).toBe(false)

    // 切离页面（active 仍为 true，仅 pageActive 变为 false）
    await w.setProps({ pageActive: false })
    await flushPromises()
    expect(signals[0].aborted).toBe(true)
    expect(w.find('.es-err').exists()).toBe(false)

    // 切回页面自动重启加载并渲染事件列表
    await w.setProps({ pageActive: true })
    await flushPromises()
    expect(signals).toHaveLength(2)
    expect(signals[1].aborted).toBe(false)
    resolvers[1].res(FACET)
    await flushPromises()
    expect(w.findAll('.es-row')).toHaveLength(3)

    // 已加载完成后再离页/回页不重复触发解析
    await w.setProps({ pageActive: false })
    await w.setProps({ pageActive: true })
    await flushPromises()
    expect(session.loadScene).toHaveBeenCalledTimes(2)
  })

  it('KeepAlive 失活中止在途加载，重新激活（onActivated）自动重启加载', async () => {
    const { defineComponent, h, KeepAlive, ref } = await import('vue')
    const signals = []
    const resolvers = []
    const session = {
      loadScene: vi.fn((_file, opts) => {
        signals.push(opts?.signal)
        return new Promise((res, rej) => {
          resolvers.push({ res, rej })
          opts?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')), { once: true })
        })
      }),
    }
    const file = new File(['x'], 'keepalive.wotbreplay')
    const show = ref(true)
    const pageActive = ref(true)
    const DummyOther = defineComponent({ setup: () => () => h('div', { 'data-testid': 'other-view' }) })
    const Host = defineComponent({
      setup() {
        return () => h(KeepAlive, null, {
          default: () => show.value
            ? h(ReplayEventStreamPane, {
              file,
              active: true,
              pageActive: pageActive.value,
              playbackSession: session,
              navigate: vi.fn(),
            })
            : h(DummyOther),
        })
      },
    })
    const w = mount(Host, { global: { mocks: { $t: i18n.t } } })
    await flushPromises()
    expect(signals).toHaveLength(1)
    expect(signals[0].aborted).toBe(false)

    // 模拟 ViewHost KeepAlive 切走到其他页面（active prop 保持 true）
    show.value = false
    pageActive.value = false
    await flushPromises()
    expect(signals[0].aborted).toBe(true)

    // 模拟返回回放页（onActivated + pageActive=true 同时恢复，只发起一次加载）
    show.value = true
    pageActive.value = true
    await flushPromises()
    expect(signals).toHaveLength(2)
    expect(signals[1].aborted).toBe(false)

    resolvers[1].res(FACET)
    await flushPromises()
    expect(w.findAll('.es-row')).toHaveLength(3)
  })

  it('事件图标与跳转时刻按钮使用 SVG 线性图标并补齐无障碍标签（DC-ICN-01 / DC-A11-01）', async () => {
    const w = mountPane()
    await flushPromises()
    const icons = w.findAll('.es-icon')
    expect(icons.length).toBeGreaterThan(0)
    for (const icon of icons) {
      expect(icon.find('svg').exists()).toBe(true)
      expect(icon.text().trim()).toBe('')
    }
    const seekBtn = w.get('[data-testid="es-seek"]')
    expect(seekBtn.find('svg').exists()).toBe(true)
    expect(seekBtn.text().trim()).toBe('')
    expect(seekBtn.attributes('aria-label')).toBe('eventStream.seek_here')
  })
})
