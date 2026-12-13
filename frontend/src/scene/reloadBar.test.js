import { describe, expect, it } from 'vitest'
import {
  PHASE_AMMO_COUNT, PHASE_DRUM_SHELL, PHASE_DURATION_CHANGE, PHASE_MAG_INTERVAL, PHASE_START, fillOf, groupByVehicle,
  hasReloadTelemetry, hasPerShellReloads, isTimedAmmoPhase, magazineSizeForVehicle, magazineSizeOfVehicle,
  resolveExactMountedConfig, resolveMountedConfig,
  createReloadStateResolver, shellStatesAt, usablePhases,
} from './reloadBar.js'

const clip = (clock, eid, d) => ({ clock, eid, phase: PHASE_START, duration_s: d, count: null })
const gap = (clock, eid, d, count = null) => ({ clock, eid, phase: PHASE_MAG_INTERVAL, duration_s: d, count })
const drum = (clock, eid, d, count = null) => ({ clock, eid, phase: PHASE_DRUM_SHELL, duration_s: d, count })
const ammo = (clock, eid, count) => ({ clock, eid, phase: PHASE_AMMO_COUNT, duration_s: null, count })
const chg = (clock, eid, d) => ({ clock, eid, phase: PHASE_DURATION_CHANGE, duration_s: d, count: null })
const snapshot = (clock, eid, d, count) => ({ clock, eid, duration_s: d, count })
const state0 = (clock, eid, d, count) => ({ clock, eid, phase: 0, duration_s: d, count })
const states = (arr) => arr.map((s) => s.state)

