import { expect, it, vi } from 'vitest'
import { createScenarioTrace } from './scenarioTrace.js'
import { attachmentVariants } from '../tankViewer/appearance.js'

const digest = 'a'.repeat(64)
function fixture() {
  const events = Array.from({ length: 90 }, (_, ordinal) => ({
    at: ordinal + 0.5, ordinal, owner: 7, entry: 'start',
    draws: [{ node: 'roll', n: 2, value: ordinal % 3 }],
    commands: [[8, 7, ordinal % 3], [6, 11, 1], [1, 13, 1]],
  }))
  return { schema: 1, sceneSha256: digest, status: 'ok', until: 94,
    used: events.length, events, unused: [], blocked: [] }
}

it('rewinds exactly on the queued deadline even when elapsed times rate rounds below the duration', () => {
  const start = { owner: 1, at: 1, entry: 'start', ordinal: 0, commands: [[6, 1, 1]], draws: [] }
  const end = 1 + 3 / .7
  expect((end - 1) * .7).toBeLessThan(3)
  const sample = createScenarioTrace({ ...fixture(), used: 0, events: [start],
    motionClocks: [[1, 3, .7, true]] }, digest)
  expect(sample(end - .001).motionTime(1)).toBeCloseTo(2.9993)
  expect(sample(end).motionTime(1)).toBe(0)
  expect(sample(end + .001).motionTime(1)).toBe(0)
  expect(sample(1.5).motionTime(1)).toBeCloseTo(.35)
})

it('restores the draw cursor, switch, motion and children without rerolling on seek', () => {
  const data = fixture()
  const a = createScenarioTrace(data, digest)
  const b = createScenarioTrace(data, digest)
  const random = vi.fn(() => 0)
  const parts = [
    { file: 'base', variantScenes: [5, 6, 7], matrix: [], anchor: null },
    { file: 'a', variants: ['a', 'b', 'c'], matrix: [], anchor: null },
  ]
  const first = b(1.5)
  for (const time of [0, 0.5, 5.5, 88.5, 0, 2.5, 2.5, 2.499, 4, 90]) {
    const state = a(time)
    const count = Math.floor(time + 0.5)
    expect(state.draws).toBe(count)
    const choice = state.latest('switch', 7)?.value
    const selected = attachmentVariants(parts, random, undefined, typeof choice === 'number' ? choice : null)
    if (!count) expect(selected).toEqual([])
    else {
      expect(state.latest('particle', 13)?.at).toBe(count - 0.5)
      expect(state.latest('motion', 11)?.value).toBe(1)
      const index = (count - 1) % 3
      expect(selected).toEqual([{ file: 'base', scene: index + 5 }, { file: 'abc'[index] }])
    }
  }
  expect(first.draws).toBe(2)
  expect(first.latest('switch', 7)?.value).toBe(1)
  expect(attachmentVariants(parts, random, undefined, 3)).toEqual([])
  expect(random).not.toHaveBeenCalled()
})

it('refuses a different scene, ambiguous draw, wrong event ordinal and incomplete trace', () => {
  const data = fixture()
  const row = data.events[0]
  for (const bad of [
    { schema: 2 }, { sceneSha256: 'b'.repeat(64) }, { used: 5 }, { until: 1 },
    { blocked: [{}] }, { unused: [{}] }, { unusedHost: [{}] }, { status: 'review' },
    { events: [{ ...row, ordinal: 1 }], used: 1 },
    { events: [{ ...row, draws: [...row.draws, ...row.draws] }], used: 2 },
    { events: [{ ...row, draws: [{ node: 'roll', n: 2, value: 3 }] }], used: 1 },
    { events: [{ ...row, commands: [[15, 1, 5]] }], used: 1 },
  ]) expect(() => createScenarioTrace({ ...data, ...bad }, digest)).toThrow('Scenario')
  expect(() => createScenarioTrace(data, digest)(95)).toThrow()
})

