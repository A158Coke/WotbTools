// @vitest-environment happy-dom
// 回归（2026-12-06 用户报告）：射击复现 3D 查看器的弹种自动选择必须先按
// `shell_id`（服务器命中段 = 实际发射弹种）精确匹配，HE 类快捷分支只能是回退。
//
// 反例：FV215b 183 的配置弹表顺序是 [ap, he_premium, he]——旧逻辑在
// `hit_flags & 0x1000`（HE 命中）时先 `findIndex(shellTypeOf === 'he')`，
// `shellTypeOf` 把 he 与 he_premium 都折叠成 'he'，于是永远选中 21082
// （he_premium，220mm/1210dmg）。银币 HE 发次（21338，80mm/1390dmg，如
// 20261205_2339 回放 t≈99.51 对 STB-1 那发）被错显/错算成金币弹。
//
// 第二轮复审（2026-12-06）：`shell_id` 是全局 id，不能拿它当当前弹表下标，
// 也不能在面板里二次解析 `scfg` 挑 ID 表（`parseInt` 与加载器的 `Number`
// 语义不一致，配置无 shells 时加载器还会换源）。现在由 dataLoader 在加载
// 弹表时把同一配置的 `shell_global_ids` 附到 `shell.global_id`（不同源/
// 长度不一致为 null），面板只按当前弹表对象匹配。

import { describe, expect, it, vi } from 'vitest'
import { autoSelectReplayShell } from './shotReplayPanel.js'

const SHELLS = [
  { type: 'ap', penetration: 300, damage: 950, global_id: 20826 },
  { type: 'he_premium', penetration: 220, damage: 1210, explosion_radius: 5.05, global_id: 21082 },
  { type: 'he', penetration: 80, damage: 1390, explosion_radius: 5.05, global_id: 21338 },
]

function makeCtx(
  shot: Record<string, unknown>,
  shells: Array<Record<string, unknown>> = SHELLS,
) {
  const query = new URLSearchParams('shot=2')
  let selected: unknown = null
  const setSelectedShell = vi.fn((shell: unknown) => { selected = shell })
  const updatePenetrationUniforms = vi.fn()
  const updateSpacedUniforms = vi.fn()
  const ctx = {
    s: shot,
    QP: query,
    getShooterShells: () => shells,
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

describe('autoSelectReplayShell · shell.global_id 精确匹配优先于 HE 类快捷分支', () => {
  it('银币 HE 发次（21338）必须选中当前弹表下标 2，而不是首个 HE 类（he_premium 下标 1）', () => {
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

  it('金币 HE 发次（21082）仍选中当前弹表下标 1（global_id 精确匹配，不依赖槽位）', () => {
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

  it('shell_id 不在当前弹表 global_id 内时 HE 命中回退到首个 HE 类（数据边界 fail-soft）', () => {
    mountSelector(SHELLS.length)
    const { ctx, setSelectedShell } = makeCtx({
      shell_id: 99999,
      shell_slot: 1,
      hit_flags: 0xd101,
    })
    autoSelectReplayShell(ctx as never)
    expect(setSelectedShell.mock.calls[0][0]).toBe(SHELLS[1])
  })

  it('按当前弹表自身的 global_id 匹配下标（两套炮配置顺序不同也不串号）', () => {
    // 另一套炮配置即使把 [he, ap] 排在前，也不得影响当前弹表 [ap, he] 的下标：
    // dataLoader 只把当前配置的 shell_global_ids 附到当前 shells 上，面板按
    // 当前表对象匹配。
    const current = [
      { type: 'ap', penetration: 300, damage: 950, global_id: 100 },
      { type: 'he', penetration: 80, damage: 1390, explosion_radius: 5.05, global_id: 200 },
    ]
    mountSelector(current.length)
    const { ctx, setSelectedShell } = makeCtx(
      { shell_id: 200, shell_slot: 0, hit_flags: 0xd101 },
      current,
    )
    autoSelectReplayShell(ctx as never)
    expect(setSelectedShell.mock.calls[0][0]).toBe(current[1])
    expect((document.getElementById('shell-select') as HTMLSelectElement).value).toBe('1')
  })

  it('global_id 为 null（加载器判为不同源）时不得猜测，HE 命中回退 HE 类', () => {
    const noIds = SHELLS.map(({ global_id: _gid, ...rest }) => ({ ...rest, global_id: null }))
    mountSelector(noIds.length)
    const { ctx, setSelectedShell } = makeCtx(
      { shell_id: 21338, shell_slot: 2, hit_flags: 0xd101 },
      noIds,
    )
    autoSelectReplayShell(ctx as never)
    // 精确匹配不可用 → 回退首个 HE 类（下标 1），不得选 AP（下标 0）
    expect(setSelectedShell.mock.calls[0][0]).toBe(noIds[1])
  })
})