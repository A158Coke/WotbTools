import { AnimationClip, Group } from 'three'
import { expect, it } from 'vitest'
import { validRestPreview } from './restPreview.js'
import { selectAppearancePreviewState, type AttachmentPart } from './appearance.js'

function trial() {
  const model = new Group()
  const support = { schema: 1, requiresRestInputs: true, partial: true, actionPartial: true }
  const opening = { owner: 1, entity: 2, clip: 'intro', duration: 5, at: 0, repeats: 1 }
  const idle = { owner: 1, entity: 3, clip: 'idle', duration: 3, at: 5, repeats: -1 }
  const clips = [opening, idle].map(({ clip, duration }) => {
    const animation = new AnimationClip(clip, duration, [])
    animation.userData.wotbMotionClock = { duration, playbackRate: 1, rewindOnFinish: false }
    return animation
  })
  const proof = { schema: 1, signal: 'TankAliveInBattle', opening, idle, nextDraw: { owner: 1, at: 8 },
    selector: { owner: 4 }, receivers: [{ owner: 4, entry: 'select', at: 0 }, { owner: 1, entry: 'begin', at: 0 }],
    observations: ['GetGunAngle', 'GetTurretAngle', 'GetSpeed'].map((fn, i) => ({
      owner: 1, entry: 'begin', ordinal: 0, at: 0, value: 0, node: String(i), function: fn,
    })) }
  const part: AttachmentPart = { file: 'example', anchor: null, matrix: [], states: {
    battle: { scene: 1 }, 'battle-rest': { scene: 2, partial: true },
  } }
  model.userData = { wotbPreviewSupport: support, wotbRestPreview: proof,
    wotbAttachmentMotion: { intro: [{ at: 0, repeats: 1 }], idle: [{ at: 5, repeats: -1 }] } }
  return { proof, part, model, support, clips }
}

it('keeps the stationary example opt-in even if the regular battle is unavailable', () => {
  expect(selectAppearancePreviewState(['battle-rest'], false)).toBeUndefined()
  expect(selectAppearancePreviewState(['battle-rest', 'battle'], false)).toBe('battle')
  expect(selectAppearancePreviewState(['battle-rest', 'battle'], false, 'battle-rest')).toBe('battle-rest')
  const x = trial()
  expect(validRestPreview(x.model, x.clips, x.part, 'battle-rest', 3)).toBe(true)
  expect(validRestPreview(x.model, x.clips, x.part, 'battle', 3)).toBe(false)
  expect(validRestPreview(new Group(), [], x.part, 'battle', 3)).toBe(true)
})

it('rejects mixed signals, repeated or absent inputs and incorrect clock or limitation flags', () => {
  for (const change of [
    x => { x.proof.observations[0].value = 1 },
    x => { x.proof.observations[1].entry = 'select' },
    x => { x.proof.observations[1].function = 'GetSpeed' },
    x => { x.proof.observations[1].node = '0' },
    x => { x.proof.observations.pop() },
    x => { x.proof.receivers.pop() },
    x => { x.proof.idle.at = 6 },
    x => { x.proof.nextDraw.at = 0 },
    x => { x.model.userData.wotbAttachmentMotion.idle[0].repeats = 1 },
    x => { x.support.actionPartial = false },
    x => { x.part.states!.battle = { scene: 2 } },
    x => { x.part.states!.battle = { scene: -1 } },
    x => { x.part.states!.battle = { scene: 3 } },
    x => { delete x.part.states!.battle },
  ] as ((x: ReturnType<typeof trial>) => void)[]) {
    const x = trial()
    change(x)
    expect(validRestPreview(x.model, x.clips, x.part, 'battle-rest', 3)).toBe(false)
  }
})
