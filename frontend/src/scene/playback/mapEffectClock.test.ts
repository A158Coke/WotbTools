import { expect, it } from 'vitest'
import { battleEffectTime, mapBattleStart } from './mapEffectClock.js'

it('recomputes map effects from the raw battle clock when seeking in either direction', () => {
  expect(battleEffectTime(46, 30)).toBe(16)
  expect(battleEffectTime(29, 30)).toBe(-1)
  expect(battleEffectTime(30, 30)).toBe(0)
})

it('leaves battle-start effects hidden without an authoritative anchor', () => {
  expect(battleEffectTime(200, undefined)).toBe(-1)
  expect(battleEffectTime(200, null)).toBe(-1)
  expect(battleEffectTime(200, NaN)).toBe(-1)
  expect(battleEffectTime(13, 0)).toBe(13)
})

it('uses the actual battle period even when pre-battle and result times are present', () => {
  expect(mapBattleStart([{ period: 2, clock: 3 }, { period: 3, clock: 30 }, { period: 4, clock: 90 }])).toBe(30)
  expect(mapBattleStart([{ period: 4, clock: 90 }])).toBeUndefined()
  expect(mapBattleStart([{ period: 3, clock: NaN }])).toBeUndefined()
})
