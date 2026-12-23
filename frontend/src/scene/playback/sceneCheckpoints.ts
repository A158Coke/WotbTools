import type { AgentPlaybackShot } from '../../api/agent-replay-facets.js'
import { createReplayActions, type ReplayAction } from './replayActions.js'
import { shotLegEnds, trailEnd } from './shotHistory.js'
import { mapTimeAt, type MapBattlePeriod } from './mapEffectClock.js'

type Timed = { t: number }
interface Sources {
  shots: readonly AgentPlaybackShot[]
  kills: readonly (Timed & { victim_eid: number })[]
  vehicles: readonly { eid: number; team?: number | null }[]
  periods: readonly MapBattlePeriod[]
  damage: readonly Timed[]
  bursts: readonly Timed[]
  destruction: readonly { clock: number }[]
}

type Cursor = 'shots' | 'kills' | 'team1' | 'team2' | 'damage' | 'bursts' | 'destruction' | 'period'
type Command = ReplayAction<Cursor | number, number | number[]>

function scheduleKills(commands: Command[], { kills, vehicles }: Sources) {
  const teams = new Map(vehicles.map(v => [v.eid, v.team]))
  let team1 = 0, team2 = 0
  kills.forEach(({ t: at, victim_eid }, index) => {
    commands.push({ at, key: 'kills', value: index + 1 })
    const victim = teams.get(victim_eid)
    if (victim === 1) commands.push({ at, key: 'team2', value: ++team2 })
    if (victim === 2) commands.push({ at, key: 'team1', value: ++team1 })
  })
}

// Input event streams are in replay order. All cursors point past the last
// event at T. Numeric keys are live shot identities, including fading trails.
function compile(rows: Sources) {
  const commands: Command[] = []
  rows.shots.forEach((shot, index) => {
    const ends = shotLegEnds(shot)
    commands.push({ at: shot.t_fire, key: 'shots', value: index + 1 },
      { at: shot.t_fire, key: index, value: ends },
      { at: trailEnd(ends[ends.length - 1]), key: index, value: null })
  })
  scheduleKills(commands, rows)
  for (const key of ['damage', 'bursts'] as const) {
    rows[key].forEach((event, i) => commands.push({ at: event.t, key, value: i + 1 }))
  }
  rows.destruction.forEach((event, i) => commands.push({ at: event.clock, key: 'destruction', value: i + 1 }))
  let start = Infinity
  const periods = rows.periods
  periods.forEach((period, index) => {
    if (period?.period !== 3 || !Number.isFinite(period.clock)) return
    start = Math.min(start, period.clock)
    commands.push({ at: period.clock, key: 'period', value: index })
  })
  const sample = createReplayActions(commands)
  return (time: number) => {
    const active = sample(time)
    const cursor = (key: Cursor) => {
      const value = active.get(key)
      return typeof value === 'number' ? value : 0
    }
    const timer = active.has('period') ? periods[cursor('period')] : undefined
    const shots = new Map<number, number[]>()
    for (const [id, value] of active) {
      if (typeof id === 'number' && Array.isArray(value)) shots.set(id, value)
    }
    return {
      time, shots, shotPtr: cursor('shots'), damage: cursor('damage'), bursts: cursor('bursts'),
      kills: cursor('kills'), team1: cursor('team1'), team2: cursor('team2'),
      destruction: cursor('destruction'), mapTime: mapTimeAt(time, start, timer),
    }
  }
}

export type SceneCheckpoint = ReturnType<ReturnType<typeof compile>>

// One owner per scene. A new canonical death fold or late map build replaces
// a source array. Discard all dependent snapshots together in that case.
export function createSceneCheckpoints() {
  let cache: { streams: WeakMap<object, number>[]; sample: ReturnType<typeof compile> } | undefined
  const keys = ['shots', 'kills', 'vehicles', 'periods', 'damage', 'bursts', 'destruction'] as const
  return (rows: Sources, time: number): SceneCheckpoint => {
    const previous = cache
    if (!previous || keys.some((key, i) => previous.streams[i].get(rows[key]) !== rows[key].length)) {
      // The destruction rows can own meshes from a previous quality build.
      // Track identity without pinning the old scene to the replay data.
      const streams = keys.map(key => new WeakMap<object, number>([[rows[key], rows[key].length]]))
      cache = { streams, sample: compile(rows) }
    }
    return cache!.sample(time)
  }
}
