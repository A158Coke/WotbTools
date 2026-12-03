import { describe, expect, it } from 'vitest'
import type { AgentConsumableEvent, AgentModuleDamageEvent } from '../../api/agent-facets/playbackTypes.js'
import { moduleCrewStatesAt, moduleCrewTransitionOf } from '../../utils/battlePlaybackLoadoutV2.js'
import { componentStateTimeline } from './componentStateTimeline.js'

const hit = (clock: number, code: number, state: AgentModuleDamageEvent['state'] = 'critical'): AgentModuleDamageEvent =>
  ({ clock, victim_eid: 1, component_code: code, component: '', state, state_code: 2 })
const timer = (clock: number, left: number, code: number) =>
  ({ vehicle_eid: 1, component_code: code, clock, remaining_s: left, progress_pct: 40 })
const kit = (clock: number, item: string, eid = 1): AgentConsumableEvent =>
  ({ clock, eid, logical_item_id: item, wire_code: 0, state: 2, state_name: 'ACTIVATED', body_clock: 0, param: 0 })
const statesAt = (timeline: ReturnType<typeof componentStateTimeline>, time: number, from?: number) =>
  moduleCrewStatesAt(timeline, time, from)
    .map(item => [item.component, item.state])

describe('recorded module and crew states', () => {
  it('keeps all confirmed hits within the observation and applies the correct consumable category', () => {
    const timeline = componentStateTimeline(1, [], {
      module_damage_events: [
        hit(10, 32, 'damaged'), hit(10, 39, 'damaged'), hit(10, 42), hit(10, 36, 'no_change'),
        hit(10, 43), hit(14, 43, 'damaged'),
      ],
      consumables: [kit(12, 'REPAIR_KIT', 2), kit(16, 'REPAIR_KIT'), kit(20, 'FIRST_AID_KIT')],
    })
    expect(statesAt(timeline, 15)).toEqual([
      ['AMMO_RACK', 'DAMAGED_DEGRADED'], ['COMMANDER', 'CREW_INJURED'], ['LOADER', 'CREW_CRITICAL'],
    ])
    expect(statesAt(timeline, 16)).toEqual([['COMMANDER', 'CREW_INJURED'], ['LOADER', 'CREW_CRITICAL']])
    expect(statesAt(timeline, 20)).toEqual([])
    expect(statesAt(timeline, 15, 13)).toEqual([['LOADER', 'CREW_INJURED']])
  })

  it('prefers an explicit module completion and accepts legacy track evidence', () => {
    const timeline = componentStateTimeline(1, [], {
      module_damage_events: [hit(10, 38), hit(11, 35)],
      module_repair_progress: [timer(11, 1, 38)],
      track_repair_events: [{ vehicle_eid: 1, component_code: 35, broken_at: 11, clock: 16 }],
    })
    const observed = componentStateTimeline(1, [], {
      module_damage_events: [hit(10, 38), hit(11, 35)],
      module_repair_events: [{ vehicle_eid: 1, component_code: 38, broken_at: 10, clock: 15, state: 'auto_repaired_to_damaged' }],
      module_repair_progress: [timer(11, 1, 38)],
    })
    expect(statesAt(observed, 14)).toContainEqual(['OBSERVATION_DEVICE', 'CRITICAL_DISABLED'])
    expect(statesAt(observed, 15)).toContainEqual(['OBSERVATION_DEVICE', 'DAMAGED_DEGRADED'])
    expect(statesAt(timeline, 16)).toEqual([['LEFT_TRACK', 'DAMAGED_DEGRADED']])
  })

  it('uses recorded remaining time for any mechanical module without guessing its recovered severity', () => {
    const timeline = componentStateTimeline(1, [], {
      module_damage_events: [hit(10, 31), hit(10, 37), hit(11, 34), hit(17, 37, 'damaged')],
      module_repair_progress: [timer(11, 2, 31), timer(12, 1, 37), timer(12.5, 3.5, 37)],
    })
    expect(statesAt(timeline, 12)).toContainEqual(['ENGINE', 'CRITICAL_DISABLED'])
    expect(statesAt(timeline, 13)).toEqual([
      ['RIGHT_TRACK', 'CRITICAL_DISABLED'], ['TURRET_ROTATOR', 'CRITICAL_DISABLED'],
    ])
    expect(statesAt(timeline, 16)).toEqual([['RIGHT_TRACK', 'CRITICAL_DISABLED']])
    expect(statesAt(timeline, 17)).toContainEqual(['TURRET_ROTATOR', 'DAMAGED_DEGRADED'])
    expect(statesAt(timeline, 16, 14)).toEqual([])
  })

  it('preserves explicit server-side state changes and treatment at their recorded time', () => {
    const timeline = componentStateTimeline(1, [
      { timeSec: 10, component: 'ENGINE', state: 'CRITICAL_DISABLED', recorderVisible: true, confidence: 'HIGH' },
      { timeSec: 19, component: 'ENGINE', state: null, recorderVisible: true, confidence: 'HIGH' },
    ], {
      module_damage_events: [hit(10, 39, 'damaged')],
      module_repair_progress: [timer(12, 2, 31)],
      consumables: [kit(18, 'FIRST_AID_KIT')],
    })
    expect(statesAt(timeline, 18)).toEqual([['ENGINE', 'CRITICAL_DISABLED']])
    expect(statesAt(timeline, 19)).toEqual([])
  })
  it('normalizes numeric-only consumable fields before clearing damage', () => {
    const timeline = componentStateTimeline(1, [], {
      module_damage_events: [hit(10, 31), hit(10, 39, 'damaged')],
      consumables: [
        { clock: 12, eid: 1, wire_code: 0x0d, state: 2, body_clock: 0, param: 0 },
        { clock: 12, eid: 1, wire_code: 0x0c, state: 2, body_clock: 0, param: 0 },
      ],
    })
    expect(statesAt(timeline, 11)).toContainEqual(['ENGINE', 'CRITICAL_DISABLED'])
    expect(statesAt(timeline, 11)).toContainEqual(['COMMANDER', 'CREW_INJURED'])
    expect(statesAt(timeline, 12)).toEqual([])
  })
  it('keeps the observed fuel fire state scoped to the fuel tank for older artifacts', () => {
    const old = { clock: 10, vehicle_eid: 1, component_code: 33, component: 'fuel_tank', state_code: 8, state: 'unknown', related_eid: 2 }
    expect(moduleCrewTransitionOf(old, 10)).toMatchObject({ component: 'FUEL_TANK', state: 'DAMAGED_DEGRADED' })
    expect(moduleCrewTransitionOf({ ...old, component_code: 31 }, 10)).toBeNull()
  })

})
