import { expect, it } from 'vitest'
import { probeScenarioHost } from '../src/scene/playback/scenarioHost.ts'
import { createScenarioTrace } from '../src/scene/playback/scenarioTrace.ts'
import { compareBoundCases, compareScenario, eventTimes, hostCases, missingHostInput } from './verify-scenario-batch.mjs'

it('reports an absent battle start separately without masking malformed or mixed signals', () => {
  const data = { meta: { duration: 10 }, periods: [{ clock: 0, period: 2 }] }
  const signal = ['onBattleStart']
  expect(missingHostInput(data, signal)).toBe('Missing battle start')
  expect(missingHostInput(data, [...signal, 'OnShoot'])).toBeUndefined()
  for (const row of [{ period: 3, clock: 0 }, { period: 2, clock: -1 }, { period: '3', clock: 1 }, {}]) {
    expect(missingHostInput({ ...data, periods: [row] }, signal)).toBeUndefined()
  }
})

const scene = 'a'.repeat(64)
const event = (at, ordinal, commands) => ({ at, owner: 7, entry: 'custom', ordinal, commands, draws: [] })
const trace = {
  schema: 1, sceneSha256: scene, status: 'ok', used: 0, until: 3, blocked: [], unused: [],
  events: [event(0, 0, [[1, 7, 1], [6, 7, 1]]), event(2, 1, [[4, 7, 0], [7, 7, 0]]),
    event(2, 2, [[8, 7, 1], [13, 7, [0, 1, 0]]])],
}

it('checks every boundary both ways including absent channels, stops and same-time writes', () => {
  expect(eventTimes(trace)).toEqual([0, 1e-7, 2 - 1e-7, 2, 2 + 1e-7, 3])
  expect(compareScenario(trace, scene, createScenarioTrace)).toEqual({ samples: 6, commands: 6 })
  const stale = (...args) => {
    const sample = createScenarioTrace(...args)
    return t => ({ ...sample(t), latest: (key, id) => sample(3).latest(key, id) })
  }
  expect(() => compareScenario(trace, scene, stale)).toThrow()
})

it('keeps missing observations visible and rejects a changed source or an accepting consumer', () => {
  const blocked = { ...trace, status: 'review', blocked: [{ reason: 'visibility' }] }
  expect(compareScenario(blocked, scene, createScenarioTrace)).toEqual({ reason: 'visibility', samples: 0 })
  expect(() => compareScenario(blocked, scene, () => null)).toThrow()
  expect(() => compareScenario(blocked, 'b'.repeat(64), createScenarioTrace)).toThrow()
  expect(() => compareScenario(trace, scene, createScenarioTrace, { host: { effectsSha256: scene } })).toThrow()
  expect(() => compareScenario({ ...blocked, blocked: [] }, scene, createScenarioTrace)).toThrow()
})

it('picks a reproducible stress case per channel without masking malformed host evidence', () => {
  const data = { vehicles: [1, 2, 3, 4].map(eid => ({ eid })) }
  const source = { signals: ['a', 'b', 'c'] }
  const probe = (_, { vehicle }) => vehicle === 1 ? null : {
    vehicle, events: (vehicle === 2 ? ['a', 'a', 'b'] : ['a', 'b', 'b', 'c']).map(custom => ({ custom })),
  }
  expect(hostCases(data, source, probe).map(r => r.vehicle)).toEqual([2, 3])
  expect(() => hostCases(data, source, () => { throw new Error('malformed') })).toThrow('malformed')
})

it('reports only absent replay evidence and validates damage against the selected vehicle', () => {
  const source = { owner: 16, signals: ['PlayerHasDamageFromEnemy'], effectsSha256: scene, replaySha256: scene }
  const data = { meta: { duration: 4 }, vehicles: [{ eid: 1, team: 1 }, { eid: 2, team: 2 }, { eid: 3, team: 1 }] }
  const read = input => missingHostInput(input, source.signals) ?? hostCases(input, source, probeScenarioHost)
  expect(read(data)).toBe('Missing damage events')
  expect(read({ ...data, damage_events: [] })).toEqual([])
  expect(() => read({ ...data, damage_events: null })).toThrow()
  const damage = { victim_eid: 1, source_eid: 2, damage: 1, hp: 10, t: 1, cause: 0 }
  for (const invalid of [{ damage: '1' }, { damage: null }, { damage: undefined }, { damage: 0, t: 5 },
    { victim_eid: 99, t: -1 }, { source_eid: 3, t: '1' }, { cause: 3, t: NaN }]) {
    expect(() => read({ ...data, damage_events: [damage, { ...damage, ...invalid }] })).toThrow(/Scenario host input/)
  }
  expect(() => read({ ...data, damage_events: [{ ...damage, t: 5 }] })).toThrow()
  const hits = [damage, { ...damage, damage: 0 }, { ...damage, source_eid: 3 }, { ...damage, t: 2 }]
  expect(read({ ...data, damage_events: hits })).toEqual([{
    until: 4, host: { ...source, vehicle: 1 }, events: [1, 2].map(at => ({ at, owner: 16, custom: source.signals[0] })),
  }])
  expect(missingHostInput(data, ['OnShoot'])).toBeUndefined()
  expect(missingHostInput(data, [...source.signals, 'OnShoot'])).toBeUndefined()
  const repairs = ['LeftTrackRestored', 'RightTrackRestored']
  expect(missingHostInput(data, repairs)).toBe('Missing repair events')
  expect(missingHostInput(data, [...repairs, repairs[0]])).toBeUndefined()
  expect(missingHostInput(data, [...repairs, 'OnShoot'])).toBeUndefined()
  expect(missingHostInput({ ...data, track_repair_events: [] }, repairs)).toBeUndefined()
})

