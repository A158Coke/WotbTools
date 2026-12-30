import type {
  AgentConsumableEvent, AgentDamageEvent, AgentKillEvent, AgentModuleRepairEvent, AgentPlaybackShot, AgentVehicleTrack,
} from '../../api/agent-replay-facets.js'
import { consumableItemId, consumableStateName } from '../../replay-local/playback/itemCodes.js'
import { tracerSpanSecs } from './pure.js'
import type { MapBattlePeriod } from './mapEffectClock.js'

// An explicit host for an offline preview. A shot proves an event time, not
// that this vehicle had the selected attachment or consumed a specific draw.
interface Host {
  replaySha256: string
  effectsSha256: string
  vehicle: number
  owner: number
  additionalOwners?: readonly number[]
  signals: string[]
}
interface Playback {
  meta: { duration: number }
  vehicles: readonly Pick<AgentVehicleTrack, 'eid' | 'team'>[]
  shots: readonly (Pick<AgentPlaybackShot, 't_fire' | 'shooter_eid'> & Partial<AgentPlaybackShot>)[]
  kills: readonly AgentKillEvent[]
  damage_events?: readonly AgentDamageEvent[]
  module_repair_events?: readonly AgentModuleRepairEvent[]
  track_repair_events?: readonly AgentModuleRepairEvent[]
  consumables?: readonly Pick<AgentConsumableEvent, 'eid' | 'state' | 'clock' | 'wire_code' | 'logical_item_id' | 'state_name'>[]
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

function recipients(source: Host) {
  const more = source.additionalOwners
  if (more === undefined) return [source.owner]
  requireInput(Array.isArray(more) && more.length > 0 && more.length < 32)
  const ids = [source.owner, ...more]
  requireInput(ids.every(Number.isSafeInteger) && new Set(ids).size === ids.length)
  return ids
}

function repairTimes(data: Playback, vehicle: number, custom: string) {
  const events = data.module_repair_events ?? data.track_repair_events
  requireInput(events)
  // These are client event names (WGC component registry 0x442e64).
  // Model-side mirroring remains exclusively in trackDamageModel.
  const code = custom === 'LeftTrackRestored' ? 34 : 35
  return events.filter(row => row.vehicle_eid === vehicle && row.component_code === code).map(row => {
    requireInput(Number.isFinite(row.broken_at) && row.broken_at < row.clock && (
      row.state === 'auto_repaired_to_damaged' || row.state === 'full_repaired_clear'
      || (data.module_repair_events === undefined && row.state === undefined)))
    return row.clock
  })
}

function singleImpactTime(shot: Playback['shots'][number]) {
  const { flight_secs: flight, leg_secs: legs, t_fire: start, via } = shot
  if (flight === undefined || !Number.isFinite(flight) || flight < 0 || !Number.isFinite(start) || start < 0) return
  // PlaybackShot specifies the primary target but not the hit leg. A single
  // displayed instant is provable when all later leg durations round to zero.
  // In that case shotPath also falls back to the full straight tracer span.
  if (legs?.length) {
    if (legs.length !== (via?.length ?? 0) + 1 || legs[0] !== flight || legs.some((t, i) => i > 0 && t !== 0)) return
  } else if (via?.length) return
  return start + tracerSpanSecs(flight)
}

function attackerEvent(shot: Playback['shots'][number], at: number, kills: Playback['kills']) {
  switch (shot.game_hit_result) {
    case 0: return 'AttackerRichochetEmeny'
    case 1:
    case 2: return 'AttackerDidNotPierceEnemy'
    case 3: return 'AttackerDamagedEnemy'
    case 4:
      // Module damage is remapped for a dead target. A display timestamp
      // cannot distinguish same-frame ordering after a recorded kill.
      if (shot.is_kill || kills.some(k => k.victim_eid === shot.target_eid && k.t <= at)) return
      return 'AttackerDamagedEnemy'
    default: return undefined
  }
}

function impactTimes(data: Playback, vehicle: number, custom: string, opponent: (id: number) => boolean) {
  const times = []
  for (const shot of data.shots) {
    if (shot.shooter_eid !== vehicle || shot.hit !== true || !shot.target_eid || !opponent(shot.target_eid)
      || ((shot.hit_flags ?? 0) & 2)) continue
    const at = singleImpactTime(shot)
    if (at === undefined || at > data.meta.duration) continue
    if (attackerEvent(shot, at, data.kills) === custom) times.push(at)
  }
  return times
}

function unsigned(value: number, max: number) {
  return Number.isSafeInteger(value) && value >= 0 && value <= max
}

function damageTimes(data: Playback, vehicle: number, opponent: (id: number) => boolean) {
  const rows = data.damage_events
  requireInput(Array.isArray(rows))
  const times: number[] = []
  // Check the entire method1 projection before discarding unrelated hits.
  // Source zero, off-roster entities and raw terminal HP sentinels are valid.
  for (const hit of rows) {
    requireInput(hit && typeof hit === 'object' && !Array.isArray(hit)
      && Number.isFinite(hit.t) && hit.t >= 0 && hit.t <= data.meta.duration
      && unsigned(hit.victim_eid, 0xffffffff) && hit.victim_eid > 0 && unsigned(hit.source_eid, 0xffffffff)
      && unsigned(hit.damage, 0xffff) && unsigned(hit.hp, 0xffff) && unsigned(hit.cause, 0xff))
    if (hit.victim_eid === vehicle && hit.damage > 0 && hit.cause <= 2 && opponent(hit.source_eid)) times.push(hit.t)
  }
  return times
}

function eventTimes(data: Playback, vehicle: number, custom: string, opponent: (id: number) => boolean): number[] {
  switch (custom) {
    case 'onBattleStart':
      requireInput(Array.isArray(data.periods) && data.periods.every(p => p && Number.isSafeInteger(p.period)
        && Number.isFinite(p.clock) && p.clock >= 0 && p.clock <= data.meta.duration))
      return [data.periods.reduce((t, p) => p.period === 3 ? Math.min(t, p.clock) : t, Infinity)]
    case 'OnShoot':
      return data.shots.filter(shot => shot.shooter_eid === vehicle).map(shot => shot.t_fire)
    case 'LeftTrackRestored':
    case 'RightTrackRestored':
      return repairTimes(data, vehicle, custom)
    case 'AttackerRichochetEmeny':
    case 'AttackerDidNotPierceEnemy':
    case 'AttackerDamagedEnemy':
      return impactTimes(data, vehicle, custom, opponent)
    case 'ConsumableUsedAfterburning':
      requireInput(data.consumables)
      return data.consumables.filter(item => item.eid === vehicle
        && consumableItemId(item.wire_code) === 'ENGINE_POWER_BOOST'
        && (item.logical_item_id == null || item.logical_item_id === 'ENGINE_POWER_BOOST')
        && consumableStateName(item.state) === 'ACTIVATED'
        && (item.state_name === undefined || item.state_name === 'ACTIVATED')).map(item => item.clock)
    case 'TankDeadInBattle':
      return data.kills.filter(kill => kill.victim_eid === vehicle).map(kill => kill.t)
    case 'KillEnemy':
    case 'KillEnemyRam':
      // The replay distinguishes shell/fire/ram but has no ammo-rack signal here.
      return data.kills.filter(kill => kill.killer_eid === vehicle && opponent(kill.victim_eid)
        && (custom === 'KillEnemyRam' ? kill.cause === 2 : kill.cause === 0 || kill.cause === 1)).map(kill => kill.t)
    case 'PlayerHasDamageFromEnemy':
      return damageTimes(data, vehicle, opponent)
    default: throw new Error('Unsupported Scenario host event')
  }
}

export function probeScenarioHost(data: Playback, source: Host) {
  const { replaySha256, effectsSha256, vehicle, owner, signals } = source
  const until = data.meta.duration
  validateSource(source, until)
  const receivers = recipients(source)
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
      requireInput(Number.isFinite(at) && at >= 0 && at <= until && events.length + receivers.length <= 8192)
      for (const receiver of receivers) events.push({ at, owner: receiver, custom })
    }
  }
  if (!events.length) return null
  const delivery = receivers.length > 1 ? { additionalOwners: receivers.slice(1) } : {}
  return {
    until, host: { replaySha256, effectsSha256, vehicle, owner, signals: [...signals], ...delivery },
    events: events.sort((a, b) => a.at - b.at),
  }
}

export function bindScenarioHost(data: Playback, source: Host) {
  const result = probeScenarioHost(data, source)
  requireInput(result)
  return result
}

export type ScenarioHostInput = ReturnType<typeof bindScenarioHost>
