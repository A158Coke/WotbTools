import type {
  AgentConsumableEvent, AgentModuleDamageEvent, AgentModuleRepairEvent, AgentModuleRepairProgress,
} from '../../api/agent-facets/playbackTypes.js'
import type { ModuleCrewTransition } from '../../types/playback-v2.js'
import type { ObservedModuleCrewTransition } from '../../utils/battlePlaybackLoadoutV2.js'
import { componentFromDamageToken, damageFromComponentToken, isCrewComponent } from '../../utils/shotComponentDamage.js'
import { consumableItemId, consumableStateName } from '../../replay-local/playback/itemCodes.js'

const DISABLED = 'CRITICAL_DISABLED'
const DAMAGED = 'DAMAGED_DEGRADED'

interface ComponentEvent {
  clock: number
  state: string | null
  weakerHit?: boolean
  remaining?: number
}

export function componentStateTimeline(
  eid: number,
  reported: readonly ModuleCrewTransition[],
  data: {
    module_damage_events?: readonly AgentModuleDamageEvent[] | null
    module_repair_events?: readonly AgentModuleRepairEvent[] | null
    module_repair_progress?: readonly AgentModuleRepairProgress[] | null
    track_repair_events?: readonly AgentModuleRepairEvent[] | null
    track_repair_progress?: readonly AgentModuleRepairProgress[] | null
    consumables?: readonly AgentConsumableEvent[] | null
  },
): ObservedModuleCrewTransition[] {
  const eventsByComponent = new Map<string, ComponentEvent[]>()
  const record = (component: string, event: ComponentEvent) => {
    if (!Number.isFinite(event.clock)) return
    const events = eventsByComponent.get(component) ?? []
    events.push(event)
    eventsByComponent.set(component, events)
  }

  for (const event of data.module_damage_events ?? []) {
    if (event.victim_eid !== eid || (event.state !== 'critical' && event.state !== 'damaged')) continue
    const damage = damageFromComponentToken(event.component_code, event.state === 'critical')
    if (!damage) continue
    record(damage.component, {
      clock: event.clock,
      state: damage.state === 'MODULE_CRITICAL' ? DISABLED : damage.state,
      weakerHit: event.state === 'damaged',
    })
  }
  for (const sample of data.module_repair_progress ?? data.track_repair_progress ?? []) {
    const component = componentFromDamageToken(sample.component_code)
    if (sample.vehicle_eid !== eid || !component || isCrewComponent(component)
      || !Number.isFinite(sample.remaining_s) || sample.remaining_s < 0) continue
    record(component, { clock: sample.clock, state: DISABLED, remaining: sample.remaining_s })
  }
  for (const repair of data.module_repair_events ?? data.track_repair_events ?? []) {
    const component = componentFromDamageToken(repair.component_code)
    if (repair.vehicle_eid !== eid || !component || isCrewComponent(component) || !(repair.broken_at < repair.clock)) continue
    record(component, { clock: repair.broken_at, state: DISABLED })
    record(component, { clock: repair.clock, state: repair.state === 'full_repaired_clear' ? null : DAMAGED })
  }
  // The explicit state payload wins over a same-tick hit, progress sample or compact property update.
  for (const item of reported) record(item.component, { clock: item.timeSec, state: item.state ?? null })

  const consumables = (data.consumables ?? [])
    .filter(item => item.eid === eid && Number.isFinite(item.clock))
    .map(item => ({
      clock: item.clock,
      state: item.state_name ?? consumableStateName(item.state),
      itemId: item.logical_item_id ?? consumableItemId(item.wire_code),
    }))
    .filter(item => item.state === 'ACTIVATED')
  const result: ObservedModuleCrewTransition[] = []
  for (const [component, events] of eventsByComponent) {
    const relevantKit = isCrewComponent(component) ? 'FIRST_AID_KIT' : 'REPAIR_KIT'
    const clearTimes = new Set(consumables.filter(item => item.itemId === relevantKit
      || item.itemId === 'MULTI_PURPOSE_RESTORATION_PACK').map(item => item.clock))
    for (const clock of clearTimes) events.push({ clock, state: null })
    events.sort((a, b) => a.clock - b.clock)

    let disabledAt: number | null = null
    let countdown: { from: number, endsAt: number } | null = null
    const add = (timeSec: number, state: string | null, observedFrom?: number, weakerHit?: boolean) => {
      result.push({ component, timeSec, state, confidence: observedFrom === undefined ? 'HIGH' : 'MEDIUM', recorderVisible: true, observedFrom, weakerHit })
    }
    const addCountdownBefore = (boundary: number) => {
      // A countdown provides an endpoint for the disabled display. The post-repair
      // damage level requires a state packet of its own.
      if (countdown !== null && countdown.endsAt < boundary) add(countdown.endsAt, null, countdown.from)
    }

    for (const event of events) {
      if (event.state === DISABLED || event.state === 'CREW_CRITICAL') {
        if (event.remaining !== undefined) {
          disabledAt ??= event.clock
          countdown = { from: event.clock, endsAt: event.clock + event.remaining }
        } else if (event.clock !== disabledAt) {
          addCountdownBefore(event.clock)
          disabledAt = event.clock
          countdown = null
        }
      } else {
        if (event.weakerHit) {
          // Sample-time gating preserves a later hit across a visibility or respawn boundary.
          add(event.clock, event.state, undefined, true)
          continue
        }
        if (clearTimes.has(event.clock)) addCountdownBefore(event.clock)
        disabledAt = null
        countdown = null
      }
      add(event.clock, event.state)
    }
    addCountdownBefore(Infinity)
  }
  return result.sort((a, b) => a.timeSec - b.timeSec)
}
