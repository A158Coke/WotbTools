import { expect, it } from 'vitest'
import { createScenarioTrace } from '../src/scene/playback/scenarioTrace.ts'
import { compareScenario, eventTimes, hostCases } from './verify-scenario-batch.mjs'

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
