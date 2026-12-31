import { Object3D, PropertyBinding, type AnimationClip, type SkinnedMesh } from 'three'
import { validMotionClock } from '../motionClock.js'

type Scene = { scene: number; partial?: boolean; destroyedBase?: number }

const emitters = ['ambientParticles', 'ambientSprites', 'ambientMeshParticles', 'wotbGradientSprites',
  'attachmentStripes', 'wotbPathStripes', 'wotbSparseMeshes', 'wotbSpeedRates', 'wotbNestedRates',
  'wotbJointBursts', 'wotbDetachedRates', 'wotbDetachedMeshes']

function ready(node: Object3D, first: boolean, end: number) {
  const keys = node.userData.wotbAttachmentVisibility
  return Array.isArray(keys) && keys.length === 2 && keys[0]?.[0] === 0 && keys[0][1] === first
    && keys[1]?.[0] === end && keys[1][1] === !first
}

// This is a separate, explicit Added outcome with simultaneous particle
// stops. It must not replace or be silently chosen as the normal wreck.
export function validDestroyedIdle(scenes: Object3D[], preview: Scene, clips: AnimationClip[]) {
  const model = scenes[preview.scene]
  if (!model) return false
  const data = model.userData
  const proof = data.wotbDestroyedIdle
  const base = preview.destroyedBase
  if (base === undefined) return proof === undefined
  const support = data.wotbPreviewSupport
  if (!Number.isSafeInteger(base) || !scenes[base] || base === preview.scene || scenes[base].userData.wotbDestroyedIdle
      || proof?.schema !== 1 || preview.partial !== true || data.wotbCosmeticsPartial !== true
      || support?.schema !== 1 || support.partial !== true || support.actionPartial !== true
      || !Array.isArray(data.wotbPreviewAnimations) || data.wotbPreviewAnimations.length !== 1 || clips.length !== 1) return false
  const { draw, nextDraw, idle, branch, equivalentUntil: end } = proof
  const clip = clips[0], clock = clip.userData?.wotbMotionClock
  if (!Number.isSafeInteger(draw?.owner) || draw.ordinal !== 0 || !Number.isSafeInteger(draw.n)
      || draw.n < 1 || draw.value !== draw.n || nextDraw?.owner !== draw.owner || nextDraw.node !== draw.node
      || nextDraw.value !== undefined || nextDraw.n !== draw.n || nextDraw.ordinal !== 0 || !(nextDraw.at > 0 && nextDraw.at < end)
      || !Number.isSafeInteger(idle?.entity) || !Number.isSafeInteger(branch?.entity) || branch.entity === idle.entity
      || ![idle.state, branch.state].every(s => Number.isSafeInteger(s) && s >= 0) || branch.state === idle.state
      || !validMotionClock(clock, clip.duration) || clock.playbackRate !== 1 || clock.rewindOnFinish
      || branch.clip !== clip.name || clock.duration !== end || branch.duration !== end) return false
  if (!Array.isArray(proof.signals) || proof.signals.length !== 2 || proof.signals[0] !== 'TankDeadInBattle'
      || proof.signals[1] !== 'TankDeadInHangar' || !Array.isArray(proof.stops) || !proof.stops.length
      || !Number.isFinite(nextDraw.at) || nextDraw.entry === draw.entry
      || ![draw.node, draw.entry, nextDraw.entry].every(k => typeof k === 'string' && k)
      || !support.particles || typeof support.particles !== 'object' || Array.isArray(support.particles)
      || Object.keys(support.particles).length || support.unboundChannels !== 0) return false
  const owners = new Set<number>(), targets = new Set<number>()
  for (const stop of proof.stops) {
    if (!Number.isSafeInteger(stop?.owner) || owners.has(stop.owner)
        || !Array.isArray(stop.targets) || !stop.targets.length) return false
    owners.add(stop.owner)
    for (const id of stop.targets) {
      if (!Number.isSafeInteger(id) || targets.has(id)) return false
      targets.add(id)
    }
  }
  if (!owners.has(idle.entity) || !owners.has(branch.entity)) return false
  const schedule = data.wotbAttachmentMotion, cues = schedule?.[clip.name]
  if (!Array.isArray(cues) || Object.keys(schedule).length !== 1 || cues.length !== 1 || cues[0]?.at !== 0
      || cues[0].repeats !== 1 || cues[0].frameOffset !== undefined || cues[0].restartFrame !== undefined) return false
  const roles = new Map<string, Object3D>()
  let invalid = false
  model.traverse(node => {
    if (emitters.some(name => node.userData[name] !== undefined)) invalid = true
    const key = node.userData.wotbDestroyedRole
    if (key === undefined) return
    if (roles.has(key)) invalid = true
    roles.set(key, node)
  })
  const first = roles.get('branch'), last = roles.get('idle')
  if (invalid || roles.size !== 2 || !first || !last || !first.parent || first.parent !== last.parent
      || !ready(first, true, end) || !ready(last, false, end)) return false
  const joints = new Set<Object3D>()
  first.traverse(child => {
    const mesh = child as SkinnedMesh
    if (mesh.isSkinnedMesh) for (const bone of mesh.skeleton.bones) joints.add(bone)
  })
  for (const joint of joints) if (first.getObjectById(joint.id) !== joint) return false
  return !!clip.tracks.length && clip.tracks.every(track => {
    const bone = PropertyBinding.findNode(model, PropertyBinding.parseTrackName(track.name).nodeName)
    return bone instanceof Object3D && joints.has(bone)
  })
}