describe('shared Playback reloadStateAt resolver', () => {
  function telemetry(overrides = {}) {
    return {
      friendlyTeam: 1,
      vehicles: [{ eid: 7, team: 1 }, { eid: 8, team: 2 }, { eid: 9, team: 1 }],
      reloads: [clip(10, 7, 8)],
      reload_effective: [{ clock: 0, eid: 7, duration_s: 4 }],
      shots: [],
      ...overrides,
    }
  }

  it('2D and 3D raw-clock input uses the same interpretation, including effective duration', () => {
    const raw = telemetry()
    const mapResolver = createReloadStateResolver(raw)
    const sceneResolver = createReloadStateResolver({ ...raw, friendlyTeam: undefined, meta: { friendly_team: 1 } })
    const mapTime = 2
    const rawOrigin = 10
    expect(mapResolver(7, mapTime + rawOrigin)).toEqual([{ state: 'loading', progress: 0.5 }])
    expect(sceneResolver(7, 12)).toEqual(mapResolver(7, mapTime + rawOrigin))
  })

  it('pause and forward/back seek reconstruct exactly; no advancing clock is owned', () => {
    const at = createReloadStateResolver(telemetry())
    const initial = at(7, 12)
    expect(at(7, 12)).toEqual(initial)
    expect(at(7, 20)).toEqual([{ state: 'full', progress: 1 }])
    expect(at(7, 12)).toEqual(initial)
  })

  it('unknown telemetry, enemy, unresolved friendly team and invalid query are hidden', () => {
    const raw = telemetry({ shots: [{ shooter_eid: 9, t_fire: 11 }], reloads: [clip(10, 8, 4)] })
    const at = createReloadStateResolver(raw)
    expect(at(7, 12)).toBeNull()
    expect(at(9, 12)).toBeNull()
    expect(at(8, 12)).toBeNull()
    expect(at(7, NaN)).toBeNull()
    expect(createReloadStateResolver({ ...telemetry(), friendlyTeam: null })(7, 12)).toBeNull()
  })

  it('resolver 默认弹容 = facet burst_size；显式 size 仍可覆盖', () => {
    const raw = telemetry({
      vehicles: [{ eid: 7, team: 1, burst_size: 3 }, { eid: 8, team: 2 }, { eid: 9, team: 1 }],
    })
    const at = createReloadStateResolver(raw)
    expect(at(7, 20)).toEqual(Array.from({ length: 3 }, () => ({ state: 'full', progress: 1 })))
    expect(at(7, 20, 2)).toHaveLength(2)
  })

  it('evidence-based magazines preserve count, interval, per-shell and facet capacity', () => {
    const raw = telemetry({
      vehicles: [{ eid: 7, team: 1, burst_size: 4 }, { eid: 8, team: 2 }, { eid: 9, team: 1 }],
      reloads: [gap(10, 7, 2, 2), drum(12, 7, 6, 2)],
      reload_effective: [],
      shots: [{ shooter_eid: 7, t_fire: 10 }],
    })
    const at = createReloadStateResolver(raw)
    expect(at(7, 15)).toEqual([
      { state: 'full', progress: 1 }, { state: 'full', progress: 1 },
      { state: 'loading', progress: 0.5 }, { state: 'locked', progress: 0 },
    ])
    expect(at(7, 18)).toHaveLength(4)
    expect(at(7, 15)).toEqual(createReloadStateResolver(raw)(7, 15))
  })

  it('indexes sort producer events without mutating the raw facet', () => {
    const raw = telemetry({ reloads: [clip(20, 7, 4), clip(10, 7, 4)] })
    const original = structuredClone(raw)
    const at = createReloadStateResolver(raw)
    expect(at(7, 12)).toEqual([{ state: 'loading', progress: 0.5 }])
    expect(raw).toEqual(original)
  })

  it('无 f2 状态快照让整场未开火的本方车显示满弹；敌方/无遥测仍隐藏', () => {
    const raw = telemetry({
      vehicles: [{ eid: 7, team: 1, burst_size: 3 }, { eid: 8, team: 2 }, { eid: 9, team: 1 }],
      reloads: [],
      reload_effective: [],
      reload_states: [snapshot(0, 7, 6.057, 3)],
      shots: [],
    })
    const at = createReloadStateResolver(raw)
    expect(at(7, 0)).toEqual(Array.from({ length: 3 }, () => ({ state: 'full', progress: 1 })))
    expect(at(7, 120)).toEqual(Array.from({ length: 3 }, () => ({ state: 'full', progress: 1 })))
    // 只有快照、没有开火/相位：敌方与完全没有遥测的本方车仍不得画条
    expect(at(8, 0)).toBeNull()
    expect(at(9, 0)).toBeNull()
  })

  it('中途状态快照按服务器已装填发数重锚（弹夹从 3 发变 1 发）', () => {
    const raw = telemetry({
      vehicles: [{ eid: 7, team: 1, burst_size: 3 }, { eid: 8, team: 2 }, { eid: 9, team: 1 }],
      reloads: [],
      reload_effective: [],
      reload_states: [snapshot(0, 7, 14.5, 3), snapshot(50, 7, 2.5, 1)],
      shots: [],
    })
    const at = createReloadStateResolver(raw)
    expect(at(7, 0)).toEqual(Array.from({ length: 3 }, () => ({ state: 'full', progress: 1 })))
    expect(at(7, 50)).toEqual([
      { state: 'full', progress: 1 },
      { state: 'empty', progress: 0 },
      { state: 'empty', progress: 0 },
    ])
  })
})

