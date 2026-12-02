import { describe, expect, it } from 'vitest'
import type { AgentConsumableEvent, AgentModuleDamageEvent } from '../../api/agent-facets/playbackTypes.js'
import { moduleCrewStatesAt } from '../../utils/battlePlaybackLoadoutV2.js'
import { trackStateTimeline } from './trackStateTimeline.js'

const hit = (clock: number, code = 34): AgentModuleDamageEvent =>
  ({ clock, victim_eid: 1, component_code: code, component: '', state: 'critical', state_code: 2 })
const timer = (clock: number, left: number, code = 34) =>
  ({ vehicle_eid: 1, component_code: code, clock, remaining_s: left, progress_pct: 40 })
const kit = (clock: number, eid = 1): AgentConsumableEvent =>
  ({ clock, eid, logical_item_id: 'REPAIR_KIT', wire_code: 13, state: 2, state_name: 'ACTIVATED', body_clock: 0, param: 0 })
const compact = (timeline: ReturnType<typeof trackStateTimeline>) =>
  timeline.map(({ component, timeSec, state }) => [component, timeSec, state])

describe('track recovery rounds', () => {
  it('uses the latest per-side remaining time and applies Enhanced Tracks to the result', () => {
    const data = {
      module_damage_events: [hit(10, 34), hit(10, 35)],
      track_repair_progress: [timer(11, 8), timer(12, 4), timer(11, 1, 35)],
    }
    const normal = trackStateTimeline(1, [113], [], data)
    expect(compact(normal).filter(row => row[2] === 'DAMAGED_DEGRADED')).toEqual([
      ['LEFT_TRACK', 16, 'DAMAGED_DEGRADED'],
      ['RIGHT_TRACK', 12, 'DAMAGED_DEGRADED'],
    ])
    expect(compact(trackStateTimeline(1, [112], [], data)).filter(row => row[2] === null)).toEqual([
      ['LEFT_TRACK', 16, null],
      ['RIGHT_TRACK', 12, null],
    ])
  })

  it('honors the recorded completion over the timer, with a kit able to clear immediately', () => {
    const data = {
      module_damage_events: [hit(10)],
      track_repair_progress: [timer(11, 1)],
      track_repair_events: [{ vehicle_eid: 1, component_code: 34, broken_at: 10, clock: 14 }],
    }
    const normal = trackStateTimeline(1, [], [], data)
    expect(compact(normal).filter(row => row[2] !== 'CRITICAL_DISABLED')).toEqual([
      ['LEFT_TRACK', 14, 'DAMAGED_DEGRADED'],
    ])
    const manual = trackStateTimeline(1, [], [], { ...data, track_repair_events: [], consumables: [kit(11.5), kit(11, 2)] })
    expect(moduleCrewStatesAt(manual, 11.5)).toEqual([])
    const lateKit = trackStateTimeline(1, [], [], { ...data, track_repair_events: [], consumables: [kit(16)] })
    expect(moduleCrewStatesAt(lateKit, 13)).toContainEqual(expect.objectContaining({ state: 'DAMAGED_DEGRADED' }))
    expect(moduleCrewStatesAt(lateKit, 16)).toEqual([])
  })

  it('keeps a confirmed break without a repair clock and can start from a recorded countdown', () => {
    for (const equipment of [undefined, [], [112], [113]]) {
      const unknown = trackStateTimeline(1, equipment, [], { module_damage_events: [hit(10)] })
      expect(moduleCrewStatesAt(unknown, 19)).toContainEqual(expect.objectContaining({ state: 'CRITICAL_DISABLED' }))
      expect(moduleCrewStatesAt(unknown, 20, 19.5)).toEqual([])
    }
    const progress = trackStateTimeline(1, [113], [], { track_repair_progress: [timer(12, 4)] })
    expect(compact(progress)).toEqual([
      ['LEFT_TRACK', 12, 'CRITICAL_DISABLED'],
      ['LEFT_TRACK', 16, 'DAMAGED_DEGRADED'],
    ])
    expect(progress.at(-1)?.observedFrom).toBe(12)
  })
})
