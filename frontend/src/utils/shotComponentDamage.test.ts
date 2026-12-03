import { describe, expect, it } from 'vitest'
import { shotComponentDamage } from './shotComponentDamage.js'

describe('authoritative component damage for a single shot', () => {
  it('shows module and crew damage even when the hull takes no damage', () => {
    const shot = { target_eid: 42, damage: 0, crit_modules: 0x102, destroyed_modules: 0x08 }
    expect(shotComponentDamage(shot)).toEqual([
      { component: 'AMMO_RACK', state: 'DAMAGED_DEGRADED' },
      { component: 'RIGHT_TRACK', state: 'MODULE_CRITICAL' },
      { component: 'COMMANDER', state: 'CREW_INJURED' },
    ])
  })

  it('distinguishes the client left and right track bits', () => {
    expect(shotComponentDamage({ target_eid: 42, crit_modules: 0x08, destroyed_modules: 0x10 })).toEqual([
      { component: 'RIGHT_TRACK', state: 'DAMAGED_DEGRADED' },
      { component: 'LEFT_TRACK', state: 'MODULE_CRITICAL' },
    ])
  })

  it('prefers a severe result for one component and skips unproven bit 11', () => {
    expect(shotComponentDamage({ target_eid: 42, crit_modules: 0xa00, destroyed_modules: 0x200 })).toEqual([
      { component: 'DRIVER', state: 'CREW_CRITICAL' },
    ])
  })

  it('does not render missing evidence, world hits, or hits against a wreck', () => {
    expect(shotComponentDamage({ target_eid: 42 })).toEqual([])
    expect(shotComponentDamage({ crit_modules: 0x02 })).toEqual([])
    expect(shotComponentDamage({ target_eid: 42, destroyed_modules: 0x08, quality: { target_dead: true } })).toEqual([])
  })
})
