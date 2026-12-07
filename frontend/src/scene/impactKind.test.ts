import { describe, expect, it } from 'vitest'
import { impactKind } from './impactKind.js'

describe('impactKind — method8 result 兜底分型（11.22.0 客户端枚举）', () => {
  it('非作者：3 与 4（moduleDamageHit）都属穿透/伤害族', () => {
    expect(impactKind({ target_eid: 1, game_hit_result: 3 })).toBe('pen')
    expect(impactKind({ target_eid: 1, game_hit_result: 4 })).toBe('pen')
  })

  it('非作者：1/2 未击穿族；0/255 未分型（fail-closed）', () => {
    expect(impactKind({ target_eid: 1, game_hit_result: 1 })).toBe('nonpen')
    expect(impactKind({ target_eid: 1, game_hit_result: 2 })).toBe('nonpen')
    expect(impactKind({ target_eid: 1, game_hit_result: 0 })).toBeNull()
    expect(impactKind({ target_eid: 1, game_hit_result: 255 })).toBeNull()
  })

  it('作者：hit_flags 优先；缺位图时 result=4 兜底为穿透', () => {
    expect(impactKind({ target_eid: 1, is_author: true, hit_flags: 0x0008 })).toBe('ricochet')
    expect(impactKind({ target_eid: 1, is_author: true, hit_flags: 0x0100 })).toBe('pen')
    expect(impactKind({ target_eid: 1, is_author: true, hit_flags: 0, game_hit_result: 4 })).toBe('pen')
  })

  it('无目标恒为 null', () => {
    expect(impactKind({ game_hit_result: 4 })).toBeNull()
  })
})