describe('reloadBar · 状态快照与预估结束去重', () => {
  it('完成快照略早于 f2=6 预估结束：不得再 +1（含 seek 往返）', () => {
    // 3 槽弹鼓：9s 开火（剩 2 发）→ 10s f2=6 补槽（事件 f4=1）→ 14.9s 权威完成快照 count=2，
    // 本地预估 15s 才结束；若快照只更新发数而保留 active，15s 会错误变成 3 发。
    const ev = [state0(0, 7, 20, 3), drum(10, 7, 5, 1), state0(14.9, 7, 20, 2)]
    const fires = [9]
    expect(states(shellStatesAt(ev, fires, 14.95, 3))).toEqual(['full', 'full', 'locked'])
    expect(states(shellStatesAt(ev, fires, 15, 3))).toEqual(['full', 'full', 'locked'])
    expect(states(shellStatesAt(ev, fires, 15.1, 3))).toEqual(['full', 'full', 'locked'])
    // seek 回快照之前：预估仍在进行（第 2 格 loading），不得被后到的快照污染
    const mid = shellStatesAt(ev, fires, 12, 3)
    expect(states(mid)).toEqual(['full', 'loading', 'locked'])
    expect(mid[1].progress).toBeCloseTo((12 - 10) / 5, 6)
    expect(states(shellStatesAt(ev, fires, 14.95, 3))).toEqual(['full', 'full', 'locked'])
  })

  it('发数不变的时长快照不注销进行中的相位（GSOR 夹内完成前下发下一发节奏）', () => {
    // 2 发夹：f2=7 从 10s 开始 2.5s 推弹（事件 f4=1）；12.4s 下发 count 仍为 1 的时长快照。
    const ev = [state0(0, 7, 20, 1), gap(10, 7, 2.5, 1), state0(12.4, 7, 14.486, 1)]
    const near = shellStatesAt(ev, [], 12.45, 3)
    expect(states(near)).toEqual(['loading', 'empty', 'empty'])
    expect(near[0].progress).toBeCloseTo((12.45 - 10) / 2.5, 6)
    // 预估结束后：f2=7 不补弹，仍只有 1 发
    expect(states(shellStatesAt(ev, [], 12.6, 3))).toEqual(['full', 'empty', 'empty'])
  })

  it('旧版 WASM（无 reload_states）：f2=1 发数校正不取消进行中的整夹装填', () => {
    // 3 发夹 f2=3（8s）进行中，12s 仅有一条 f2=1 发数校正（不是完成快照）：旧行为保持装填。
    const ev = [clip(10, 7, 8), ammo(12, 7, 1)]
    const mid = shellStatesAt(ev, [], 12.1, 3)
    expect(states(mid)).toEqual(['loading'])
    expect(mid[0].progress).toBeCloseTo((12.1 - 10) / 8, 6)
    expect(states(shellStatesAt(ev, [], 18, 3))).toEqual(['full', 'full', 'full'])
  })

  it('状态快照发数未达本次完成态（中途校正）不取消整夹装填', () => {
    // f2=3 整夹重装（满 3 发）进行中，12s 快照仅校正为 1 发：不得当作完成态注销。
    const ev = [state0(0, 7, 20, 0), clip(10, 7, 8), state0(12, 7, 20, 1)]
    expect(states(shellStatesAt(ev, [], 12.1, 3))).toEqual(['loading'])
    expect(states(shellStatesAt(ev, [], 18, 3))).toEqual(['full', 'full', 'full'])
  })
})

describe('reloadBar · 相位语义与筛选', () => {
  it('收 f2=3/4/6/7 且带正时长的条目；无时长的 5（就绪/取消）与其他码不参与', () => {
    const list = [clip(1, 7, 12.4), drum(2, 7, 6.5), gap(2.5, 7, 2.7), chg(3.5, 7, 5),
      { clock: 4, eid: 7, phase: 5, duration_s: null, count: 1 },
      { clock: 4.5, eid: 7, phase: 1, duration_s: null, count: 5 }]
    expect(usablePhases(list).map((e) => [e.clock, e.phase])).toEqual([[1, 3], [2, 6], [2.5, 7], [3.5, 4]])
  })

  it('f2=3/6/7 都有定时结束；只有 3/6 在结束时补弹，7 只是夹内推弹间隔', () => {
    expect(isTimedAmmoPhase(clip(1, 7, 12))).toBe(true)
    expect(isTimedAmmoPhase(drum(1, 7, 6.5))).toBe(true)
    expect(isTimedAmmoPhase(gap(1, 7, 2.7))).toBe(true)
    expect(isTimedAmmoPhase(chg(1, 7, 5))).toBe(false)
  })

  it('分组按 eid（保留全量条目：未闭环相位码上的 f4 也要用于在膛发数重锚）', () => {
    const m = groupByVehicle([clip(1, 7, 12.4), gap(2, 9, 3), drum(3, 11, 6),
      { clock: 4, eid: 11, phase: 1, duration_s: null, count: 5 }])
    expect([...m.keys()].sort((a, b) => a - b)).toEqual([7, 9, 11])
    expect(m.get(11).length).toBe(2)
  })

  it('只有未闭环相位的车（f2=1 计数也算了）：条目在，但状态恒满（不给未闭环码赋时长语义）', () => {
    const ev = [{ clock: 1, eid: 7, phase: 1, duration_s: null, count: 5 }]
    expect(shellStatesAt(ev, [], 100, 1)).toEqual([{ state: 'full', progress: 1 }])
  })

  it('只有 f2=5（就绪/取消）不算装填遥测：无时长也无计数 → 不画', () => {
    const ev = [{ clock: 1, eid: 7, phase: 5, duration_s: null, count: 1 }]
    expect(hasReloadTelemetry(ev)).toBe(false)
    expect(shellStatesAt(ev, [], 100, 1)).toBeNull()
  })
})

