import type { AnimationClip, Object3D } from 'three'
import { validMotionClock } from '../motionClock.js'
import { hasIdleAlarm, type AttachmentPart, type AttachmentState } from './appearance.js'
import { ownsTracks } from './idlePreview.js'

type Role = { state: number; entity: number; members: number[]; clip: string; duration: number }
type Draw = { at: number; owner: number; entry: string; node: string; ordinal: number; n: number; value: number }
type Alarm = {
  schema: number; owner: number; entry: string; draw: Draw
  idle: Role; branch: Role; returnAt: number; nextDrawAt: number
}

const label = (v: unknown) => typeof v === 'string' && v.length > 0
const span = (v: number) => Number.isFinite(v) && v > 0 && v <= 120
const conflicts = ['wotbAttachmentRelayPeriod', 'wotbAttachmentLoopStart', 'wotbAttachmentOnce',
  'wotbAttachmentHideAt', 'wotbAttachmentParticleLoop', 'wotbPreviewDelay', 'wotbSpeedRates', 'wotbTurretMotion']

function supported(data: Object3D['userData'], part: AttachmentPart) {
  const s = data.wotbPreviewSupport
  return s?.schema === 1 && label(part.source) && s.source === part.source && s.requiresIdleAlarmInput === true
    && s.partial === true && s.actionPartial === true && s.unboundChannels === 0
    && s.particles && typeof s.particles === 'object' && !Array.isArray(s.particles) && !Object.keys(s.particles).length
    && !conflicts.some(k => data[k] !== undefined)
}

function validDraw({ owner, entry, draw }: Alarm) {
  return Number.isSafeInteger(owner) && draw?.owner === owner && [entry, draw.entry, draw.node].every(label)
    && new Set([entry, draw.entry, draw.node]).size === 3 && draw.ordinal === 0 && span(draw.at)
    && Number.isSafeInteger(draw.n) && draw.n >= 1 && draw.n <= 16 && draw.value === draw.n
}

function validRoles({ owner, idle, branch }: Alarm) {
  const seen = new Set([owner])
  for (const actor of [idle, branch]) {
    if (!actor || !label(actor.clip) || !span(actor.duration) || !Number.isSafeInteger(actor.state) || actor.state < 0
      || !Array.isArray(actor.members) || !actor.members.length || actor.members.length > 8
      || actor.members[0] !== actor.entity) return false
    for (const member of actor.members) {
      if (!Number.isSafeInteger(member) || seen.has(member)) return false
      seen.add(member)
    }
  }
  return idle.clip !== branch.clip && idle.state !== branch.state
}

function validTiming({ draw, branch, returnAt, nextDrawAt }: Alarm) {
  return returnAt === draw.at + branch.duration && nextDrawAt === returnAt + draw.at
    && draw.at < returnAt && returnAt < nextDrawAt
}

function validCues(data: Object3D['userData'], actor: Object3D, role: 'idle' | 'branch', plan: Alarm) {
  const waiting = role === 'idle', start = plan.draw.at, back = plan.returnAt
  const visibility = actor.userData.wotbAttachmentVisibility
  if (!Array.isArray(visibility) || visibility.length !== 3) return false
  const shown = [waiting, !waiting, waiting]
  for (const [i, at] of [0, start, back].entries()) {
    const row = visibility[i]
    if (!Array.isArray(row) || row.length !== 2 || row[0] !== at || row[1] !== shown[i]) return false
  }
  const cues = data.wotbAttachmentMotion[plan[role].clip], times = waiting ? [0, back] : [start]
  return Array.isArray(cues) && cues.length === times.length && times.every((at, i) =>
    cues[i]?.at === at && cues[i].repeats === (waiting ? -1 : 1) && Object.keys(cues[i]).length === 2)
}

function bound(model: Object3D, clips: AnimationClip[], role: 'idle' | 'branch', plan: Alarm) {
  const spec = plan[role]
  const actors = model.children[0].children.filter(n => n.userData.wotbIdleAlarmRole === role)
  const clip = clips.find(c => c.name === spec.clip)
  const clock = clip?.userData?.wotbMotionClock
  return actors.length === 1 && !!clip && validMotionClock(clock, clip.duration)
    && clock.duration === spec.duration && clock.playbackRate === 1 && !clock.rewindOnFinish
    && validCues(model.userData, actors[0], role, plan) && ownsTracks(model, actors[0], clip, spec.members.length)
}

function onlyRoleVisibility(model: Object3D) {
  const roles = new Set(model.children[0].children)
  let valid = true
  model.traverse(node => {
    const data = node.userData
    if (!roles.has(node) && (data.wotbAttachmentVisibility !== undefined || data.wotbIdleAlarmRole !== undefined)) valid = false
  })
  return valid
}

// The scene already contains every cue. Never draw a new value during playback.
export function validIdleAlarm(model: Object3D, clips: AnimationClip[], part: AttachmentPart,
  state: AttachmentState | undefined, sceneCount: number): boolean {
  const data = model.userData, plan: Alarm = data.wotbIdleAlarm
  if (state !== 'idle-alternate' || !part.states) {
    return plan === undefined && data.wotbPreviewSupport?.requiresIdleAlarmInput === undefined
  }
  if (!hasIdleAlarm(part, sceneCount) || plan?.schema !== 1 || !supported(data, part)
    || model.children.length !== 1 || model.children[0].children.length !== 2 || clips.length !== 2
    || !data.wotbAttachmentMotion || Object.keys(data.wotbAttachmentMotion).length !== 2) return false
  return onlyRoleVisibility(model) && validDraw(plan) && validRoles(plan) && validTiming(plan)
    && bound(model, clips, 'idle', plan) && bound(model, clips, 'branch', plan)
}
