import { expect, it } from 'vitest'
import { bindScenarioHost } from './scenarioHost.js'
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
  damage_events: [4, 5, 6].map((source_eid, index) => ({ t: 6 + index * .01, source_eid, victim_eid: 3, cause: 0, damage: 1 })),
}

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