describe('reloadBar · 弹容 N = facet 实际搭载配置 burst_size（2026-10-06 裁决）', () => {
  it('N = 车辆 facet 的 burst_size 原值（0/缺失 = 单发，不猜）', () => {
    expect(magazineSizeOfVehicle({ burst_size: 3 })).toBe(3)
    expect(magazineSizeOfVehicle({ burst_size: 0 })).toBe(1)
    expect(magazineSizeOfVehicle({ burst_size: 1 })).toBe(1)
    expect(magazineSizeOfVehicle({})).toBe(1)
    expect(magazineSizeOfVehicle(null)).toBe(1)
  })

  it('多炮坦克：弹容随实际搭载炮走——跨配置取最大/剩余弹数+1 都是被禁的错误口径', () => {
    expect(magazineSizeOfVehicle({ burst_size: 3, config_idx: 1 })).toBe(3)
    expect(magazineSizeOfVehicle({ burst_size: 0, config_idx: 0 })).toBe(1)
  })

  it('越界脏值夹到上限', () => {
    expect(magazineSizeOfVehicle({ burst_size: 999 })).toBe(10)
  })
})

describe('reloadBar · 客户端证据链解析实际搭载配置（resolveMountedConfig）', () => {
  const T69_CONFIGS = [
    { turret_local: 4, gun_local: 10, burst_size: 4, hull_hp: 11500, turret_health: 100, shell_global_ids: [101, 102, 103] },
    { turret_local: 4, gun_local: 20, burst_size: 3, hull_hp: 11500, turret_health: 200, shell_global_ids: [201, 202] },
  ]
  const T69 = { configs: T69_CONFIGS }

  it('证据 0：comp locals 确定性对号（turret_local + gun_local）', () => {
    expect(resolveMountedConfig({ turret_local: 4, gun_local: 20 }, T69)).toBe(T69_CONFIGS[1])
    expect(resolveMountedConfig({ turret_local: 4, gun_local: 10 }, T69)).toBe(T69_CONFIGS[0])
    expect(resolveMountedConfig({ turret_local: 9, gun_local: 9 }, T69)).toBe(T69_CONFIGS[1])
  })

  it('精确解析只认唯一配置或 locals 命中，不走弹种/血量/顶级推断', () => {
    expect(resolveExactMountedConfig({ turret_local: 4, gun_local: 20 }, T69)).toBe(T69_CONFIGS[1])
    expect(resolveExactMountedConfig({ turret_local: 9, gun_local: 9 }, T69)).toBeNull()
    expect(resolveExactMountedConfig({ shell_ids: [201], max_hp: 11700 }, T69)).toBeNull()
    expect(resolveExactMountedConfig(null, { configs: [T69_CONFIGS[0]] })).toBe(T69_CONFIGS[0])
    expect(resolveExactMountedConfig(null, T69)).toBeNull()
  })

  it('证据 1：发射弹种 ⊆ 配置弹表（shell_global_ids）', () => {
    expect(resolveMountedConfig({ shell_ids: [201] }, T69)).toBe(T69_CONFIGS[1])
    expect(resolveMountedConfig({ shell_ids: [101, 103] }, T69)).toBe(T69_CONFIGS[0])
  })

  it('证据 2：max_hp vs 车体+炮塔 health（×1.125 改进耐久，±2）', () => {
    expect(resolveMountedConfig({ max_hp: 11700 }, T69)).toBe(T69_CONFIGS[1])
    expect(resolveMountedConfig({ max_hp: 11601 }, T69)).toBe(T69_CONFIGS[0])
    expect(resolveMountedConfig({ max_hp: 13163 }, T69)).toBe(T69_CONFIGS[1])
  })

  it('多匹配取最后一档（顶级偏好）；全无证据 → 顶级（与上游 resolve_config_index 同语义）', () => {
    expect(resolveMountedConfig({ shell_ids: [], max_hp: 0 }, T69)).toBe(T69_CONFIGS[1])
  })

  it('configs ≤ 1：无歧义直接返回该唯一配置；无数据 → null', () => {
    expect(resolveMountedConfig({}, { configs: [{ burst_size: 0 }] })).toEqual({ burst_size: 0 })
    expect(resolveMountedConfig({}, {})).toBeNull()
  })

  it('magazineSizeForVehicle：证据链命中配置的 burst_size；回退 facet burst_size；再回退 1', () => {
    expect(magazineSizeForVehicle({ turret_local: 4, gun_local: 20 }, T69)).toBe(3)
    expect(magazineSizeForVehicle({ turret_local: 4, gun_local: 10 }, T69)).toBe(4)
    expect(magazineSizeForVehicle({ burst_size: 2 }, null)).toBe(2)
    expect(magazineSizeForVehicle({}, null)).toBe(1)
  })

  it('resolver 经 mountedConfigs 联表：证据链修正多炮坦克的默认弹容', () => {
    const vehicle = { eid: 7, team: 1, tank_id: 14625, turret_local: 4, gun_local: 20, burst_size: 4 }
    const mounted = new Map([[14625, T69]])
    const at = createReloadStateResolver({
      friendlyTeam: 1,
      vehicles: [vehicle],
      reloads: [clip(10, 7, 8)],
      reload_effective: [],
      shots: [],
      mountedConfigs: mounted,
    })
    expect(at(7, 20)).toHaveLength(3)
    const atNoConfigs = createReloadStateResolver({
      friendlyTeam: 1,
      vehicles: [vehicle],
      reloads: [clip(10, 7, 8)],
      reload_effective: [],
      shots: [],
    })
    expect(atNoConfigs(7, 20)).toHaveLength(4)
  })
})

