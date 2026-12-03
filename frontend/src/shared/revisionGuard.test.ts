import { describe, expect, it } from 'vitest'
import { createRevisionGuard } from './revisionGuard.js'

describe('revisionGuard', () => {
  it('claim 推进全局序号并让旧 token 失效', () => {
    const guard = createRevisionGuard()
    const first = guard.claim('a')
    expect(guard.holds('a', first)).toBe(true)
    const second = guard.claim('a')
    expect(guard.holds('a', first)).toBe(false)
    expect(guard.holds('a', second)).toBe(true)
    // 不同实体互不影响
    const other = guard.claim('b')
    expect(guard.holds('b', other)).toBe(true)
    expect(guard.holds('a', second)).toBe(true)
  })

  it('sequence/advancedSince 反映请求期间是否有实体级写入落地', () => {
    const guard = createRevisionGuard()
    const before = guard.sequence()
    const token = guard.claim('a')
    expect(guard.advancedSince('a', before)).toBe(true)
    expect(guard.advancedSince('b', before)).toBe(false)
    // 认领前的快照相对自身不算"之后"
    expect(guard.holds('a', token)).toBe(true)
    const afterB = guard.sequence()
    expect(guard.advancedSince('a', afterB)).toBe(false)
  })

  it('未认领过的实体：holds 对任意正 token 为 false，advancedSince 为 false', () => {
    const guard = createRevisionGuard()
    expect(guard.holds('missing', 1)).toBe(false)
    expect(guard.advancedSince('missing', 0)).toBe(false)
  })
})
