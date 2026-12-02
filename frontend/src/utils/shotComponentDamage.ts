export interface VehicleDamageState {
  component: string
  state: string
}

const COMPONENTS = [
  'ENGINE', 'AMMO_RACK', 'FUEL_TANK', 'LEFT_TRACK', 'RIGHT_TRACK',
  'GUN', 'TURRET_ROTATOR', 'OBSERVATION_DEVICE',
  'COMMANDER', 'DRIVER', 'GUNNER', null, 'LOADER',
] as const
const CREW = new Set(['COMMANDER', 'DRIVER', 'GUNNER', 'LOADER', 'RADIOMAN'])

export function isCrewComponent(component: string): boolean {
  return CREW.has(component)
}

export function componentFromDamageToken(token?: number | null) {
  return typeof token === 'number' ? COMPONENTS[token - 31] ?? null : null
}

export function damageFromComponentToken(token: number, severe: boolean): VehicleDamageState | null {
  const component = componentFromDamageToken(token)
  if (!component) return null
  const crew = isCrewComponent(component)
  const state = severe
    ? (crew ? 'CREW_CRITICAL' : 'MODULE_CRITICAL')
    : (crew ? 'CREW_INJURED' : 'DAMAGED_DEGRADED')
  return { component, state }
}

export function trackSide(component: string): 'L' | 'R' | null {
  return component === 'LEFT_TRACK' ? 'L' : component === 'RIGHT_TRACK' ? 'R' : null
}

export function shotComponentDamage(shot: {
  target_eid?: number | null
  crit_modules?: number | null
  destroyed_modules?: number | null
  quality?: { target_dead?: unknown } | null
} | null | undefined): VehicleDamageState[] {
  if (shot == null || shot.target_eid == null || shot.quality?.target_dead === true) return []
  const mask = (value: number | null | undefined) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff ? value : 0
  const damaged = mask(shot.crit_modules)
  const severe = mask(shot.destroyed_modules)
  const states: VehicleDamageState[] = []
  for (let index = 0; index < COMPONENTS.length; index++) {
    const bit = 1 << index
    if (!((severe | damaged) & bit)) continue
    const result = damageFromComponentToken(31 + index, Boolean(severe & bit))
    if (result) states.push(result)
  }
  return states
}
