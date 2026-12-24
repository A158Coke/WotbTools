import type { AgentDamageEvent, AgentKillEvent, AgentPlaybackShot, AgentVehicleTrack } from '../../api/agent-replay-facets.js'
import type { MapBattlePeriod } from './mapEffectClock.js'

// An explicit host for an offline preview. A shot proves an event time, not
// that this vehicle had the selected attachment or consumed a specific draw.
interface Host {
  replaySha256: string
  effectsSha256: string
  vehicle: number
  owner: number
  signals: string[]
}
interface Playback {
  meta: { duration: number }
  vehicles: readonly Pick<AgentVehicleTrack, 'eid' | 'team'>[]
  shots: readonly Pick<AgentPlaybackShot, 't_fire' | 'shooter_eid'>[]
  kills: readonly AgentKillEvent[]
  damage_events?: readonly Omit<AgentDamageEvent, 'hp'>[]
  periods: readonly Pick<MapBattlePeriod, 'period' | 'clock'>[]
}

function requireInput(value: unknown): asserts value {
  if (!value) throw new Error('Missing or invalid Scenario host input')
}

function validateSource(source: Host, until: number) {
  const { replaySha256, effectsSha256, vehicle, owner, signals } = source
  requireInput([replaySha256, effectsSha256].every(s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s))
    && Number.isSafeInteger(vehicle) && vehicle > 0 && Number.isSafeInteger(owner)
    && Array.isArray(signals) && signals.length && signals.length === new Set(signals).size
    && Number.isFinite(until) && until > 0)
}

function eventTimes(data: Playback, vehicle: number, custom: string, opponent: (id: number) => boolean): number[] {
  switch (custom) {
    case 'onBattleStart':
      return [data.periods.reduce((t, p) => p.period === 3 ? Math.min(t, p.clock) : t, Infinity)]
    case 'OnShoot':
      return data.shots.filter(shot => shot.shooter_eid === vehicle).map(shot => shot.t_fire)
    case 'TankDeadInBattle':
      return data.kills.filter(kill => kill.victim_eid === vehicle).map(kill => kill.t)
    case 'KillEnemy':
    case 'KillEnemyRam':
      // The replay distinguishes shell/fire/ram but has no ammo-rack signal here.
      return data.kills.filter(kill => kill.killer_eid === vehicle && opponent(kill.victim_eid)
        && (custom === 'KillEnemyRam' ? kill.cause === 2 : kill.cause === 0 || kill.cause === 1)).map(kill => kill.t)
    case 'PlayerHasDamageFromEnemy':
      requireInput(data.damage_events)
      return data.damage_events.filter(hit => hit.victim_eid === vehicle && hit.damage > 0
        && [0, 1, 2].includes(hit.cause) && opponent(hit.source_eid)).map(hit => hit.t)
    default: throw new Error('Unsupported Scenario host event')
  }
}

export function bindScenarioHost(data: Playback, source: Host) {
  const { replaySha256, effectsSha256, vehicle, owner, signals } = source
  const until = data.meta.duration
  validateSource(source, until)
  const teams = new Map(data.vehicles.map(v => [v.eid, v.team]))
  requireInput(teams.size === data.vehicles.length && teams.has(vehicle))
  const team = teams.get(vehicle)
  function opponent(other: number) {
    return (team === 1 || team === 2) && teams.get(other) === 3 - team
  }
  const events: { at: number; owner: number; custom: string }[] = []
  // Signal order is caller supplied for simultaneous streams. Preserve the
  // original order inside each channel and never derive events from the HUD.
  for (const custom of signals) {
    for (const at of eventTimes(data, vehicle, custom, opponent)) {
      requireInput(Number.isFinite(at) && at >= 0 && at <= until && events.length < 8192)
      events.push({ at, owner, custom })
    }
  }
  requireInput(events.length)
  return { until, host: { replaySha256, effectsSha256, vehicle, owner, signals: [...signals] }, events: events.sort((a, b) => a.at - b.at) }
}

export type ScenarioHostInput = ReturnType<typeof bindScenarioHost>
