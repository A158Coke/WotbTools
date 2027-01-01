import { PropertyBinding, type AnimationClip, type Object3D, type SkinnedMesh } from 'three'
import { validMotionClock } from '../motionClock.js'
import type { AttachmentPart, AttachmentState, AppearanceSelection } from './appearance.js'
import type { MotionCue } from '../motionTimeline.js'

type Choice = AppearanceSelection['attachmentIdleChoice']
export type IdlePlan = {
  motion: Record<string, MotionCue[]>
  visibility: Map<Object3D, [number, boolean][]>
}

const roles = ['opening', 'idle', 'branch'] as const

export function ownsTracks(root: Object3D, node: Object3D, clip: AnimationClip, expectedSkins?: number) {
  const joints = new Map<object, object>(), waiting = new Set<object>()
  const local = expectedSkins === undefined ? null : new Set<object>()
  node.traverse(child => {
    local?.add(child)
    const mesh = child as SkinnedMesh
    if (!mesh.isSkinnedMesh) return
    waiting.add(mesh.skeleton)
    for (const bone of mesh.skeleton?.bones ?? []) joints.set(bone, mesh.skeleton)
  })
  if (expectedSkins !== undefined && waiting.size !== expectedSkins) return false
  if (!clip.tracks.length) return false
  for (const track of clip.tracks) {
    const name = PropertyBinding.parseTrackName(track.name).nodeName
    const bone = PropertyBinding.findNode(root, name)
    const skin = bone && joints.get(bone)
    if (!skin) return false
    if (local && !local.has(bone)) return false
    waiting.delete(skin)
  }
  return expectedSkins === undefined || waiting.size === 0
}

function singleStart(cues: MotionCue[] | undefined, at: number, repeats: number) {
  return Array.isArray(cues) && cues.length === 1 && cues[0]?.at === at && cues[0].repeats === repeats
    && cues[0].restartFrame === undefined && cues[0].frameOffset === undefined
}

function initialVisibility(node: Object3D, start: number, idle: boolean) {
  const v = node.userData.wotbAttachmentVisibility
  return Array.isArray(v) && v.length === 2 && v[0]?.[0] === 0 && v[0][1] === !idle
    && v[1]?.[0] === start && v[1][1] === idle
}

// No choice leaves the proved prefix intact. Never edit the imported asset:
// separate mounts and later selections must not inherit another clock.
export function idlePlan(model: Object3D, clips: AnimationClip[], part: AttachmentPart,
  state: AttachmentState | undefined, choice: Choice): IdlePlan | false | undefined {
  const selector = state && part.states?.[state]
  const data = model.userData, support = data.wotbPreviewSupport
  const preview = data.wotbIdlePreview
  if (selector?.idlePreview === undefined && preview === undefined && support?.requiresIdleInput === undefined) return
  if (selector?.idlePreview !== true || selector.partial !== true || support?.schema !== 1 || support.requiresIdleInput !== true
      || support.partial !== true || support.actionPartial !== true || preview?.schema !== 1
      || clips.length !== 3 || model.children.length !== 1 || data.wotbAttachmentRelayPeriod !== undefined
      || data.wotbTurretMotion !== undefined || data.wotbAttachmentOnce !== undefined
      || data.wotbAttachmentLoopStart !== undefined || data.wotbAttachmentHideAt !== undefined) return false
  const { draw, repeat, alternate } = preview
  if (!Number.isSafeInteger(draw?.n) || draw.n < 1 || draw.n > 16 || draw.ordinal !== 0
      || draw.owner !== preview.idle?.entity || repeat !== 0 || alternate !== draw.n
      || !Number.isSafeInteger(preview.owner) || ![draw.node, draw.entry, preview.signal].every(s => typeof s === 'string' && s)) {
    return false
  }
  const nodes: Object3D[] = [], durations: number[] = []
  const names = new Set<string>(), entities = new Set([preview.owner]), states = new Set<number>()
  for (const role of roles) {
    const actor = preview[role]
    const clip = clips.find(c => c.name === actor?.clip)
    const clock = clip?.userData?.wotbMotionClock
    const matches = model.children[0].children.filter(child => child.userData.wotbIdleRole === role)
    if (matches.length !== 1 || !clip || !clip.name || names.has(clip.name)
        || !Number.isSafeInteger(actor.entity) || entities.has(actor.entity)
        || !Number.isSafeInteger(actor.state) || actor.state < 0 || states.has(actor.state)
        || !validMotionClock(clock, clip.duration) || clock.playbackRate !== 1 || clock.rewindOnFinish
        || !ownsTracks(model, matches[0], clip)) return false
    nodes.push(matches[0])
    durations.push(clock.duration)
    names.add(clip.name)
    entities.add(actor.entity)
    states.add(actor.state)
  }
  const [opening, idle, branch] = nodes
  const [start, wait, span] = durations
  const at = start + wait, back = at + span
  const schedule = data.wotbAttachmentMotion
  const hidden = branch.userData.wotbAttachmentVisibility
  if (!(start < at && at < back && Number.isFinite(back)) || !schedule || Object.keys(schedule).length !== 3
      || !singleStart(schedule[preview.opening.clip], 0, 1) || !singleStart(schedule[preview.idle.clip], start, 1)
      || !singleStart(schedule[preview.branch.clip], 0, 0)
      || !initialVisibility(opening, start, false) || !initialVisibility(idle, start, true)
      || !Array.isArray(hidden) || hidden.length !== 1 || hidden[0]?.[0] !== 0 || hidden[0][1] !== false) return false
  if (choice === undefined) return
  if (choice !== 'repeat' && choice !== 'alternate') return false
  const motion = { ...schedule }
  const visibility: IdlePlan['visibility'] = new Map()
  motion[preview.idle.clip] = [{ at: start, repeats: 1 }, { at: choice === 'repeat' ? at : back, repeats: 1 }]
  if (choice === 'alternate') {
    motion[preview.branch.clip] = [{ at, repeats: 1 }]
    visibility.set(idle, [[0, false], [start, true], [at, false], [back, true]])
    visibility.set(branch, [[0, false], [at, true], [back, false]])
  }
  return { motion, visibility }
}
