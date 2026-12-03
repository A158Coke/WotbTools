import type {
  ConsumableRuntimeResult,
  ConsumableTransition,
  ModuleCrewResult,
  ModuleCrewTransition,
} from '../types/playback-v2.js'
import { componentFromDamageToken } from './shotComponentDamage.js'
import type { AgentModuleCrewState } from '../api/agent-facets/playbackTypes.js'

const MODULE_COMPONENTS = new Set([
  'ENGINE', 'AMMO_RACK', 'FUEL_TANK', 'RIGHT_TRACK', 'LEFT_TRACK', 'GUN', 'TURRET_ROTATOR',
  'OBSERVATION_DEVICE', 'COMMANDER', 'DRIVER', 'GUNNER', 'LOADER', 'RADIOMAN', 'RADIO',
])

export function moduleCrewTransitionOf(event: AgentModuleCrewState, timeSec: number): ModuleCrewTransition | null {
  if (!Number.isFinite(timeSec)) return null
  // component_code is the authoritative wire token; the serialized name is only a fallback
  // for tokens the proven map leaves open (e.g. 42) or artifacts without a code.
  const component = componentFromDamageToken(event.component_code) ?? String(event.component ?? '').toUpperCase()
  if (!MODULE_COMPONENTS.has(component)) return null
  let state: string | null
  const wireState = component === 'FUEL_TANK' && event.state_code === 8
    ? 'FUEL_TANK_IGNITION'
    : String(event.state ?? '').toUpperCase()
  switch (wireState) {
    case 'FULL_REPAIRED_CLEAR':
    case 'CREW_HEALED': state = null; break
    case 'FUEL_TANK_IGNITION':
    case 'AUTO_REPAIRED_TO_DAMAGED':
    case 'DAMAGED_DEGRADED': state = 'DAMAGED_DEGRADED'; break
    case 'CRITICAL_DISABLED': state = 'CRITICAL_DISABLED'; break
    case 'CREW_SHELL_SHOCKED': state = 'CREW_SHELL_SHOCKED'; break
    default: return null
  }
  return { timeSec, component, state, recorderVisible: true, confidence: 'HIGH' }
}
export function consumableRuntimeSlotsAt(
  transitions: readonly ConsumableTransition[] | null | undefined,
  t: number,
): Map<number, ConsumableRuntimeResult> {
  const states = new Map<number, ConsumableRuntimeResult>()
  for (const tr of transitions || []) {
    if (!tr || !Number.isFinite(tr.timeSec) || tr.timeSec > t + 1e-6) continue
    if (tr.invalidation === true) {
      states.clear()
      continue
    }
    if (tr.consumableSlot === null || tr.consumableSlot === undefined
      || typeof tr.state !== 'string') continue
    states.set(tr.consumableSlot, {
      state: tr.state,
      logicalItemId: tr.logicalItemId ?? null,
      wireCode: tr.wireCode ?? null,
    })
  }
  return states
}

export type ObservedModuleCrewTransition = ModuleCrewTransition & {
  observedFrom?: number
  weakerHit?: boolean
}

export function moduleCrewStatesAt(
  transitions: readonly ObservedModuleCrewTransition[] | null | undefined,
  t: number,
  from = -Infinity,
): ModuleCrewResult[] {
  if (!Array.isArray(transitions)) return []
  const byComponent = new Map<string, ModuleCrewResult>()
  for (const tr of transitions) {
    if (!tr || !Number.isFinite(tr.timeSec) || tr.timeSec < from - 1e-6 || tr.timeSec > t + 1e-6) continue
    if (!tr.component || (tr.observedFrom !== undefined && tr.observedFrom < from - 1e-6)) continue
    const current = byComponent.get(tr.component)?.state
    if (tr.weakerHit && (current === 'CRITICAL_DISABLED' || current === 'CREW_CRITICAL')) continue
    if (tr.state == null) {
      byComponent.delete(tr.component)
      continue
    }
    byComponent.set(tr.component, {
      component: tr.component,
      state: tr.state,
      recorderVisible: tr.recorderVisible,
      confidence: tr.confidence ?? 'UNKNOWN',
    })
  }
  return [...byComponent.values()].sort((a, b) => a.component.localeCompare(b.component))
}
