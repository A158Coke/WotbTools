import type { AnimationClip, Object3D } from 'three'
import type { AttachmentPart, AttachmentState } from './appearance.js'
import { validMotionClock } from '../motionClock.js'

// Only this explicitly selected state supplies all three neutral controls.
// Never interpret a missing channel in the ordinary battle as zero.
export function validRestPreview(model: Object3D, clips: AnimationClip[], part: AttachmentPart,
  state: AttachmentState | undefined, sceneCount: number) {
  const data = model.userData, proof = data.wotbRestPreview, support = data.wotbPreviewSupport
  if (state !== 'battle-rest' || !part.states) {
    return proof === undefined && support?.requiresRestInputs === undefined
  }
  const neutral = part.states[state], battle = part.states.battle
  if (!neutral || neutral.partial !== true || !battle || !('scene' in battle) || !('scene' in neutral)
      || 'file' in neutral || 'file' in battle
      || !Number.isSafeInteger(battle.scene) || battle.scene < 0 || battle.scene >= sceneCount
      || !Number.isSafeInteger(neutral.scene) || neutral.scene < 0 || neutral.scene >= sceneCount
      || neutral.scene === battle.scene || proof?.schema !== 1 || proof.signal !== 'TankAliveInBattle'
      || support?.schema !== 1 || support.requiresRestInputs !== true || support.partial !== true || support.actionPartial !== true
      || clips.length !== 2 || !Array.isArray(proof.observations) || proof.observations.length !== 3) return false
  const { observations, opening, idle, nextDraw, receivers } = proof
  if (!Number.isSafeInteger(opening?.owner) || opening.owner !== idle?.owner || opening.clip === idle.clip
      || !Number.isSafeInteger(opening.entity) || !Number.isSafeInteger(idle.entity) || opening.entity === idle.entity
      || opening.at !== 0 || opening.repeats !== 1 || idle.at !== opening.duration || idle.repeats !== -1
      || nextDraw?.owner !== opening.owner || !Number.isFinite(nextDraw.at) || nextDraw.at <= idle.at) return false
  if (!Array.isArray(receivers) || receivers.length !== 2 || !Number.isSafeInteger(proof.selector?.owner)
      || proof.selector.owner === opening.owner || !receivers.some(r => r?.owner === proof.selector.owner)
      || !receivers.every(r => r?.at === 0 && typeof r.entry === 'string' && r.entry)) return false
  const receiver = receivers.find(r => r.owner === opening.owner)
  if (!receiver) return false
  const nodes = new Set<string>()
  const reads = new Set(['GetGunAngle', 'GetTurretAngle', 'GetSpeed'])
  for (const row of observations) {
    if (row?.owner !== opening.owner || row.ordinal !== 0 || row.at !== 0 || row.value !== 0
        || row.entry !== receiver.entry || typeof row.node !== 'string' || !row.node || nodes.has(row.node)
        || !reads.delete(row.function)) return false
    nodes.add(row.node)
  }
  for (const role of [opening, idle]) {
    const clip = clips.find(c => c.name === role.clip)
    const clock = clip?.userData?.wotbMotionClock
    const cues = data.wotbAttachmentMotion?.[role.clip]
    if (!clip || !validMotionClock(clock, clip.duration) || clock.playbackRate !== 1 || clock.rewindOnFinish
        || clock.duration !== role.duration || !Array.isArray(cues) || cues.length !== 1
        || cues[0]?.at !== role.at || cues[0].repeats !== role.repeats
        || cues[0].restartFrame !== undefined || cues[0].frameOffset !== undefined) return false
  }
  return true
}
