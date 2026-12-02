export interface VehicleDamageState {
  component: string
  state: string
}

const COMPONENTS = [
  'ENGINE', 'AMMO_RACK', 'FUEL_TANK', 'RIGHT_TRACK', 'LEFT_TRACK',
  'GUN', 'TURRET_ROTATOR', 'OBSERVATION_DEVICE',
  'COMMANDER', 'DRIVER', 'GUNNER', null, 'LOADER',
] as const
const CREW = new Set(['COMMANDER', 'DRIVER', 'GUNNER', 'LOADER'])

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
  COMPONENTS.forEach((component, index) => {
    if (component === null) return
    const bit = 1 << index
    const crew = CREW.has(component)
    if (severe & bit) states.push({ component, state: crew ? 'CREW_CRITICAL' : 'MODULE_CRITICAL' })
    else if (damaged & bit) states.push({ component, state: crew ? 'CREW_INJURED' : 'DAMAGED_DEGRADED' })
  })
  return states
}
