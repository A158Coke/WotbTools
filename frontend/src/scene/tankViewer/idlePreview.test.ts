import * as THREE from 'three'
import { expect, it } from 'vitest'
import { setupAttachmentAnimation } from './cosmeticMotion.js'
import { setupCosmeticVisibility } from './cosmeticVisibility.js'
import { idlePlan } from './idlePreview.js'
import type { AttachmentPart, AppearanceSelection } from './appearance.js'

function sample() {
  const model = new THREE.Group(), root = new THREE.Group()
  model.add(root)
  model.userData.wotbPreviewSupport = { schema: 1, requiresIdleInput: true, partial: true, actionPartial: true }
  model.userData.wotbIdlePreview = {
    schema: 1, owner: 5, signal: 'example', repeat: 0, alternate: 3,
    draw: { owner: 2, n: 3, entry: 'stop', node: 'roll', ordinal: 0 },
    opening: { entity: 1, state: 1, clip: 'a' }, idle: { entity: 2, state: 0, clip: 'b' },
    branch: { entity: 3, state: 2, clip: 'c' },
  }
  model.userData.wotbAttachmentMotion = { a: [{ at: 0, repeats: 1 }], b: [{ at: 2, repeats: 1 }],
    c: [{ at: 0, repeats: 0 }] }
  const bones = ['a', 'b', 'c'].map((key, i) => {
    const bone = new THREE.Bone(), node = new THREE.Group(), mesh = new THREE.SkinnedMesh()
    bone.name = key
    mesh.bind(new THREE.Skeleton([bone]))
    node.userData.wotbIdleRole = ['opening', 'idle', 'branch'][i]
    node.userData.wotbAttachmentVisibility = i === 2 ? [[0, false]] : [[0, i === 0], [2, i !== 0]]
    root.add(node.add(bone, mesh))
    return bone
  })
  const clips = bones.map((bone, i) => {
    const duration = i + 2
    const clip = new THREE.AnimationClip(bone.name, duration, [
      new THREE.VectorKeyframeTrack(bone.name + '.position', [0, duration], [0, 0, 0, duration, 0, 0]),
    ])
    clip.userData.wotbMotionClock = { duration, playbackRate: 1, rewindOnFinish: false }
    return clip
  })
  const part: AttachmentPart = { file: 'x', anchor: null, matrix: [], states: {
    battle: { scene: 1, idlePreview: true, partial: true },
  } }
  const plan = (choice?: AppearanceSelection['attachmentIdleChoice']) => idlePlan(model, clips, part, 'battle', choice)
  return { model, root, bones, clips, part, plan }
}

it('only changes the selected session and returns to one final idle at the exact boundary', () => {
  const { model, root, clips, bones, plan } = sample()
  const original = structuredClone(model.userData)
  expect(plan()).toBeUndefined()
  for (const choice of ['alternate', 'repeat', undefined] as const) {
    const overrides = plan(choice)
    if (overrides === false) throw new Error('invalid fixture')
    const apply = setupCosmeticVisibility(model, undefined, overrides?.visibility)
    const motion = setupAttachmentAnimation(model, clips, undefined, overrides?.motion)!
    for (const t of [0, 1, 2, 4.999, 5, 5.5, 8.99, 9, 9.5, 40, 5.5, 2, 0]) {
      apply(t)
      motion.sample(t)
      const alternate = choice === 'alternate'
      const index = t < 2 ? 0 : alternate && t >= 5 && t < 9 ? 2 : 1
      const start = index === 0 ? 0 : index === 2 ? 5 : alternate && t >= 9 ? 9 : choice === 'repeat' && t >= 5 ? 5 : 2
      expect(root.children.map(node => node.visible)).toEqual([0, 1, 2].map(i => i === index))
      expect(bones[index].position.x).toBeCloseTo(Math.min(t - start, clips[index].duration), 5)
    }
    motion.dispose()
    expect(model.userData).toEqual(original)
  }
})

it('rejects incomplete schedules, foreign joints, conflicting clocks and forged selections', () => {
  for (const change of [
    x => { delete x.model.userData.wotbPreviewSupport.requiresIdleInput },
    x => { x.model.userData.wotbIdlePreview.draw.ordinal = 1 },
    x => { x.model.userData.wotbIdlePreview.alternate = 4 },
    x => { x.model.userData.wotbIdlePreview.branch.entity = 2 },
    x => { x.model.userData.wotbAttachmentMotion.b[0].at = 1 },
    x => { x.model.userData.wotbAttachmentMotion.c[0].repeats = 1 },
    x => { x.root.children[2].userData.wotbIdleRole = 'idle' },
    x => { x.root.children[2].userData.wotbAttachmentVisibility[0][1] = true },
    x => { x.clips[2].userData.wotbMotionClock = { duration: 4, playbackRate: 2, rewindOnFinish: false } },
    x => { x.clips[1].tracks[0].name = 'c.position' },
    x => { x.part.states!.battle!.partial = false },
    x => { x.model.userData.wotbTurretMotion = {} },
  ] as ((x: ReturnType<typeof sample>) => void)[]) {
    const x = sample()
    change(x)
    expect(x.plan('alternate')).toBe(false)
  }
  expect(sample().plan('bad' as 'repeat')).toBe(false)
})
