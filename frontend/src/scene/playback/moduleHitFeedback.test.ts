import { describe, expect, it } from 'vitest'
import { collectModuleHitFeedback, withModuleHitFeedback } from './moduleHitFeedback.js'
import type { AgentConsumableEvent, AgentModuleDamageEvent } from '../../api/agent-facets/playbackTypes.js'

const event = (code: number, state: AgentModuleDamageEvent['state']): AgentModuleDamageEvent =>
  ({ clock: 10, victim_eid: 1, component_code: code, component: '', state_code: 0, state })
const recover = (item: string, clock: number, eid = 1): AgentConsumableEvent =>
  ({ clock, eid, wire_code: 0, state: 2, state_name: 'ACTIVATED', logical_item_id: item, body_clock: 0, param: 0 })

describe('recorded hit feedback in 3D playback', () => {
  it('uses confirmed module and crew hits and ends only the corresponding category on repair', () => {
    const hits = collectModuleHitFeedback(
      [event(32, 'damaged'), event(39, 'damaged'), event(36, 'no_change'), event(42, 'critical')],
      [recover('REPAIR_KIT', 10.1, 2), recover('REPAIR_KIT', 11), recover('FIRST_AID_KIT', 12)],
    ).get(1)
    expect(hits?.map(({ component, state, showUntil }) => [component, state, showUntil])).toEqual([
      ['AMMO_RACK', 'DAMAGED_DEGRADED', 11],
      ['COMMANDER', 'CREW_INJURED', 12],
    ])
    expect(withModuleHitFeedback([], hits, undefined, 10.5, 0)).toHaveLength(2)
    expect(withModuleHitFeedback([], hits, undefined, 11, 0).map(s => s.component)).toEqual(['COMMANDER'])
    expect(withModuleHitFeedback([], hits, undefined, 12, 0)).toEqual([])
  })

  it('stops at the visual timeout, a visibility gap or a persistent state transition', () => {
    const hits = collectModuleHitFeedback([event(34, 'critical')], []).get(1)
    expect(withModuleHitFeedback([], hits, undefined, 9.9, 0)).toEqual([])
    expect(withModuleHitFeedback([], hits, undefined, 10.5, 0)).toEqual([
      expect.objectContaining({ component: 'RIGHT_TRACK', state: 'CRITICAL_DISABLED', source: 'hit' }),
    ])
    expect(withModuleHitFeedback([], hits, undefined, 13, 0)).toEqual([])
    expect(withModuleHitFeedback([], hits, undefined, 12, 11)).toEqual([])
    const clear = [{ timeSec: 11, component: 'RIGHT_TRACK', state: null, recorderVisible: true, confidence: 'HIGH' as const }]
    expect(withModuleHitFeedback([], hits, clear, 12, 0)).toEqual([])
    const persistent = [{ component: 'RIGHT_TRACK', state: 'DAMAGED_DEGRADED' }]
    expect(withModuleHitFeedback(persistent, hits, undefined, 11, 0)).toEqual(persistent)
  })
})
