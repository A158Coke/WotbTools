import type { Object3D } from 'three'
import { relayCycle, validRelayPeriod } from '../motionClock.js'
import { firstIndexAfter } from '../seekPointer.js'
import { visibilityActions } from '../motionTimeline.js'
import type { ReplayAction } from '../playback/replayActions.js'

export function setupCosmeticVisibility(root: Object3D, rigVisible?: (node: Object3D) => boolean,
  overrides?: ReadonlyMap<Object3D, [number, boolean][]>) {
  const initial = new Map<Object3D, boolean>()
  const events: ReplayAction<Object3D, boolean>[] = []
  root.traverse(node => {
    const frames: unknown = overrides?.get(node) ?? node.userData.wotbAttachmentVisibility
    if (Array.isArray(frames) && frames.length && frames.every((key, i) => Array.isArray(key)
        && key.length === 2 && Number.isFinite(key[0]) && key[0] >= 0
        && typeof key[1] === 'boolean' && (i === 0 || key[0] > frames[i - 1][0]))) {
      initial.set(node, false)
      for (const [at, value] of frames) events.push({ at, key: node, value })
    }
  })
  const apply = visibilityActions(initial, events, rigVisible)
  apply(0)
  const { wotbAttachmentRelayPeriod: period, wotbAttachmentMotion: schedule } = root.userData
  if (!validRelayPeriod(period, schedule)) return (now: number, origin = 0) => apply(now - origin)

  // Only discrete state matters here. Recover the first-pass offset of
  // each repeated key rather than subtracting the period from e.g. 18.6.
  const keys = [...new Set(events.map(event => event.at))].sort((a, b) => a - b)
  const first = keys.filter(at => at < period)
  const offsets = new Map(first.map(at => [period + at, at]))
  const repeat = keys.filter(at => at >= period).map(at => ({ at, delay: offsets.get(at) ?? at - period }))
  return (now: number, origin = 0) => {
    const cycle = relayCycle(now, origin, period)
    if (cycle < 1) {
      const end = firstIndexAfter(first, now, at => origin + at)
      apply(first[end - 1] ?? -1)
      return
    }
    const end = firstIndexAfter(repeat, now, key => origin + (cycle * period + key.delay))
    // Added-only branches hold their final value across all repeats.
    apply(repeat[end - 1]?.at ?? period)
  }
}
