import { expect, it } from 'vitest'
import { bindScenarioHost, probeScenarioHost } from './scenarioHost.js'
import { createScenarioTrace } from './scenarioTrace.js'

const digest = '8'.repeat(64)
const host = { effectsSha256: 'b'.repeat(64), replaySha256: 'a'.repeat(64), vehicle: 3, owner: 70,
  signals: ['onBattleStart', 'OnShoot', 'KillEnemy', 'KillEnemyRam', 'PlayerHasDamageFromEnemy', 'TankDeadInBattle'] }
const data = {
  meta: { duration: 10 },
  vehicles: [{ eid: 3, team: 1 }, { eid: 4, team: 2 }, { eid: 5, team: 1 }],
  periods: [{ clock: 2, period: 3 }, { clock: 5, period: 3 }],
  shots: [{ shooter_eid: 3, t_fire: 3 }, { shooter_eid: 4, t_fire: 4 }, { shooter_eid: 3, t_fire: 7 }],
  kills: [{ t: 4, killer_eid: 3, victim_eid: 4, cause: 0 }, { t: 5, killer_eid: 3, victim_eid: 5, cause: 0 },
    { t: 8, killer_eid: 3, victim_eid: 4, cause: 2 }, { t: 9, killer_eid: 4, victim_eid: 3, cause: 0 }],
  damage_events: [4, 5, 6].map((source_eid, index) => ({ t: 6 + index * .01, source_eid, victim_eid: 3, cause: 0, damage: 1, hp: 50 })),
}

it('separates empty fixture channels from malformed host evidence during a batch audit', () => {
  const probe = { ...host, signals: ['OnShoot'] }
  const quiet = { ...data, shots: [] }
  expect(probeScenarioHost(quiet, probe)).toBeNull()
  expect(() => bindScenarioHost(quiet, probe)).toThrow()
  expect(() => probeScenarioHost(quiet, { ...probe, vehicle: 87 })).toThrow()
  expect(() => probeScenarioHost(quiet, { ...probe, signals: ['LeftTrackRestored'] })).toThrow()
  expect(probeScenarioHost(data, probe)).toEqual(bindScenarioHost(data, probe))
})

it('binds only authored replay signals for one vehicle and rejects invented source identities', () => {
  const stream = bindScenarioHost(data, host)
  expect(stream.events.map(e => [e.at, e.custom])).toEqual([
    [2, 'onBattleStart'], [3, 'OnShoot'], [4, 'KillEnemy'], [6, 'PlayerHasDamageFromEnemy'],
    [7, 'OnShoot'], [8, 'KillEnemyRam'], [9, 'TankDeadInBattle'],
  ])
  expect(stream.events.every(e => e.owner === 70)).toBe(true)
  for (const bad of [{ vehicle: 8 }, { owner: 1.1 }, { replaySha256: 'any' }, { signals: [] },
    { signals: ['OnShoot', 'OnShoot'] }, { signals: ['Guess'] }]) {
    expect(() => bindScenarioHost(data, { ...host, ...bad })).toThrow()
  }
  expect(() => bindScenarioHost({ ...data, periods: [] }, host)).toThrow()
  expect(() => bindScenarioHost({ ...data, shots: [{ shooter_eid: 3, t_fire: -1 }] }, host)).toThrow()
  expect(() => bindScenarioHost({ ...data, vehicles: [...data.vehicles, ...data.vehicles] }, host)).toThrow()
  expect(() => bindScenarioHost({ ...data, damage_events: undefined }, host)).toThrow()
})

it('rejects malformed damage rows before selecting a vehicle, damage amount or cause', () => {
  const source = { ...host, signals: ['PlayerHasDamageFromEnemy'] }
  const hit = data.damage_events[0]
  const valid = [
    { ...hit, t: 0, source_eid: 0, hp: 65535 }, { ...hit, t: 1, victim_eid: 99, hp: 65533 },
    { ...hit, t: 2, damage: 0 }, { ...hit, t: 3, cause: 5 }, { ...hit, t: 4, cause: 255 },
  ]
  expect(probeScenarioHost({ ...data, damage_events: valid }, source)).toBeNull()
  expect(bindScenarioHost({ ...data, damage_events: [...valid, { ...hit, t: 10 }] }, source).events)
    .toEqual([{ at: 10, owner: host.owner, custom: source.signals[0] }])
  const bad: unknown[] = [
    null, [], 'hit', ...Object.keys(hit).map(k => Object.fromEntries(Object.entries(hit).filter(([key]) => k !== key))),
    ...[null, '1', false, NaN, Infinity, -1, 1.5, 65536].map(damage => ({ ...hit, damage })),
    { ...hit, damage: 0, t: -1 }, { ...hit, source_eid: 5, t: NaN },
    { ...hit, cause: 3, t: Infinity }, { ...hit, victim_eid: 99, t: 11 },
    { ...hit, victim_eid: 0 }, { ...hit, source_eid: -1 }, { ...hit, source_eid: 2 ** 32 },
    { ...hit, victim_eid: 1.5 }, { ...hit, victim_eid: '3' }, { ...hit, source_eid: null },
    { ...hit, cause: '0' }, { ...hit, cause: -1 }, { ...hit, cause: 256 },
    { ...hit, hp: -1 }, { ...hit, hp: 65536 }, { ...hit, hp: null },
  ]
  for (const row of bad) {
    const damage_events = [hit, row] as typeof data.damage_events
    expect(() => probeScenarioHost({ ...data, damage_events }, source)).toThrow(/Scenario host input/)
  }
})