describe('reloadBar · f2=1 = 剩余弹数更新（权威计数）', () => {
  it('无开火事件也能靠 f2=1 得到正确的在膛发数（实测该码 16/16 与开火同刻）', () => {
    const ev = [ammo(33.62, 7, 5), ammo(33.81, 7, 4), ammo(39.33, 7, 2), ammo(39.52, 7, 1)]
    const full = (k) => Array.from({ length: 6 }, (_, i) => (i < k ? 'full' : 'empty'))
    expect(states(shellStatesAt(ev, [], 33.7, 6))).toEqual(full(5))
    expect(states(shellStatesAt(ev, [], 33.9, 6))).toEqual(full(4))
    expect(states(shellStatesAt(ev, [], 39.6, 6))).toEqual(full(1))
  })

  it('计数优先于推导（开火漏报时以协议计数为准）', () => {
    expect(states(shellStatesAt([ammo(20, 7, 0)], [], 25, 3))).toEqual(['empty', 'empty', 'empty'])
  })

  it('计数越界（脏数据/容量推断错）→ 不采纳，退回推导值', () => {
    expect(states(shellStatesAt([ammo(20, 7, 99)], [], 25, 3))).toEqual(['full', 'full', 'full'])
  })
})

describe('reloadBar · 空槽两态：弹鼓 locked(.69) vs 弹夹 used(.25)', () => {
  it('hasPerShellReloads：相位流里有 f2=6（弹鼓按发装填）才为真', () => {
    expect(hasPerShellReloads([gap(1, 7, 2.5), clip(2, 7, 12)])).toBe(false)
    expect(hasPerShellReloads([gap(1, 7, 2.6), drum(2, 7, 6.5)])).toBe(true)
    expect(hasPerShellReloads([])).toBe(false)
  })

  it('弹夹（只有整夹相位）打出的空槽 = used（.250980）', () => {
    const ev = [clip(10, 7, 4), clip(40, 7, 8)]
    expect(states(shellStatesAt(ev, [15, 25], 30, 3))).toEqual(['full', 'empty', 'empty'])
  })

  it('弹鼓（有 f2=6）：f2=6 补的是空槽那格；空闲时空槽 = locked', () => {
    const ev = [drum(10, 7, 5), drum(30, 7, 5)]
    expect(states(shellStatesAt(ev, [9], 11, 3))).toEqual(['full', 'full', 'loading'])
    expect(states(shellStatesAt(ev, [9, 12], 16, 3))).toEqual(['full', 'locked', 'locked'])
  })
})

