import { describe, expect, it } from 'vitest'
import { newIdempotencyKey } from './idempotencyKey'

describe('newIdempotencyKey', () => {
  it('生成符合契约模式的键', () => {
    expect(newIdempotencyKey()).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
  })

  it('每次调用不同', () => {
    expect(newIdempotencyKey()).not.toBe(newIdempotencyKey())
  })
})