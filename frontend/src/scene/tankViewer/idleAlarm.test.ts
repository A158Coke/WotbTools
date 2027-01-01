import * as THREE from 'three'
import { expect, it } from 'vitest'
import { setupAttachmentAnimation } from './cosmeticMotion.js'
import { setupCosmeticVisibility } from './cosmeticVisibility.js'
import { validIdleAlarm } from './idleAlarm.js'
import {
  attachmentInGarage, attachmentPreviewStates, camouflagePreviewStates, selectAppearancePreviewState,
  type AttachmentPart,
} from './appearance.js'

function sample() {
  const model = new THREE.Group(), root = new THREE.Group()
  model.add(root)
  const part: AttachmentPart = {
    anchor: 'hull', file: 'part.glb', source: '~res:/example.sc2', matrix: [], states: {
      idle: { scene: 0 }, 'alarm-clock': { scene: 1 }, 'idle-alternate': { scene: 2, partial: true },
    },
  }
  const proof = {
    schema: 1, owner: 1, entry: 'activate', returnAt: 7, nextDrawAt: 9,
    draw: { at: 2, owner: 1, entry: 'alarm', node: 'roll', n: 4, value: 4, ordinal: 0 },
    idle: { state: 1, entity: 2, members: [2, 3], clip: 'idle', duration: 3 },
    branch: { state: 2, entity: 4, members: [4, 5], clip: 'action', duration: 5 },
  }
  const support = { schema: 1, source: part.source, actionPartial: true, unboundChannels: 0,
    requiresIdleAlarmInput: true, partial: true, particles: {} }
  const motion = { idle: [{ at: 0, repeats: -1 }, { at: 7, repeats: -1 }], action: [{ at: 2, repeats: 1 }] }
  Object.assign(model.userData, { wotbIdleAlarm: proof, wotbPreviewSupport: support, wotbAttachmentMotion: motion })
  const bones: THREE.Bone[][] = []
  const clips = [proof.idle, proof.branch].map(({ clip, members, duration }, index) => {
    const node = new THREE.Group(), idle = index === 0
    node.userData.wotbIdleAlarmRole = idle ? 'idle' : 'branch'
    node.userData.wotbAttachmentVisibility = [[0, idle], [2, !idle], [7, idle]]
    root.add(node)
    const joints = members.map(id => {
      const bone = new THREE.Bone(), mesh = new THREE.SkinnedMesh()
      bone.name = 'joint' + id
      mesh.bind(new THREE.Skeleton([bone]))
      node.add(mesh, bone)
      return bone
    })
    bones.push(joints)
    const animation = new THREE.AnimationClip(clip, duration, joints.map(bone =>
      new THREE.VectorKeyframeTrack(bone.name + '.position', [0, duration], [0, 0, 0, duration, 0, 0])))
    animation.userData.wotbMotionClock = { duration, playbackRate: 1, rewindOnFinish: false }
    return animation
  })
  const valid = () => validIdleAlarm(model, clips, part, 'idle-alternate', 3)
  return { model, root, part, proof, motion, clips, bones, valid, support }
}

it('only offers a correctly registered timed example for an explicit attachment choice', () => {
  const { part, model, clips } = sample()
  const states = attachmentPreviewStates([part])
  expect(states).toContain('idle-alternate')
  expect(selectAppearancePreviewState(states, true)).toBe('idle')
  expect(selectAppearancePreviewState(['idle-alternate'], false)).toBeUndefined()
  expect(selectAppearancePreviewState(states, false, 'idle-alternate')).toBe('idle-alternate')
  expect(attachmentInGarage('idle-alternate', true)).toBe(true)
  expect(camouflagePreviewStates({ preview: { states: { 'idle-alternate': { scene: 0 } } } })).toEqual([])
  expect(validIdleAlarm(model, clips, part, 'idle', 3)).toBe(false)
  const old = structuredClone(part)
  delete old.states!['idle-alternate']
  expect(attachmentPreviewStates([part, old])).not.toContain('idle-alternate')
  expect(validIdleAlarm(new THREE.Group(), [], old, 'idle', 2)).toBe(true)
})