describe('reloadBar · 方法 35（权威有效装填时长）驱动进度', () => {
  it('装填起点采用权威时长（与相位自带时长不同时以 35 为准）', () => {
    const ev = [clip(10, 7, 4)]
    const dur = [{ clock: 0, eid: 7, duration_s: 8 }]
    expect(shellStatesAt(ev, [], 12, 1, dur)[0].progress).toBeCloseTo(0.25, 6)
    expect(shellStatesAt(ev, [], 12, 1)[0].progress).toBeCloseTo(0.5, 6)
  })
  it('中途 method 35 缩短时长 → end mark 同步提前，到新 ready 立即完成', () => {
    const ev = [clip(10, 7, 8)]
    const dur = [{ clock: 0, eid: 7, duration_s: 8 }, { clock: 14, eid: 7, duration_s: 4 }]
    expect(shellStatesAt(ev, [], 15, 3, dur)[0].progress).toBeCloseTo(0.75, 6)
    expect(states(shellStatesAt(ev, [], 16, 3, dur))).toEqual(['full', 'full', 'full'])
    expect(states(shellStatesAt(ev, [], 16.5, 3, dur))).toEqual(['full', 'full', 'full'])
  })
  it('中途 method 35 延长时长 → 旧 ready 不得提前结算，直到新 ready 才完成', () => {
    const ev = [clip(10, 7, 8)]
    const dur = [{ clock: 0, eid: 7, duration_s: 8 }, { clock: 14, eid: 7, duration_s: 16 }]
    const mid = shellStatesAt(ev, [], 18.5, 3, dur)
    expect(states(mid)).toEqual(['loading'])
    expect(mid[0].progress).toBeCloseTo(1 - (22 - 18.5) / 16, 6)
    expect(states(shellStatesAt(ev, [], 22, 3, dur))).toEqual(['full', 'full', 'full'])
  })
})

describe('reloadBar · 方法 35 只作用于整夹装填（回归：小装填不得套用长装填刻度）', () => {
  it('f2=7 期间进度按相位时长走，即使存在更长的方法 35 值', () => {
    const ev = [gap(99.72, 7, 2.5, 2), clip(103.72, 7, 15.63)]
    const dur = [{ clock: 0, eid: 7, duration_s: 15.63 }]
    expect(shellStatesAt(ev, [99.62], 100.97, 3, dur)[1].progress).toBeCloseTo(0.5, 4)
    expect(shellStatesAt(ev, [99.62, 103.62], 111.5, 3, dur)[0].progress).toBeCloseTo((111.5 - 103.72) / 15.63, 4)
  })
  it('f2=6（弹鼓逐发）同样只用相位时长', () => {
    const ev = [gap(39.97, 7, 2.63, 2), drum(42.56, 7, 6.56, 2)]
    const dur = [{ clock: 0, eid: 7, duration_s: 31 }]
    const st = shellStatesAt(ev, [39.86], 46.0, 3, dur)
    expect(st[2].progress).toBeCloseTo((46.0 - 42.56) / 6.56, 4)
  })
})

describe('reloadBar · 服务器剩余发数快照（任意相位的 f4 纠开火延迟漂移）', () => {
  it('f2=7 携带的 f4 直接覆盖推导：开火事件缺失时仍正确', () => {
    const ev = [gap(99.72, 7, 2.5, 2)]
    expect(states(shellStatesAt(ev, [], 100.5, 3))).toEqual(['full', 'loading', 'empty'])
  })
  it('计数纠正开火推导的漂移（推导以为剩 2，服务器说 1）', () => {
    const ev = [gap(99.72, 7, 2.5, 1)]
    expect(states(shellStatesAt(ev, [99.0], 100.5, 3))).toEqual(['loading', 'empty', 'empty'])
  })
  it('f2=5 的 f4=1 是就绪标志，不当剩余发数用', () => {
    const ev = [clip(10, 7, 12.4), { clock: 22, eid: 7, phase: 5, duration_s: null, count: 1 }]
    expect(states(shellStatesAt(ev, [], 25, 3))).toEqual(['full', 'full', 'full'])
  })
})

