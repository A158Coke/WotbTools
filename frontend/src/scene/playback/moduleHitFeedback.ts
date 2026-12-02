import type { AgentConsumableEvent, AgentModuleDamageEvent, AgentTrackRepairEvent } from '../../api/agent-facets/playbackTypes.js'
import type { ModuleCrewTransition } from '../../types/playback-v2.js'
import { damageFromComponentToken, trackSide, type VehicleDamageState } from '../../utils/shotComponentDamage.js'

// This is a presentation window for a confirmed hit. It does not encode a repair time.
const HIT_FEEDBACK_SECONDS = 3

export interface ModuleHitFeedback extends VehicleDamageState {
  clock: number
  showUntil: number
}

export function collectModuleHitFeedback(
  events: readonly AgentModuleDamageEvent[] | null | undefined,
  consumables: readonly AgentConsumableEvent[] | null | undefined,
  trackRepairs?: readonly AgentTrackRepairEvent[] | null,
) {
  const repairsByEid = new Map<number, AgentConsumableEvent[]>()
  for (const item of consumables ?? []) {
    if (item.state_name !== 'ACTIVATED' || !Number.isFinite(item.clock)) continue
    if (item.logical_item_id !== 'REPAIR_KIT' && item.logical_item_id !== 'FIRST_AID_KIT'
      && item.logical_item_id !== 'MULTI_PURPOSE_RESTORATION_PACK') continue
    const repairs = repairsByEid.get(item.eid) ?? []
    repairs.push(item)
    repairsByEid.set(item.eid, repairs)
  }

  const repairByFailure = new Map<string, number>()
  for (const repair of trackRepairs ?? []) {
    if (!Number.isFinite(repair.clock) || !(repair.clock > repair.broken_at)) continue
    const key = `${repair.vehicle_eid}/${repair.component_code}/${repair.broken_at}`
    repairByFailure.set(key, Math.min(repair.clock, repairByFailure.get(key) ?? Infinity))
  }

  const byEid = new Map<number, ModuleHitFeedback[]>()
  for (const event of events ?? []) {
    if (!Number.isFinite(event.clock) || (event.state !== 'damaged' && event.state !== 'critical')) continue
    const severe = event.state === 'critical'
    const damage = damageFromComponentToken(event.component_code, severe)
    if (!damage) continue
    const crew = damage.state === 'CREW_INJURED' || damage.state === 'CREW_CRITICAL'
    const state = severe && trackSide(damage.component) !== null ? 'CRITICAL_DISABLED' : damage.state
    const typeOfRepair = crew ? 'FIRST_AID_KIT' : 'REPAIR_KIT'
    const autoRepairedAt = state === 'CRITICAL_DISABLED'
      ? repairByFailure.get(`${event.victim_eid}/${event.component_code}/${event.clock}`)
      : undefined
    let showUntil = autoRepairedAt ?? event.clock + HIT_FEEDBACK_SECONDS
    for (const repair of repairsByEid.get(event.victim_eid) ?? []) {
      if (repair.clock < event.clock || repair.clock >= showUntil) continue
      if (repair.logical_item_id === typeOfRepair || repair.logical_item_id === 'MULTI_PURPOSE_RESTORATION_PACK') {
        showUntil = repair.clock
      }
    }
    if (showUntil <= event.clock) continue
    const hits = byEid.get(event.victim_eid) ?? []
    hits.push({ component: damage.component, state, source: 'hit', clock: event.clock, showUntil })
    byEid.set(event.victim_eid, hits)
  }
  for (const hits of byEid.values()) hits.sort((a, b) => b.clock - a.clock)
  return byEid
}

export function withModuleHitFeedback(
  states: readonly VehicleDamageState[],
  hits: readonly ModuleHitFeedback[] | undefined,
  timeline: readonly ModuleCrewTransition[] | undefined,
  t: number,
  spanStart: number,
): readonly VehicleDamageState[] {
  if (!hits?.length) return states
  const byComponent = new Map(states.map(state => [state.component, state]))
  for (const hit of hits) {
    if (hit.clock > t || hit.clock < spanStart || hit.showUntil <= t || byComponent.has(hit.component)) continue
    if (timeline?.some(event => event.component === hit.component && event.timeSec >= hit.clock && event.timeSec <= t)) continue
    byComponent.set(hit.component, hit)
  }
  return [...byComponent.values()]
}
