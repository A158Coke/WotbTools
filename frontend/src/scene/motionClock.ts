export type MotionClock = { duration: number; playbackRate: number; rewindOnFinish: boolean }
export type MotionCue = { at: number; repeats: number; frameOffset?: number; restartFrame?: number }

export function validMotionCue(value: unknown, clock?: MotionClock): value is MotionCue {
  if (!value || typeof value !== 'object') return false
  const { at, repeats, frameOffset, restartFrame } = value as MotionCue
  if (!Number.isFinite(at) || at < 0 || !Number.isSafeInteger(repeats) || repeats < -1) return false
  if (frameOffset === undefined && restartFrame === undefined) return true
  if (!clock || !validMotionClock(clock) || repeats !== 1) return false
  return [frameOffset, restartFrame].every(frame => frame === undefined || (Number.isFinite(frame)
    && frame >= 0 && frame < clock.duration && at + (clock.duration - frame) / clock.playbackRate > at))
}

export function validMotionClock(value: unknown, lastKey = 0): value is MotionClock {
  if (!value || typeof value !== 'object') return false
  const { duration, playbackRate, rewindOnFinish } = value as MotionClock
  return Number.isFinite(duration) && duration > 0 && duration + 1e-4 >= lastKey
    && Number.isFinite(playbackRate) && playbackRate > 0
    && Number.isFinite(duration / playbackRate) && duration / playbackRate > 0
    && typeof rewindOnFinish === 'boolean'
}

// Use the scheduled host deadline. Subtracting the cue first and then
// multiplying by rate can round down just as the completion event fires.
export function motionEnded(time: number, cue: MotionCue, clock: MotionClock, offset = cue.frameOffset ?? 0) {
  if (cue.repeats <= 0 || cue.restartFrame !== undefined) return false
  const remaining = clock.duration * cue.repeats - offset
  return remaining <= 0 || (clock.playbackRate > 0 && time >= cue.at + remaining / clock.playbackRate)
}

export function motionSeconds(time: number, cue: MotionCue, clock: MotionClock, offset = cue.frameOffset ?? 0) {
  // An authored 15 + 6 completion pair first seeks in clip seconds,
  // then restarts. The intro runs once, subsequent periods omit it.
  if (cue.restartFrame !== undefined) {
    const deadline = cue.at + (clock.duration - offset) / clock.playbackRate
    if (time >= deadline) {
      const period = (clock.duration - cue.restartFrame) / clock.playbackRate
      let cycle = Math.floor((time - deadline) / period)
      if (deadline + cycle * period > time) cycle--
      else if (deadline + (cycle + 1) * period <= time) cycle++
      return cue.restartFrame + (time - (deadline + cycle * period)) * clock.playbackRate
    }
  }
  if (motionEnded(time, cue, clock, offset)) return clock.rewindOnFinish ? 0 : clock.duration
  const frame = offset + (time - cue.at) * clock.playbackRate
  return cue.repeats === 1 ? Math.min(frame, clock.duration) : frame % clock.duration
}

export function validRelayPeriod(period: unknown, schedule: unknown): period is number {
  if (typeof period !== 'number' || !(period > 0) || !Number.isFinite(2 * period)
      || !schedule || typeof schedule !== 'object' || Array.isArray(schedule)) return false
  const tracks = Object.values(schedule)
  return tracks.length > 0 && tracks.every(track => {
    if (!Array.isArray(track) || track.length !== 2) return false
    const [first, next] = track
    return validMotionCue(first) && validMotionCue(next)
      && first.at < period && next.at === period + first.at && next.at < 2 * period
      && first.repeats !== 0 && first.repeats === next.repeats
  })
}

// A relay repeats the second pass. Nested switches activated only on Added
// must not rewind to their initial selection on every subsequent cycle.
export function relaySeconds(elapsed: number, period: number | null) {
  if (period === null || elapsed < 2 * period) return elapsed
  // At an exact repeat, e.g. 5 * 0.1, % can land just before the boundary.
  const boundary = Math.round(elapsed / period) * period
  return (elapsed < boundary ? 2 * period : period) + (elapsed - boundary)
}
