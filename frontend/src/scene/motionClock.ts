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
