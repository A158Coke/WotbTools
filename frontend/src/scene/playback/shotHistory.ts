import type { AgentPlaybackShot } from '../../api/agent-replay-facets.js'
import { TRAIL_FADE_SECS, TRAIL_HOLD_SECS } from '../battleFx.js'
import { legEndTimes, legSecsOf } from '../shotPath.js'
import { tracerSpanSecs } from './pure.js'
import { createReplayActions, type ReplayAction } from './replayActions.js'

export function shotLegEnds(shot: AgentPlaybackShot) {
  return legEndTimes(legSecsOf(shot, tracerSpanSecs(shot.flight_secs)), shot.t_fire)
}

export function trailEnd(t1: number) {
  return t1 + TRAIL_HOLD_SECS + TRAIL_FADE_SECS
}

// The original index is both identity and deterministic seed. Flight duration
// can span several ricochet legs, so a fixed lookback can miss live shots.
export function shotHistory(shots: readonly AgentPlaybackShot[]) {
  const events: ReplayAction<number, number[]>[] = []
  shots.forEach((shot, key) => {
    const ends = shotLegEnds(shot)
    events.push({ at: shot.t_fire, key, value: ends })
    events.push({ at: trailEnd(ends[ends.length - 1]), key, value: null })
  })
  return createReplayActions(events)
}
