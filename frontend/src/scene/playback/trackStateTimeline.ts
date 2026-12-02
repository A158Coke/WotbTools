import type {
  AgentConsumableEvent, AgentModuleDamageEvent, AgentTrackRepairEvent, AgentTrackRepairProgress,
} from '../../api/agent-facets/playbackTypes.js'
import type { ModuleCrewTransition } from '../../types/playback-v2.js'
import { componentFromDamageToken } from '../../utils/shotComponentDamage.js'

export type TrackStateTransition = ModuleCrewTransition & { observedFrom?: number }

const ENHANCED_TRACKS = 112
const DISABLED = 'CRITICAL_DISABLED'
const DAMAGED = 'DAMAGED_DEGRADED'

interface TrackEvent {
  clock: number
  state: string | null
  hit?: boolean
  remaining?: number
}

export function trackStateTimeline(
  eid: number,
  equipment: unknown,
  reported: readonly ModuleCrewTransition[],
  data: {
    module_damage_events?: readonly AgentModuleDamageEvent[] | null
    track_repair_events?: readonly AgentTrackRepairEvent[] | null
    track_repair_progress?: readonly AgentTrackRepairProgress[] | null
    consumables?: readonly AgentConsumableEvent[] | null
  },
): TrackStateTransition[] {
  // The recorded loadout only selects the post-repair state. The clock comes from replay telemetry.
  const autoState = Array.isArray(equipment) && equipment.includes(ENHANCED_TRACKS) ? null : DAMAGED
  const repairs = (data.consumables ?? []).filter(item => item.eid === eid && item.state_name === 'ACTIVATED'
    && (item.logical_item_id === 'REPAIR_KIT' || item.logical_item_id === 'MULTI_PURPOSE_RESTORATION_PACK'))
  const manualRepairTimes = new Set(repairs.map(item => item.clock))
  const result: TrackStateTransition[] = []

  for (const code of [34, 35]) {
    const component = componentFromDamageToken(code)!
    const events: TrackEvent[] = []
    for (const event of data.module_damage_events ?? []) {
      if (event.victim_eid !== eid || event.component_code !== code) continue
      if (event.state === 'critical' || event.state === 'damaged') {
        events.push({ clock: event.clock, state: event.state === 'critical' ? DISABLED : DAMAGED, hit: true })
      }
    }
    for (const repair of data.track_repair_progress ?? []) {
      if (repair.vehicle_eid === eid && repair.component_code === code
        && Number.isFinite(repair.remaining_s) && repair.remaining_s >= 0) {
        events.push({ clock: repair.clock, state: DISABLED, remaining: repair.remaining_s })
      }
    }
    // Same-tick completion and explicit state reports take priority over hit/progress evidence.
    for (const repair of data.track_repair_events ?? []) {
      if (repair.vehicle_eid === eid && repair.component_code === code && repair.broken_at < repair.clock) {
        events.push({ clock: repair.broken_at, state: DISABLED }, { clock: repair.clock, state: autoState })
      }
    }
    for (const transition of reported) {
      if (transition.component === component) events.push({ clock: transition.timeSec, state: transition.state ?? null })
    }
    if (!events.length) continue
    for (const repair of repairs) events.push({ clock: repair.clock, state: null })
    events.sort((a, b) => a.clock - b.clock)

    let brokenAt: number | null = null
    let countdown: { from: number, endsAt: number } | null = null
    const add = (timeSec: number, state: string | null, observedFrom?: number) => {
      result.push({ component, timeSec, state, confidence: observedFrom === undefined ? 'HIGH' : 'MEDIUM', recorderVisible: true, observedFrom })
    }
    for (const event of events) {
      if (!Number.isFinite(event.clock)) continue
      if (event.state === DISABLED) {
        if (event.remaining !== undefined) {
          brokenAt ??= event.clock
          add(event.clock, DISABLED)
          countdown = { from: event.clock, endsAt: event.clock + event.remaining }
          continue
        }
        if (event.clock === brokenAt) continue
        if (countdown !== null && countdown.endsAt < event.clock) {
          add(countdown.endsAt, autoState, countdown.from)
        }
        brokenAt = event.clock
        countdown = null
      } else {
        // A lesser hit can coexist with a disabled track and cannot end the repair.
        if (event.hit && brokenAt !== null) continue
        // A kit used after the recorded countdown has elapsed can clear the yellow state.
        if (manualRepairTimes.has(event.clock) && countdown !== null && countdown.endsAt < event.clock) {
          add(countdown.endsAt, autoState, countdown.from)
        }
        brokenAt = null
        countdown = null
      }
      add(event.clock, event.state)
    }
    if (countdown !== null) add(countdown.endsAt, autoState, countdown.from)
  }
  return result
}
