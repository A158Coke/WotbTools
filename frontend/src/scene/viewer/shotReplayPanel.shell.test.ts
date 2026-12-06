// @vitest-environment happy-dom
// 回归（2026-12-06 用户报告）：射击复现 3D 查看器的弹种自动选择必须先按
// `shell_id`（服务器命中段 = 实际发射弹种）精确匹配，HE 类快捷分支只能是回退。
//
// 反例：FV215b 183 的配置弹表顺序是 [ap, he_premium, he]——旧逻辑在
// `hit_flags & 0x1000`（HE 命中）时先 `findIndex(shellTypeOf === 'he')`，
// `shellTypeOf` 把 he 与 he_premium 都折叠成 'he'，于是永远选中 21082
// （he_premium，220mm/1210dmg）。银币 HE 发次（21338，80mm/1390dmg，如
// 20261205_2339 回放 t≈99.51 对 STB-1 那发）被错显/错算成金币弹。

import { describe, expect, it, vi } from 'vitest'
import { autoSelectReplayShell } from './shotReplayPanel.js'

const SHELLS = [
  { type: 'ap', penetration: 300, damage: 950 },
  { type: 'he_premium', penetration: 220, damage: 1210, explosion_radius: 5.05 },
  { type: 'he', penetration: 80, damage: 1390, explosion_radius: 5.05 },
]
// 与资产包 tank/9297.json 同序同值（tanks.pb 展开顺序）
const CONFIG = { shell_global_ids: [20826, 21082, 21338] }

function makeCtx(
  shot: Record<string, unknown>,
  scfg?: string,
  opts: { shells?: Array<Record<string, unknown>>; configs?: Array<Record<string, unknown>> } = {},
) {
  const query = new URLSearchParams('shot=2')
  if (scfg != null) query.set('scfg', scfg)
  let selected: unknown = null
  const setSelectedShell = vi.fn((shell: unknown) => { selected = shell })
  const updatePenetrationUniforms = vi.fn()
  const updateSpacedUniforms = vi.fn()
  const shells = opts.shells || SHELLS
  const configs = opts.configs || [CONFIG]
  const ctx = {
    s: shot,
    QP: query,
    getShooterShells: () => shells,
    getShooterData: () => ({ configs }),
    setSelectedShell,
    getSelectedShell: () => selected,
    // 装甲查看器（世界模式）恒有主装甲场景：穿透/间隙层 uniform 同步必须发生
    getPenetrationMode: () => true,
    hm: {
      getPrimaryArmorScene: () => ({}) as never,
      updatePenetrationUniforms,
      updateSpacedUniforms,
      syncHeatOverlay: vi.fn(),
    },
  }
  return { ctx, setSelectedShell, updatePenetrationUniforms }
}

function mountSelector(count: number): void {
  document.body.innerHTML = `<select id="shell-select">${Array.from({ length: count }, (_, i) => `<option value="${i}">shell ${i}</option>`).join('')}</select>`
}

describe('autoSelectReplayShell · shell_id 优先于 HE 类快捷分支', () => {
  it('银币 HE 发次（21338）必须选中配置下标 2，而不是首个 HE 类（he_premium 下标 1）', () => {
    mountSelector(SHELLS.length)
    const { ctx, setSelectedShell, updatePenetrationUniforms } = makeCtx({
      shell_id: 21338,
      shell_slot: 2,
      hit_flags: 0xd101, // HE 命中位 0x1000 置位
    })
    autoSelectReplayShell(ctx as never)
    expect(setSelectedShell).toHaveBeenCalledTimes(1)
    expect(setSelectedShell.mock.calls[0][0]).toBe(SHELLS[2])
    expect(updatePenetrationUniforms).toHaveBeenCalledWith(SHELLS[2])
    expect((document.getElementById('shell-select') as HTMLSelectElement).value).toBe('2')
  })

  it('金币 HE 发次（21082）仍选中配置下标 1（shell_id 精确匹配，不依赖槽位）', () => {
    mountSelector(SHELLS.length)
    const { ctx, setSelectedShell } = makeCtx({
      shell_id: 21082,
      shell_slot: 1,
      hit_flags: 0xd101,
    })
    autoSelectReplayShell(ctx as never)
    expect(setSelectedShell.mock.calls[0][0]).toBe(SHELLS[1])
  })

  it('shell_id 缺失时 HE 命中回退到首个 HE 类（旧行为保留）', () => {
    mountSelector(SHELLS.length)
    const { ctx, setSelectedShell } = makeCtx({
      shell_id: 0,
      shell_slot: 2,
      hit_flags: 0xd101,
    })
    autoSelectReplayShell(ctx as never)
    expect(setSelectedShell.mock.calls[0][0]).toBe(SHELLS[1])
  })

  it('shell_id 不在配置表内时 HE 命中回退到首个 HE 类（数据边界 fail-soft）', () => {
    mountSelector(SHELLS.length)
    const { ctx, setSelectedShell } = makeCtx({
      shell_id: 99999,
      shell_slot: 1,
      hit_flags: 0xd101,
    })
    autoSelectReplayShell(ctx as never)
    expect(setSelectedShell.mock.calls[0][0]).toBe(SHELLS[1])
  })

  it('其他炮配置独有的 shell_id 不得用其下标索引当前弹表（跨配置回归）', () => {
    mountSelector(SHELLS.length)
    // 当前（最后一个）配置是 SHELLS/[20826,21082,21338]；另一套配置在 index 0
    // 有本发 HE 的 id 99999，旧逻辑跨配置扫描后会把当前表下标 0 的 AP 选中。
    const otherConfig = {
      shells: [{ type: 'he', penetration: 80, damage: 1390, explosion_radius: 5.05 }],
      shell_global_ids: [99999],
    }
    const { ctx, setSelectedShell } = makeCtx(
      { shell_id: 99999, shell_slot: 0, hit_flags: 0xd101 },
      undefined,
      { configs: [otherConfig, CONFIG] },
    )
    autoSelectReplayShell(ctx as never)
    // 当前表无法精确匹配 → HE 回退选首个 HE 类（下标 1），不得选 AP（下标 0）
    expect(setSelectedShell.mock.calls[0][0]).toBe(SHELLS[1])
  })

  it('scfg 选中的配置按自己的 shell_global_ids 映射（两套炮配置顺序不同）', () => {
    const otherShells = [
      { type: 'ap', penetration: 300, damage: 950 },
      { type: 'he', penetration: 80, damage: 1390, explosion_radius: 5.05 },
    ]
    const otherConfig = { shells: otherShells, shell_global_ids: [20826, 21338] }
    mountSelector(otherShells.length)
    const { ctx, setSelectedShell } = makeCtx(
      { shell_id: 21338, shell_slot: 1, hit_flags: 0xd101 },
      '0',
      { shells: otherShells, configs: [otherConfig, CONFIG] },
    )
    autoSelectReplayShell(ctx as never)
    // 选中配置的 gids 下标 1；若误用最后一套配置（下标 2）会越界不选中
    expect(setSelectedShell.mock.calls[0][0]).toBe(otherShells[1])
    expect((document.getElementById('shell-select') as HTMLSelectElement).value).toBe('1')
  })
})