describe('reloadBar · 逐发状态（对齐客户端 Full / Active / Inactive）', () => {
  it('无相位流 = 无遥测 → null（不画条；"未知 ≠ 满弹"，见 fake-full 回归）', () => {
    expect(shellStatesAt([], [], 100, 1)).toBeNull()
    expect(shellStatesAt([], [50], 100, 3)).toBeNull()
  })

  it('单发车整夹装填：整条按进度填（0 → 1）', () => {
    const ev = [clip(10, 7, 4), clip(30, 7, 4)]
    expect(shellStatesAt(ev, [], 10, 1)).toEqual([{ state: 'loading', progress: 0 }])
    expect(shellStatesAt(ev, [], 12, 1)[0].progress).toBeCloseTo(0.5, 6)
    expect(states(shellStatesAt(ev, [], 14, 1))).toEqual(['full'])
    expect(states(shellStatesAt(ev, [], 5, 1))).toEqual(['full'])
  })

  it('弹夹整夹装填（f2=3）：期间**不分割**（一整条按进度延长），装完才分割 A|A|A', () => {
    const ev = [clip(10, 7, 4)]
    const half = shellStatesAt(ev, [], 12, 3)
    expect(states(half)).toEqual(['loading'])
    expect(half[0].progress).toBeCloseTo(0.5, 6)
    expect(states(shellStatesAt(ev, [], 14, 3))).toEqual(['full', 'full', 'full'])
  })

  it('弹夹（N=3）完整序列：A|A|A → A|B|C → A|A|C → B|C|C → A|C|C → 整条B → A|A|A', () => {
    const ev = [gap(99.72, 7, 2.5, 2), clip(103.72, 7, 15.63)]
    expect(states(shellStatesAt(ev, [], 99.0, 3))).toEqual(['full', 'full', 'full'])
    const d = shellStatesAt(ev, [99.62], 100.5, 3)
    expect(states(d)).toEqual(['full', 'loading', 'empty'])
    expect(d[1].progress).toBeCloseTo((100.5 - 99.72) / 2.5, 4)
    expect(states(shellStatesAt(ev, [99.62], 102.6, 3))).toEqual(['full', 'full', 'empty'])
    expect(states(shellStatesAt(ev, [99.62, 101.5], 102.0, 3))).toEqual(['full', 'empty', 'empty'])
    const mid = shellStatesAt(ev, [99.62, 101.5, 103.6], 111.5, 3)
    expect(states(mid)).toEqual(['loading'])
    expect(mid[0].progress).toBeCloseTo((111.5 - 103.72) / 15.63, 4)
    expect(states(shellStatesAt(ev, [99.62, 101.5, 103.6], 120.0, 3))).toEqual(['full', 'full', 'full'])
  })

  it('弹鼓（N=3）：打一发 A|B|C → f2=6 补空槽 A|A|B → 满 A|A|A', () => {
    const ev = [gap(39.97, 7, 2.63, 2), drum(42.56, 7, 6.56, 2)]
    expect(states(shellStatesAt(ev, [39.86], 41.0, 3))).toEqual(['full', 'loading', 'locked'])
    const mid = shellStatesAt(ev, [39.86], 46.0, 3)
    expect(states(mid)).toEqual(['full', 'full', 'loading'])
    expect(mid[2].progress).toBeCloseTo((46.0 - 42.56) / 6.56, 6)
    expect(states(shellStatesAt(ev, [39.86], 49.3, 3))).toEqual(['full', 'full', 'full'])
  })

  it('装填被开火打断 → 不结算（那发没到位）', () => {
    const ev = [drum(10, 7, 5)]
    expect(states(shellStatesAt(ev, [12], 16, 3))).toEqual(['full', 'full', 'locked'])
  })

  it('整夹装填中途时长变更（f2=4）→ **按比例缩放剩余时间**（不是重置基准）', () => {
    const ev = [clip(40, 7, 8), chg(44, 7, 4)]
    expect(shellStatesAt(ev, [], 45, 2).map((s) => s.progress)).toEqual([0.75])
    expect(shellStatesAt(ev, [], 43, 2).map((s) => s.progress)).toEqual([0.375])
    expect(shellStatesAt(ev, [], 46, 2).map((s) => s.progress)).toEqual([1, 1])
    const ev2 = [clip(40, 7, 8), chg(44, 7, 16)]
    expect(shellStatesAt(ev2, [], 48, 2).map((s) => s.progress)).toEqual([0.75])
  })

  it('手动重装（打掉两发后整夹重装）：静置如实显示空位；重装期间整夹锁住一起填', () => {
    const ev = [clip(10, 7, 4), clip(40, 7, 8)]
    expect(states(shellStatesAt(ev, [15, 25], 30, 3))).toEqual(['full', 'empty', 'empty'])
    const mid = shellStatesAt(ev, [15, 25], 42, 3)
    expect(states(mid)).toEqual(['loading'])
    expect(mid[0].progress).toBeCloseTo(0.25, 6)
    expect(states(shellStatesAt(ev, [15, 25], 50, 3))).toEqual(['full', 'full', 'full'])
  })

  it('打空整夹后静置：全空（等整夹装填相位）', () => {
    const ev = [clip(10, 7, 4), clip(40, 7, 8)]
    expect(states(shellStatesAt(ev, [15, 25, 35], 38, 3))).toEqual(['empty', 'empty', 'empty'])
  })

  it('求值与调用顺序无关（seek 乱序求值一致）', () => {
    const ev = [clip(10, 7, 4), drum(20, 7, 3)]
    const a = shellStatesAt(ev, [15], 21.5, 3)
    shellStatesAt(ev, [15], 40, 3)
    expect(shellStatesAt(ev, [15], 21.5, 3)).toEqual(a)
  })

  it('聚合比：满=1、空档=在膛发数/N、装填中=进度（整夹与逐发同式）', () => {
    const ev = [clip(10, 7, 4), clip(40, 7, 8)]
    expect(fillOf(shellStatesAt(ev, [], 50, 3))).toBe(1)
    expect(fillOf(shellStatesAt(ev, [15], 30, 3))).toBeCloseTo(2 / 3, 6)
    expect(fillOf(shellStatesAt(ev, [15, 25], 30, 3))).toBeCloseTo(1 / 3, 6)
    expect(fillOf(shellStatesAt(ev, [], 12, 3))).toBeCloseTo(0.5, 6)
  })
})

