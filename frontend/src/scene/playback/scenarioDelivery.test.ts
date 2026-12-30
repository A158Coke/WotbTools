import { expect, it } from 'vitest'
import { bindScenarioHost, probeScenarioHost, type ScenarioHostInput } from './scenarioHost.js'
import { createScenarioTrace } from './scenarioTrace.js'

const digest = 'a'.repeat(64)
const source = { vehicle: 3, owner: 51, additionalOwners: [50], signals: ['onBattleStart'],
  replaySha256: 'b'.repeat(64), effectsSha256: 'c'.repeat(64) }
const data = {
  vehicles: [{ eid: 3, team: 1 }], meta: { duration: 10 }, kills: [], shots: [],
  periods: [{ period: 3, clock: 1 }, { period: 3, clock: 3 }],
}

function fixture() {
  const expected = bindScenarioHost(data, source)
  const event = { at: 1, entry: 'start', ordinal: 0, custom: 'onBattleStart', draws: [] }
  const trace = {
    schema: 1, sceneSha256: digest, effectsSha256: source.effectsSha256, until: 10, status: 'ok',
    host: structuredClone(expected.host), blocked: [], unused: [], used: 0,
    events: [
      { ...event, owner: 51, commands: [[8, 74, 0]] },
      { ...event, owner: 50, commands: [] },
      { owner: 51, entry: 'show', ordinal: 0, at: 1 + Math.fround(.2), commands: [[8, 74, 1]], draws: [] },
      { owner: 50, entry: 'reset', ordinal: 0, at: 3.5, commands: [[8, 74, 0]], draws: [] },
    ],
  }
  return { expected, trace }
}

it('delivers a single battle start in declared order and preserves both delayed edges on reverse seek', () => {
  const { trace, expected } = fixture()
  expect(expected.events.map(e => [e.owner, e.at])).toEqual([[51, 1], [50, 1]])
  const read = createScenarioTrace(trace, digest, expected)
  const at = 1 + Math.fround(.2)
  const cases = [[0, undefined], [1, 0], [at - 1e-7, 0], [at, 1], [3.5 - 1e-7, 1], [3.5, 0], [4, 0]] as const
  for (const [time, value] of [...cases, ...[...cases].reverse()]) {
    expect(read(time).latest('switch', 74)?.value).toBe(value)
    expect(read(time).signals).toBe(time < 1 ? 0 : 2)
  }
})

it('preserves same-time source multiplicity and copies the owner list', () => {
  const copy = { ...source, additionalOwners: [11, 12], signals: ['OnShoot', 'onBattleStart'] }
  const shot = { t_fire: 1, shooter_eid: 3 }
  const input = bindScenarioHost({ ...data, shots: [shot, shot] }, copy)
  copy.additionalOwners.pop()
  expect(input.host.additionalOwners).toEqual([11, 12])
  expect(input.events.map(e => e.owner)).toEqual([51, 11, 12, 51, 11, 12, 51, 11, 12])
  expect(input.events.map(e => e.custom)).toEqual([...Array(6).fill('OnShoot'), ...Array(3).fill('onBattleStart')])
})

it('rejects empty, duplicate, malformed or excessive receiver lists, including on a quiet channel', () => {
  for (const ids of [[], [51], [4, 4], [4.1], [NaN], Array.from({ length: 32 }, (_, i) => i)]) {
    expect(() => probeScenarioHost(data, { ...source, additionalOwners: ids, signals: ['OnShoot'] })).toThrow()
  }
  const shots = Array(4097).fill({ t_fire: 2, shooter_eid: 3 })
  expect(() => probeScenarioHost({ ...data, shots }, { ...source, signals: ['OnShoot'] })).toThrow()
  for (const periods of [[], [{ period: 3, clock: 0 }, { period: 3, clock: 11 }], [{ period: 3, clock: NaN }]]) {
    expect(() => probeScenarioHost({ ...data, periods }, source)).toThrow()
  }
})

it('refuses missing or reordered receivers and changed timestamps, including mismatched metadata', () => {
  const { trace, expected } = fixture()
  for (const additionalOwners of [undefined, [], [51], [55], [50, 52]]) {
    expect(() => createScenarioTrace({ ...trace, host: { ...trace.host, additionalOwners } }, digest, expected)).toThrow()
  }
  const [a, b, ...internal] = trace.events
  for (const events of [[a], [b, a], [a, a], [a, { ...b, at: 1.75 }], [a, { ...b, custom: 'OnShoot' }]]) {
    const wrong = { ...trace, events: [...events, ...internal] }
    expect(() => createScenarioTrace(wrong, digest, expected)).toThrow()
    const forged = { ...expected, events } as ScenarioHostInput
    expect(() => createScenarioTrace(wrong, digest, forged)).toThrow()
  }
})
