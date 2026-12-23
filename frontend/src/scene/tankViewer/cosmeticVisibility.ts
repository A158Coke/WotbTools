import type { Object3D } from 'three'
import { sampleVisibility } from '../motionTimeline.js'
import type { VisibilityFrame } from '../motionTimeline.js'

export function setupCosmeticVisibility(root: Object3D, rigVisible?: (node: Object3D) => boolean) {
  const tracks: { node: Object3D; frames: VisibilityFrame[] }[] = []
  root.traverse(node => {
    const frames: unknown = node.userData.wotbAttachmentVisibility
    if (Array.isArray(frames) && frames.length && frames.every((key, i) => Array.isArray(key)
        && key.length === 2 && Number.isFinite(key[0]) && key[0] >= 0
        && typeof key[1] === 'boolean' && (i === 0 || key[0] > frames[i - 1][0]))) {
      tracks.push({ node, frames })
    }
  })
  function apply(elapsed: number) {
    for (const { node, frames } of tracks) {
      node.visible = sampleVisibility(frames, elapsed) && (rigVisible?.(node) ?? true)
    }
  }
  apply(0)
  return apply
}
