import type { Object3D } from 'three'
import { relaySeconds, validRelayPeriod } from '../motionClock.js'
import { visibilityActions } from '../motionTimeline.js'
import type { ReplayAction } from '../playback/replayActions.js'

export function setupCosmeticVisibility(root: Object3D, rigVisible?: (node: Object3D) => boolean) {
  const initial = new Map<Object3D, boolean>()
  const events: ReplayAction<Object3D, boolean>[] = []
  root.traverse(node => {
    const frames: unknown = node.userData.wotbAttachmentVisibility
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
  if (!validRelayPeriod(period, schedule)) return apply
  return (seconds: number) => apply(relaySeconds(seconds, period))
}
