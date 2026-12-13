import { describe, expect, it } from 'vitest'
import { equalizerEligible } from './equalizer.js'

describe('equalizerEligible', () => {
  it('treats tier X as participating without bonuses', () => {
    expect(equalizerEligible({ tier: 10 })).toBe(true)
    expect(equalizerEligible({ tier: 10, equalizer: null })).toBe(true)
  })

  it('requires coefficients below tier X', () => {
    expect(equalizerEligible({ tier: 9 })).toBe(false)
    expect(equalizerEligible({ tier: 9, equalizer: null })).toBe(false)
    expect(equalizerEligible({ tier: 9, equalizer: { armor: 1.1 } })).toBe(true)
  })

  it('rejects missing tank data', () => {
    expect(equalizerEligible(null)).toBe(false)
    expect(equalizerEligible(undefined)).toBe(false)
  })
})
