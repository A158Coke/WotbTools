import type { AnimationClip, Object3D } from 'three'
import { relayCycle, validMotionClock } from '../motionClock.js'

type Turn = { at: number; frame: number; direction: number }
const MAX_CHANGES = 8192

// One observation is held until the viewer changes it. A new observation
// cannot affect alarms strictly before its timestamp. Record changes at
// alarm deadlines only, independent of render cadence or idle duration.
function history(period: number, threshold: number, duration: number) {
  const turns: Turn[] = []
  let last = -Infinity
  let full = false

  function frameAt(time: number) {
    let left = 0, right = turns.length
    while (left < right) {
      const mid = (left + right) >>> 1
      if (turns[mid].at <= time) left = mid + 1
      else right = mid
    }
    if (!left) return 0
    const turn = turns[left - 1]
    return Math.min(duration, Math.max(0, turn.frame + (time - turn.at) * turn.direction))
  }

  return {
    frameAt,
    reset() { turns.length = 0; last = -Infinity; full = false },
    observe(now: number, origin: number, angle: number) {
      // History lookups and repeated camera passes never edit the past.
      if (now < last || full) return
      last = now
      const tick = Math.max(1, relayCycle(now, origin, period))
      if (!Number.isSafeInteger(tick + 1) || origin + period <= origin) return
      const at = origin + (origin + tick * period < now ? tick + 1 : tick) * period
      if (!Number.isFinite(at) || at < now) return
      const degrees = Math.abs(angle % 360)
      const direction = !Number.isFinite(degrees) ? 0 : Math.min(degrees, 360 - degrees) >= threshold ? 1 : -1
      if (turns.at(-1)?.at === at) turns.pop()
      if (direction === (turns.at(-1)?.direction ?? 0)) return
      // Freeze at the limit. Never discard old poses or extrapolate a
      // stale direction through subsequent unrecorded changes.
      full = turns.length >= MAX_CHANGES
      turns.push({ at, frame: frameAt(at), direction: full ? 0 : direction })
    },
  }
}

function driverSettings(model: Object3D, clip: AnimationClip) {
  const data = model.userData.wotbTurretMotion
  if (data?.schema !== 1 || !data.bindings || typeof data.bindings !== 'object'
      || Array.isArray(data.bindings) || !Object.hasOwn(data.bindings, clip.name)
      || ['wotbAttachmentRelayPeriod', 'wotbAttachmentOnce', 'wotbAttachmentLoopStart']
        .some(key => model.userData[key] !== undefined)) return
  const { name } = clip
  const { period, thresholdDeg } = data.bindings[name] ?? {}
  if (!name || !Number.isFinite(period) || period <= 0 || !Number.isFinite(thresholdDeg)
      || thresholdDeg <= 0 || thresholdDeg > 180
      || Object.hasOwn(model.userData.wotbAttachmentMotion ?? {}, name)) return
  return { period, thresholdDeg }
}

export function turretMotion(model: Object3D, clips: AnimationClip[], clip: AnimationClip) {
  const input = driverSettings(model, clip)
  if (!input) return
  const matches = clips.filter(c => c.name === clip.name)
  if (matches.length !== 1 || matches[0] !== clip) return
  const clock = clip.userData?.wotbMotionClock
  if (!validMotionClock(clock, clip.duration) || clock.rewindOnFinish || clock.playbackRate !== 1) return
  const targets = new Set(clip.tracks.map(t => t.name))
  if (!targets.size || targets.size !== clip.tracks.length
      || clips.some(c => c !== clip && c.tracks.some(t => targets.has(t.name)))) return
  return history(input.period, input.thresholdDeg, clock.duration)
}
