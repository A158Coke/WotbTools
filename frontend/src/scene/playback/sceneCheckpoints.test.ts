import { expect, it } from 'vitest'
import { createSceneCheckpoints } from './sceneCheckpoints.js'
import { replayMapTime } from './mapEffectClock.js'
import { shotLegEnds, trailEnd } from './shotHistory.js'
import type { AgentPlaybackShot } from '../../api/agent-replay-facets.js'

function fixture() {
  const timed = Array.from({ length: 440 }, (_, index) => ({ t: Math.floor(index / 2) / 4 }))
  return {
    shots: timed.map(({ t }) => ({ t_fire: t, flight_secs: 0.625 } as AgentPlaybackShot)),
    kills: timed.map(({ t }, i) => ({ t, victim_eid: i % 3 })),
    vehicles: [{ eid: 1, team: 1 }, { eid: 2, team: 2 }],
    damage: timed.filter((_, i) => i % 3 === 0),
    bursts: timed.filter((_, i) => i % 5 === 0),
    destruction: timed.map(row => ({ clock: row.t })),
    periods: [{ period: 3, clock: 12, remaining_s: 20 }, { period: 3, clock: 4, remaining_s: 40 }],
  }
}

it('restores a single coherent cut before, on and after simultaneous events across many blocks', () => {
  const input = fixture()
  const sample = createSceneCheckpoints()
  const retained = sample(input, 2)
  const original = [...retained.shots.keys()]
  for (const t of [0, 1, 4, 23, 51, 60, 12.001, 12, 12, 11.999, 0.1, 4.625, 4.6249, 28.1, 48, 1]) {
    const state = sample(input, t)
    const kills = input.kills.filter(k => k.t <= t)
    expect(state).toMatchObject({
      time: t, shotPtr: input.shots.filter(s => s.t_fire <= t).length,
      kills: kills.length, team1: kills.filter(k => k.victim_eid === 2).length,
      team2: kills.filter(k => k.victim_eid === 1).length,
      damage: input.damage.filter(row => row.t <= t).length, bursts: input.bursts.filter(row => row.t <= t).length,
      destruction: input.destruction.filter(row => row.clock <= t).length, mapTime: replayMapTime(t, input.periods),
    })
    expect([...state.shots.keys()]).toEqual(input.shots.flatMap((shot, index) =>
      t >= shot.t_fire && t < trailEnd(shotLegEnds(shot)[0]) ? [index] : []))
  }
  expect([...retained.shots.keys()]).toEqual(original)
})

it('invalidates late sources, including same-length replacement, and isolates concurrent timelines', () => {
  const a = createSceneCheckpoints(), b = createSceneCheckpoints()
  const rows = fixture()
  expect(a(rows, 8).bursts).toBeGreaterThan(0)
  const updated = { ...rows, bursts: rows.bursts.map(() => ({ t: 50 })), destruction: [{ clock: 12 }] }
  expect(a(updated, 8)).toMatchObject({ bursts: 0, destruction: 0 })
  updated.bursts.push({ t: 51 })
  updated.periods.push({ period: 3, clock: 7, remaining_s: 5 })
  expect(a(updated, 52).bursts).toBe(updated.bursts.length)
  expect(a(updated, 8).mapTime.remainingSeconds).toBe(4)
  expect(b(rows, 1).bursts).toBeGreaterThan(0)
  expect(a(updated, 1).bursts).toBe(0)
  updated.destruction = [{ clock: 0.5 }]
  expect(a(updated, 1).destruction).toBe(1)
})
