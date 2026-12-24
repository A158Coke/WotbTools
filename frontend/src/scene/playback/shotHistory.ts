import type { AgentPlaybackShot } from '../../api/agent-replay-facets.js'
import { TRAIL_FADE_SECS, TRAIL_HOLD_SECS } from '../battleFx.js'
import { legEndTimes, legSecsOf } from '../shotPath.js'
import { tracerSpanSecs } from './pure.js'

export function shotLegEnds(shot: AgentPlaybackShot) {
  return legEndTimes(legSecsOf(shot, tracerSpanSecs(shot.flight_secs)), shot.t_fire)
}

export function trailEnd(t1: number) {
  return t1 + TRAIL_HOLD_SECS + TRAIL_FADE_SECS
}