describe('reloadBar · 无遥测不得伪造满弹（fake-full 回归）', () => {
  it('events = [] 且 fires = [] → null（不可绘制），不是满弹', () => {
    expect(hasReloadTelemetry([])).toBe(false)
    expect(shellStatesAt([], [], 100, 1)).toBeNull()
    expect(shellStatesAt([], [], 100, 3)).toBeNull()
    expect(fillOf(null)).toBe(1)
  })

  it('events = [] 但 fires > 0 → 同样不得伪造满弹（开火不能凭空造出弹量）', () => {
    expect(shellStatesAt([], [10, 20, 30], 100, 3)).toBeNull()
  })

  it('有真实遥测且当前确实满弹 → 仍正常显示 full（不误伤）', () => {
    const ev = [clip(10, 7, 4), ammo(14, 7, 3)]
    expect(hasReloadTelemetry(ev)).toBe(true)
    expect(states(shellStatesAt(ev, [], 20, 3))).toEqual(['full', 'full', 'full'])
    expect(states(shellStatesAt([clip(10, 7, 4)], [], 14, 1))).toEqual(['full'])
  })

  it('只有敌方车没有遥测（本方全队广播）→ 不画；敌方永远拿不到 full 条', () => {
    expect(shellStatesAt([], [5, 15], 60, 3)).toBeNull()
  })

  it('友方车有遥测 → 正常显示装填条（弹鼓逐发：locked 空槽 + loading 进度）', () => {
    const ev = [gap(39.97, 7, 2.63, 2), drum(42.56, 7, 6.56, 2)]
    expect(hasReloadTelemetry(ev)).toBe(true)
    const mid = shellStatesAt(ev, [39.86], 46.0, 3)
    expect(states(mid)).toEqual(['full', 'full', 'loading'])
    expect(mid[2].progress).toBeCloseTo((46.0 - 42.56) / 6.56, 6)
  })

  it('无 f2 状态快照算可信遥测：从未开火的本方车显示满弹；只有 f2=5 仍不画', () => {
    // resolver 会把 reload_states 合成为 phase=0 的 count 快照
    const snap = { clock: 0, eid: 7, phase: 0, duration_s: 6.057, count: 1 }
    expect(hasReloadTelemetry([snap])).toBe(true)
    expect(states(shellStatesAt([snap], [], 100, 1))).toEqual(['full'])

    const readyOnly = { clock: 1, eid: 7, phase: 5, duration_s: null, count: 1 }
    expect(hasReloadTelemetry([readyOnly])).toBe(false)
    expect(shellStatesAt([readyOnly], [], 100, 1)).toBeNull()
  })
})
