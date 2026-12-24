import type { AnimationClip, AnimationMixer, Object3D } from 'three'
import { createReplayActions, type ReplayAction } from './playback/replayActions.js'
import { firstIndexAfter } from './seekPointer.js'

// Host adapters resolve the clock and sort cues once. A stop releases the
// binding, -1 loops indefinitely, and a positive count plays that many times.
export type MotionCue = { at: number; repeats: number }

export function visibilityActions(initial: Map<Object3D, boolean>, events: ReplayAction<Object3D, boolean>[],
  rigVisible?: (node: Object3D) => boolean) {
  const sample = createReplayActions(events)
  return (seconds: number) => {
    const state = sample(seconds)
    for (const [node, fallback] of initial) {
      node.visible = (state.get(node) ?? fallback) && (rigVisible?.(node) ?? true)
    }
  }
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

export type FadeTrack = { start: number; duration: number; hold: number }

export function fadeFactor(track: FadeTrack | undefined, t: number, outgoing: boolean) {
  if (!track) return 1
  const end = track.start + track.duration
  if (t > end + track.hold) return 1
  const progress = t >= end ? 1 : Math.max(0, (t - track.start) / track.duration)
  return outgoing ? 1 - progress : progress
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
  // The map's common one-cue case needs no queue. Re-entrant bindings
  // use the same cursor and stop semantics as the other discrete actions.
  const timeline = cues.length > 1 ? createReplayActions(cues.map(cue => ({
    key: clip, at: cue.at, value: cue.repeats === 0 ? null : cue,
  }))) : null
  return (seconds: number) => {
    const cue = timeline ? timeline(seconds).get(clip) : cues[0]
    if (!cue || seconds < cue.at || cue.repeats === 0) {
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
