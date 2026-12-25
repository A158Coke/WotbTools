export type MotionClock = { duration: number; playbackRate: number; rewindOnFinish: boolean }
export type MotionCue = { at: number; repeats: number }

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
export function motionEnded(time: number, cue: MotionCue, clock: MotionClock, offset = 0) {
  if (cue.repeats <= 0) return false
  const remaining = clock.duration * cue.repeats - offset
  return remaining <= 0 || (clock.playbackRate > 0 && time >= cue.at + remaining / clock.playbackRate)
}

export function motionSeconds(time: number, cue: MotionCue, clock: MotionClock, offset = 0) {
  if (motionEnded(time, cue, clock, offset)) return clock.rewindOnFinish ? 0 : clock.duration
  return (offset + (time - cue.at) * clock.playbackRate) % clock.duration
}
