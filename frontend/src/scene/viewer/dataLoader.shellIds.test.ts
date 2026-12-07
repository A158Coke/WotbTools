// @vitest-environment happy-dom
// 回归（2026-12-06 第二轮复审）：`shell_id` → 弹表下标只能来自同一份加载结果。
// dataLoader 把选中配置的 shell_global_ids 逐项附到当前弹表对象上；长度
// 不一致 / 无 ID 表时必须全部置 null（消费方回退），不得把别的炮配置的 ID
// 套到当前弹表。

import { describe, expect, it } from 'vitest'
import { withShellGlobalIds } from './dataLoader.js'

const AP = { type: 'ap', penetration: 300, damage: 950 }
const HE = { type: 'he', penetration: 80, damage: 1390, explosion_radius: 5.05 }

describe('withShellGlobalIds · 弹表与 ID 表同源校验', () => {
  it('等长时按顺序附带 global_id，并给缺 caliber 的弹种补炮口径', () => {
    const out = withShellGlobalIds([AP, HE], [100, 200], 105)
    expect(out.map(s => s.global_id)).toEqual([100, 200])
    expect(out[0].caliber).toBe(105)
    expect(out[1].caliber).toBe(105)
    expect(out[0]).not.toBe(AP) // 不就地修改加载缓存里的对象
    expect(AP).not.toHaveProperty('global_id')
  })

  it('长度不一致时全部置 null（没有可靠映射）', () => {
    const out = withShellGlobalIds([AP, HE], [200], 105)
    expect(out.map(s => s.global_id)).toEqual([null, null])
  })

  it('无 ID 表时全部置 null，并清除对象上残留的旧 global_id', () => {
    const stale = [{ ...AP, global_id: 999 }, HE]
    const out = withShellGlobalIds(stale, null, null)
    expect(out.map(s => s.global_id)).toEqual([null, null])
    expect(out[0]).not.toBe(stale[0])
  })

  it('已有 caliber 的弹种不被炮口径覆盖', () => {
    const withCal = [{ ...AP, caliber: 90 }]
    const out = withShellGlobalIds(withCal, [100], 105)
    expect(out[0].caliber).toBe(90)
    expect(out[0].global_id).toBe(100)
  })
})