it('restarts both idle skins at the return edge without taking another draw or changing another instance', () => {
  const x = sample(), other = sample()
  expect(x.valid()).toBe(true)
  const animation = setupAttachmentAnimation(x.model, x.clips)!
  const visible = setupCosmeticVisibility(x.model)
  const read = (t: number) => {
    visible(t)
    animation.sample(t)
    const action = t >= 2 && t < 7
    const local = action ? t - 2 : (t >= 7 ? t - 7 : t) % 3
    expect(x.root.children.map(n => n.visible)).toEqual([!action, action])
    const drawn: THREE.Bone[] = []
    x.model.traverseVisible(node => {
      if (node instanceof THREE.SkinnedMesh) drawn.push(...node.skeleton.bones)
    })
    expect(drawn).toEqual(x.bones[Number(action)])
    for (const bone of x.bones[Number(action)]) expect(bone.position.x).toBeCloseTo(local, 5)
  }
  const times = [0, 1.99, 2, 2.001, 6.999, 7, 7.001, 9, 11.5, 60]
  for (const t of [...times, ...times.slice().reverse()]) read(t)
  expect(other.bones.flat().every(b => b.position.x === 0)).toBe(true)
  animation.dispose()
})

it('rejects extra visibility tracks on ancestors and every branch mesh', () => {
  for (const where of ['scene', 'root', 'meshes']) {
    const x = sample(), branch = x.root.children[1]
    const targets = where === 'meshes' ? branch.children.filter(node => node instanceof THREE.SkinnedMesh)
      : [where === 'root' ? x.root : x.model]
    expect(targets.length).toBeGreaterThan(0)
    for (const target of targets) target.userData.wotbAttachmentVisibility = [[0, false]]
    setupCosmeticVisibility(x.model)(3)
    let count = 0
    x.model.traverseVisible(node => { if (node instanceof THREE.SkinnedMesh) count++ })
    expect(branch.visible).toBe(true)
    expect(count).toBe(0)
    expect(x.valid(), where).toBe(false)
  }
})

it('rejects stale sources, shared actors, competing timelines and invalid repeated registrations', () => {
  for (const edit of [
    x => { x.part.source = 'another' },
    x => { delete x.part.states!.idle },
    x => { x.part.states!['alarm-clock'] = { scene: 2 } },
    x => { x.part.states!.battle = { scene: 2 } },
    x => { x.part.states!['idle-alternate'] = { scene: 9, partial: true } },
    x => { x.part.states!['idle-alternate']!.partial = false },
    x => { x.proof.draw.value = 0 },
    x => { x.proof.draw.entry = 'activate' },
    x => { x.proof.draw.owner = 7 },
    x => { x.proof.draw.at = NaN },
    x => { x.proof.nextDrawAt++ },
    x => { x.proof.returnAt++ },
    x => { x.proof.branch.members[1] = 3 },
    x => { x.proof.idle.members.pop() },
    x => { x.clips[1].tracks[0].name = x.clips[0].tracks[0].name },
    x => { x.clips[1].tracks.pop() },
    x => { x.support.particles = [] },
    x => { x.clips[1].userData.wotbMotionClock = { duration: 5, playbackRate: 2, rewindOnFinish: false } },
    x => { x.root.children[0].userData.wotbAttachmentVisibility.pop() },
    x => { x.motion.idle[1].at++ },
    x => { x.model.userData.wotbAttachmentRelayPeriod = 7 },
    x => { x.support.unboundChannels = 1 },
  ] satisfies ((x: ReturnType<typeof sample>) => void)[]) {
    const x = sample()
    edit(x)
    expect(x.valid()).toBe(false)
  }
})