it('uses authored client repair names and the exact activated consumable, preserving the recorded order', () => {
  const signals = ['RightTrackRestored', 'LeftTrackRestored', 'ConsumableUsedAfterburning']
  const restore = { vehicle_eid: 3, component_code: 34, broken_at: 1, clock: 4, state: 'auto_repaired_to_damaged' as const }
  const activate = { eid: 3, wire_code: 10, clock: 4, state: 2 }
  const inputs = { ...data, module_repair_events: [restore, { ...restore, vehicle_eid: 4 },
    { ...restore, component_code: 35, state: 'full_repaired_clear' as const }],
    track_repair_events: [restore], consumables: [activate, { ...activate, wire_code: 0x3d },
      { ...activate, wire_code: 0xbd }, { ...activate, state: 3 }, { ...activate, state_name: 'INITIALIZED' },
      { ...activate, eid: 4 }, { ...activate, logical_item_id: 'REPAIR_KIT' }] }
  const stream = bindScenarioHost(inputs, { ...host, signals })
  expect(stream.events.map(e => e.custom)).toEqual(signals)
  expect(bindScenarioHost({ ...data, track_repair_events: [{ ...restore, state: undefined }] },
    { ...host, signals: signals.slice(0, 2) }).events[0].custom).toBe('LeftTrackRestored')
  for (const change of [{ broken_at: 4 }, { state: undefined }]) {
    expect(() => bindScenarioHost({ ...inputs, module_repair_events: [{ ...restore, ...change }] },
      { ...host, signals })).toThrow()
  }
})

it('times supported primary hit outcomes at the viewer impact and excludes uncertain or friendly results', () => {
  const signals = ['AttackerRichochetEmeny', 'AttackerDidNotPierceEnemy', 'AttackerDamagedEnemy']
  const shot = { t_fire: 1, flight_secs: .5, shooter_eid: 3, target_eid: 4, hit: true, game_hit_result: 3 }
  const shots = [0, 1, 2, 3, 4, 255].map((result, i) => ({
    ...shot, t_fire: i / 4, game_hit_result: result, leg_secs: i ? [shot.flight_secs] : undefined,
  }))
  const trace = bindScenarioHost({ ...data, shots: [
    ...shots, { ...shot, hit_flags: 2 }, { ...shot, hit: false }, { ...shot, target_eid: 5 },
    { ...shot, via: [[1, 2, 3]] }, { ...shot, leg_secs: [.25, .25] }, { ...shot, leg_secs: [.25] },
    { ...shot, via: [[1, 2, 3]], leg_secs: [.5, 0], game_hit_result: 0 },
    { ...shot, via: [[1, 2, 3]], leg_secs: [.25, .25] }, { ...shot, via: [[1, 2, 3]], leg_secs: [.5, .01] },
    { ...shot, t_fire: 10 }, { ...shot, game_hit_result: 4, is_kill: true },
    { ...shot, game_hit_result: 4, t_fire: 4 }, { ...shot, shooter_eid: 4 }, { ...shot, flight_secs: NaN },
  ] }, { ...host, signals })
  expect(trace.events.map(e => [e.at, e.custom])).toEqual([
    [.5, signals[0]], [.75, signals[1]], [1, signals[1]], [1.25, signals[2]], [1.5, signals[0]], [1.5, signals[2]],
  ])
})

it('pairs a host trace with exactly the same replay, owner, event order and time range', () => {
  const bound = bindScenarioHost(data, { ...host, signals: ['OnShoot'] })
  const events = bound.events.map(({ at, owner, custom }, ordinal) => ({
    at, owner, entry: 'shoot', ordinal, custom, commands: [[6, 1, 1]], draws: [{ node: 'A', n: 3, value: ordinal }],
  }))
  const trace = { schema: 1, effectsSha256: host.effectsSha256, sceneSha256: digest, status: 'ok', blocked: [], unused: [], ...bound, events, used: 2 }
  const sample = createScenarioTrace(trace, digest, bound)
  const first = sample(3)
  expect(first.draw(0)).toEqual({ at: 3, owner: 70, entry: 'shoot', ordinal: 0, node: 'A', n: 3, value: 0 })
  expect(first.draw(1)).toBeNull()
  expect(sample(7).draw(1)?.value).toBe(1)
  expect(sample(2).draw(0)).toBeNull()
  events[0].draws[0].value = 2
  expect(first.draw(0)?.value).toBe(0)
  expect(() => createScenarioTrace(trace, digest)).toThrow()
  for (const bad of [{ until: 8 }, { effectsSha256: digest }, { host: { ...bound.host, replaySha256: digest } },
    { events: [{ ...events[0], at: 2 }, events[1]] }, { events: [events[0], { ...events[1], custom: 'KillEnemy' }] },
    { host: undefined }, { events: [events[0], { ...events[1], custom: undefined }] }]) {
    expect(() => createScenarioTrace({ ...trace, ...bad }, digest, bound)).toThrow()
  }
})