it('keeps callback-only failures, recovered bindings and the exact missing observation distinct', () => {
  const input = { effectsSha256: 'c'.repeat(64), scenes: { model: scene } }
  const required = { kind: 'draw', owner: 7, entry: 'end', ordinal: 0, node: 'pick', n: 3 }
  const missing = { ...trace, status: 'review', blocked: [{ reason: 'unobserved', required }] }
  const cases = [trace, missing].map((result, i) => ({ result, file: 'model', owner: 7, inputs: i + 1 }))
  const bound = [missing, trace].map((r, i) => ({ ...cases[i], result: { ...r, effectsSha256: input.effectsSha256 } }))
  const read = value => compareBoundCases({ cases, bound: value }, input, createScenarioTrace)
  const report = read(bound)
  expect(report).toMatchObject({ total: 2, accepted: 1, rejected: 1,
    callbacks: [{ inputs: 1, reason: 'unobserved', required }], resolved: [{ inputs: 2 }] })
  expect(() => read(bound.slice(1))).toThrow()
  expect(() => read(bound.toReversed())).toThrow(/Mismatched lifecycle case/)
  const alter = patch => read([{ ...bound[0], result: { ...bound[0].result, ...patch } }, bound[1]])
  expect(() => alter({ effectsSha256: 'b'.repeat(64) })).toThrow(/Changed lifecycle input/)
  expect(() => alter({ until: 8 })).toThrow(/Mismatched horizon/)
})

function reversible() {
  const speed = direction => ['MotionUpdateSpeed', 7, direction]
  const custom = 'TankAliveInBattle'
  const alarms = [[1, 1], [1.5, 1], [4, 1], [5, -1], [5.5, 1], [6, -1], [6.5, -1], [9, -1], [9.5, 1]]
  return {
    ...trace, until: 10.25, effectsSha256: 'b'.repeat(64), motionClocks: [[7, 2, 1, false]], signedMotionOwners: [7],
    events: [
      { ...event(.5, 0, [[8, 4, 1]]), owner: 4, custom },
      { ...event(.5, 0, [speed(-1), [6, 7, 1]]), custom },
      ...alarms.map(([at, direction], i) => ({
        ...event(at, i, [speed(direction), ['MotionResume', 7, 1]]), entry: 'alarm',
      })),
    ],
  }
}

it('checks the signed pose at both endpoints, on a reversal and between alarms', () => {
  const input = reversible()
  const times = eventTimes(input)
  for (const stop of [3, 6, 8]) expect(times).toEqual(expect.arrayContaining([stop - 1e-7, stop, stop + 1e-7]))
  const read = createScenarioTrace(input, scene)
  for (const [at, expected] of [[.25, null], [.75, 0], [1.25, .25], [3, 2], [4, 2], [5.25, 1.75],
    [5.5, 1.5], [6, 2], [6.5, 1.5], [8, 0], [9, 0], [10.25, .75]]) {
    expect(read(at).motionTime(7)).toBe(expected)
  }
  expect(read(1).latest('resume', 7)).toEqual({ at: 1, target: 7, channel: 'resume', value: 1 })
  expect(read(.75).latest('resume', 7)).toBeNull()
  expect(compareScenario(input, scene, createScenarioTrace)).toEqual({ samples: times.length, commands: 21 })
})

it('keeps same-direction fractional observations in one run, with separately bound sibling clips', () => {
  const input = reversible()
  input.motionClocks.push([10, 2, 1, false], [11, 3, 1, false])
  input.events[0].commands = [[8, 4, 0], [6, 10, -1], [6, 11, 1]]
  input.events.length = 4
  input.events.forEach((row, i) => { row.at = [0, 0, .1, .2][i] })
  input.until = .9
  expect(compareScenario(input, scene, createScenarioTrace).commands).toBe(9)
  // Subtracting at both observation times would produce .7999999999999999.
  expect(createScenarioTrace(input, scene)(.9).motionTime(7)).toBe(.8)
})

it('catches repeatable signed clock errors even if every reversed frame matches the forward pass', () => {
  const input = reversible()
  for (const [badAt, wrong] of [[.5, 2], [3, 0], [5.25, 2], [5.5, 0], [8, 2], [10.25, 0]]) {
    const broken = (...args) => {
      const sample = createScenarioTrace(...args)
      return t => {
        const pose = sample(t)
        return { ...pose, motionTime: id => id === 7 && t === badAt ? wrong : pose.motionTime(id) }
      }
    }
    expect(() => compareScenario(input, scene, broken)).toThrow(/Signed motion/)
  }
})

it('requires a bound owner and a complete direction and resume pair even with a permissive consumer', () => {
  const good = reversible()
  const accept = () => createScenarioTrace(good, scene)
  for (const change of [
    t => { t.signedMotionOwners = [7, 8] }, t => { t.effectsSha256 = undefined },
    t => { t.motionClocks[0][3] = true }, t => { t.motionClocks[0][2] = 2 },
    t => { t.events[0].commands[0][2] = -1 }, t => { t.events[1].custom = 'other' },
    t => { t.events[0].commands.push([6, 7, -1]) }, t => { t.events[0].commands.push([6, 19, -1]) },
    t => { t.events[2].commands.pop() }, t => { t.events[2].commands[1] = [6, 7, 1] },
    t => { t.events[2].commands[0][2] = 0 }, t => { t.events[2].at = .5 },
    t => { t.events[2].owner = 8 }, t => { t.events[3].entry = 'other' },
  ]) {
    const input = reversible()
    change(input)
    expect(() => compareScenario(input, scene, accept)).toThrow()
  }
})