it('keeps the source and command order when multiple triggers share a timestamp', () => {
  const event = { owner: 1, entry: 'tick', at: 1, draws: [], ordinal: 0 }
  const sample = createScenarioTrace({ ...fixture(), used: 0, events: [
    { ...event, commands: [['MotionUpdateSpeed', 1, 0.8], ['MotionSetFrame', 1, 3], [6, 1, 1]] },
    { ...event, ordinal: 1, commands: [['RotateAroundAxis', 1, [[0, 0, 1], 0.2]], [7, 1, 0]] },
  ] }, digest)
  expect(sample(1).latest('motion', 1)?.value).toBe(0)
  expect(sample(.99).latest('motion', 1)).toBeNull()
  expect(sample(1).latest('frame', 1)?.value).toBe(3)
  expect(sample(1).latest('rate', 1)?.value).toBe(0.8)
  expect(sample(1).latest('rotation', 1)?.value).toEqual([0, 0, 1, 0.2])
})

it('samples overlapping fades and recovers the local clip clock across frame-set, speed and stop', () => {
  const row = (at: number, ordinal: number, commands: unknown[][]) => ({ at, owner: 2, entry: 'cycle', ordinal, commands, draws: [] })
  const trace = { ...fixture(), used: 0, motionClocks: [[2, 11, 1, false]], events: [
    row(0, 0, [[6, 2, 1], [13, 2, [1, 2, 0]], [14, 2, [2, 2, 1]]]),
    row(11, 1, [['MotionSetFrame', 2, 3], [6, 2, 1], [1, 4, -1]]),
    row(12, 2, [['MotionUpdateSpeed', 2, .5]]),
    row(16, 3, [[7, 2, 0], [4, 4, 0]]),
  ] }
  const sample = createScenarioTrace(trace, digest)
  expect(sample(2.5).opacity(2)).toBeCloseTo(.75 * .75)
  expect(sample(4.5).opacity(2)).toBe(0)
  expect(sample(6).opacity(2)).toBe(1)
  expect(sample(12).motionTime(2)).toBe(4)
  expect(sample(14).motionTime(2)).toBe(5)
  expect(sample(16).motionTime(2)).toBeNull()
  expect(sample(16).latest('particle', 4)?.value).toBe(0)
  expect(sample(11).motionTime(2)).toBe(3)
  expect(sample(10.99).motionTime(2)).toBeCloseTo(10.99)
  expect(sample(0).opacity(2)).toBe(0)
  expect(() => createScenarioTrace({ ...trace, motionClocks: [[2, 0, 1, true]] }, digest)).toThrow('Scenario')
  expect(() => createScenarioTrace({ ...trace, events: [row(0, 0, [[13, 2, [0, -1, 0]]])] }, digest)).toThrow('Scenario')
})

it.each([false, true])('holds a frame positioned after natural completion (rewind=%s) until an explicit start', rewind => {
  const row = (at: number, ordinal: number, ...commands: unknown[][]) =>
    ({ at, owner: 7, entry: 'play', ordinal, commands, draws: [] })
  const sample = createScenarioTrace({ ...fixture(), used: 0, motionClocks: [[7, 5, 1, rewind]], events: [
    row(0, 0, [6, 7, 1]), row(7, 1, ['MotionSetFrame', 7, 2]), row(9, 2, ['MotionUpdateSpeed', 7, .5]),
    row(11, 3, [6, 7, 1]), row(20, 4, [6, 7, 1]), row(21, 5, [7, 7, 0]), row(22, 6, ['MotionSetFrame', 7, 12]),
  ] }, digest)
  for (const t of [6, 5]) expect(sample(t).motionTime(7)).toBe(rewind ? 0 : 5)
  for (const t of [7, 8, 10, 11]) expect(sample(t).motionTime(7)).toBe(2)
  expect(sample(13).motionTime(7)).toBe(3)
  expect(sample(17).motionTime(7)).toBe(rewind ? 0 : 5)
  expect(sample(20).motionTime(7)).toBe(0)
  expect(sample(21).motionTime(7)).toBeNull()
  expect(sample(24).motionTime(7)).toBe(5)
  expect(sample(8).motionTime(7)).toBe(2)
  expect(sample(4).motionTime(7)).toBe(4)
})
