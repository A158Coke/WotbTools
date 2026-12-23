import type { AnimationClip, AnimationMixer, Object3D } from 'three'
import { firstIndexAfter } from './seekPointer.js'

// Host adapters resolve the clock and sort cues once. A stop releases the
// binding, -1 loops indefinitely, and a positive count plays that many times.
export type MotionCue = { at: number; repeats: number }
export type VisibilityFrame = [at: number, visible: boolean]

const cueTime = (cue: MotionCue) => cue.at
const frameTime = (frame: VisibilityFrame) => frame[0]

export function sampleVisibility(frames: readonly VisibilityFrame[], seconds: number, initial = false) {
  const index = firstIndexAfter(frames, seconds, frameTime) - 1
  return index < 0 ? initial : frames[index][1]
}

type ScalarKey = readonly [seconds: number, value: number]
const keyTime = (key: ScalarKey) => key[0]

// Validated nonempty, strictly increasing property track. Hold the end keys.
export function sampleLinearTrack(keys: readonly ScalarKey[], seconds: number) {
  const right = firstIndexAfter(keys, seconds, keyTime)
  if (right === 0) return keys[0][1]
  const [at, value] = keys[right - 1]
  if (right === keys.length) return value
  const [end, next] = keys[right]
  return value + (next - value) * ((seconds - at) / (end - at))
}

// Each mixer belongs to one scene instance. The caller commits all its samples
// together with update(0), including on rewind and repeated camera passes.
export function bindMotionClip(
  mixer: AnimationMixer, clip: AnimationClip, cues: readonly MotionCue[],
  { duration = clip.duration, playbackRate = 1, rewindOnFinish = false } = {},
  bindingRoot?: Object3D,
) {
  const action = mixer.clipAction(clip, bindingRoot).play()
  action.paused = true
  return (seconds: number) => {
    const cue = cues[firstIndexAfter(cues, seconds, cueTime) - 1]
    if (!cue || cue.repeats === 0) {
      action.enabled = false
      return
    }
    action.enabled = true
    // A constant glTF channel can have a single key at t=0.
    if (duration === 0) return
    const finished = cue.repeats > 0 && seconds >= cue.at + duration * cue.repeats / playbackRate
    action.time = finished ? (rewindOnFinish ? 0 : duration)
      : (seconds - cue.at) * playbackRate % duration
  }
}
