import { describe, expect, it } from 'vitest'
import { gunRecoilAt, gunRecoilProfile, shotTimesByVehicle } from './gunRecoil.js'
import { mountedGunEffect, muzzlePoint } from './gunEffectAssets.js'
import type { AgentPlaybackShot } from '../../api/agent-facets/playbackTypes.js'

const profile = gunRecoilProfile([.336568, .1, .8])
describe('client-authored replay gun', () => {
  it('reaches the authored travel, then returns on the separate forward duration', () => {
    expect(gunRecoilAt(profile, [1], .99)).toBe(0)
    expect(gunRecoilAt(profile, [1], 1)).toBe(0)
    expect(gunRecoilAt(profile, [1], 1.05)).toBeCloseTo(.336568 * Math.SQRT1_2)
    expect(gunRecoilAt(profile, [1], 1.1)).toBeCloseTo(.336568)
    expect(gunRecoilAt(profile, [1], 1.5)).toBeCloseTo(.336568 * Math.SQRT1_2)
    expect(gunRecoilAt(profile, [1], 1.9)).toBeCloseTo(0)
    expect(gunRecoilAt(profile, [1], 2)).toBe(0)
  })

  it('samples seek, rapid fire and respawn by shot time without accumulating offset', () => {
    const times = [1, 1.2]
    expect(gunRecoilAt(profile, times, 1.2)).toBe(0)
    expect(gunRecoilAt(profile, times, 1.3)).toBeCloseTo(.336568)
    expect(gunRecoilAt(profile, times, 1.1)).toBeCloseTo(.336568)
    expect(gunRecoilAt(profile, times, 1.3, 1.21)).toBe(0)
    expect(gunRecoilAt(gunRecoilProfile([.3, 0, 1]), times, 1.3)).toBe(0)
    const shots = [{ shooter_eid: 2, t_fire: 5 }, { shooter_eid: 1, t_fire: 3 },
      { shooter_eid: 2, t_fire: 2 }] as AgentPlaybackShot[]
    expect(shotTimesByVehicle(shots)).toEqual(new Map([[2, [2, 5]], [1, [3]]]))
  })

  it('uses both visible module identities to distinguish the brake variant', () => {
    const index = { schema: 1 as const, vehicles: { 100: { guns: { '2:10': 'base', '3:10': 'brake' } } },
      effects: { base: { effect: 'main.glb' }, brake: { effect: 'main-mb.glb' } } }
    expect(mountedGunEffect(index, 100, 2, 10)).toBe('main.glb')
    expect(mountedGunEffect(index, 100, 3, 10)).toBe('main-mb.glb')
    expect(mountedGunEffect(index, 100, null, 10)).toBeUndefined()
    expect(mountedGunEffect(index, 100, 9, 10)).toBeUndefined()
    const custom = { schema: 1 as const, vehicles: { 100: { guns: { '2:10': 'custom' } } },
      effects: { custom: { customDefaultEffect: 'small.glb' } } }
    expect(mountedGunEffect(custom, 100, 2, 10)).toBe('small.glb')
    const both = { schema: 1 as const, vehicles: { 100: { guns: { '2:10': 'both' } } },
      effects: { both: { effect: 'main.glb', customDefaultEffect: 'small.glb' } } }
    expect(mountedGunEffect(both, 100, 2, 10)).toBe('main.glb')
    expect(muzzlePoint([0, 7.4, 1.9])).toEqual([0, 7.4, 1.9])
    expect(muzzlePoint([0, 7.4, NaN])).toBeUndefined()
  })
})
