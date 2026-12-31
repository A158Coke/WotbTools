import * as THREE from 'three'
import { expect, it } from 'vitest'
import { validDestroyedIdle } from './destroyedIdle.js'
import { attachmentPreviewStates, camouflagePreviewStates, selectAppearancePreviewState } from './appearance.js'

function mounted() {
  const source = { source: '3d/Tanks/Customization/shell.sc2.dvpl', item: 'shell', slot: 'side' }
  const emitter = (id: number) => ({ id, name: 'smoke' + id, particle: true, children: [] })
  function owner(id: number, targets: number[], shot = false) {
    const children = targets.map(emitter)
    const signals = shot ? ['OnShoot'] : ['', 'TankDeadInBattle', 'TankDeadInHangar']
    const actions = children.flatMap(child => signals.map(signal => ({
      'act.event': signal ? 2 : 1, 'act.type': !signal || shot ? 1 : 4, 'act.entityName': 'socket->' + child.name,
      'act.userEventId': signal, 'act.stopAfterNRepeats': signal ? 1 : -1, 'act.delay': 0,
      'act.delayVariation': 0, 'act.stopWhenEmpty': false, 'act.stateActivated': -1, 'act.eventToTrigger': '',
    })))
    return { id, name: 'actor' + id, particle: false, actions,
      children: [{ id: 100 + id, name: 'socket', particle: false, children }] }
  }
  const first = owner(5, [88, 89]), last = owner(9, [77]), shot = owner(6, [55], true), other = owner(1, [71])
  const controller = { id: 2, name: 'switch', particle: false, children: [last, first, shot] }
  const mount = { schema: 1, ...source, roots: [controller, other] }
  return { source, mount, first, last, other, shot }
}

function fixture() {
  const authored = mounted()
  const base = new THREE.Group(), demo = new THREE.Group(), first = new THREE.Group(), last = new THREE.Group()
  const bone = new THREE.Bone(), mesh = new THREE.SkinnedMesh()
  bone.name = 'joint'
  first.add(bone, mesh)
  mesh.bind(new THREE.Skeleton([bone]))
  demo.add(first, last)
  first.userData = { name: 'actor5', wotbDestroyedRole: 'branch', wotbAttachmentVisibility: [[0, true], [5, false]] }
  last.userData = { name: 'actor9', wotbDestroyedRole: 'idle', wotbAttachmentVisibility: [[0, false], [5, true]] }
  const clip = new THREE.AnimationClip('idle', 5, [
    new THREE.VectorKeyframeTrack('joint.position', [0, 5], [0, 0, 0, 1, 0, 0]),
  ])
  clip.userData.wotbMotionClock = { duration: 5, playbackRate: 1, rewindOnFinish: false }
  const draw = { owner: 2, entry: 'added', node: 'roll', ordinal: 0, n: 3, value: 3 }
  const proof = { schema: 1, ...authored.source, draw, idle: { entity: 9, state: 0 }, branch: { entity: 5, state: 2, clip: 'idle', duration: 5 },
    nextDraw: { owner: 2, entry: 'alarm', ordinal: 0, node: 'roll', n: 3, at: 3 }, equivalentUntil: 5,
    signals: ['TankDeadInBattle', 'TankDeadInHangar'], stops: [
      { owner: 1, targets: [71] }, { owner: 5, targets: [88, 89] }, { owner: 9, targets: [77] }] }
  demo.userData = { wotbMountedActions: authored.mount, wotbDestroyedIdle: proof, wotbCosmeticsPartial: true, wotbPreviewAnimations: [0],
    wotbPreviewSupport: { schema: 1, partial: true, actionPartial: true, particles: {}, unboundChannels: 0 },
    wotbAttachmentMotion: { idle: [{ at: 0, repeats: 1 }] } }
  const preview = { scene: 1, partial: true, destroyedBase: 0 }
  return { base, demo, first, last, mesh, proof, authored, preview, check: () => validDestroyedIdle([base, demo], preview, [clip]) }
}

it('keeps the Added example optional and exclusive to a separate paint state', () => {
  const states = { destroyed: { scene: 3 }, 'destroyed-idle': { scene: 5, partial: true } }
  expect(attachmentPreviewStates([{ file: 'body.glb', matrix: [], anchor: null, states }])).toEqual(['destroyed'])
  expect(camouflagePreviewStates({ preview: { states } })).toEqual(['destroyed', 'destroyed-idle'])
  expect(selectAppearancePreviewState(['destroyed-idle'], false)).toBeUndefined()
  states['destroyed-idle'].scene = 3
  expect(camouflagePreviewStates({ preview: { states } })).toEqual(['destroyed'])
  expect(fixture().check()).toBe(true)
})

it('checks each stop against original owner paths, Added and both independent death signals', () => {
  for (const corrupt of [
    x => { delete x.demo.userData.wotbMountedActions },
    x => { x.authored.mount.slot = 'another' },
    x => { x.proof.stops.shift() },
    x => { x.proof.stops[1].targets.pop() },
    x => { x.proof.stops[1].targets[0] = 5 },
    x => { x.proof.stops[1].targets[0] = 55 },
    x => { x.proof.stops[1].targets = [77]; x.proof.stops[2].targets = [88, 89] },
    x => { x.authored.other.actions.shift() },
    x => { x.authored.first.actions.splice(1, 1) },
    x => { x.authored.last.actions.pop() },
    x => { x.authored.first.actions[1]['act.entityName'] = 'smoke88' },
    x => { x.authored.first.actions[1]['act.delay'] = .1 },
    x => { x.authored.shot.actions[0]['act.userEventId'] = 'TankDeadInHangar' },
    x => { x.authored.last.children[0].children[0].particle = false },
    x => { x.authored.first.children[0].children[0].name = 'smoke89' },
    x => { x.authored.first.children[0].children[0].id = 77 },
    x => { x.authored.first.name = 'other' },
    x => { x.authored.shot.name = x.authored.last.name },
    x => { x.proof.stops.reverse() },
    x => { x.proof.stops[1].targets.reverse() },
    x => { Object.assign(x.authored.shot.actions[0], { unknown: 1 }) },
  ] as ((x: ReturnType<typeof fixture>) => void)[]) {
    const x = fixture()
    corrupt(x)
    expect(x.check()).toBe(false)
  }
})

it('does not accept unproved motion, duplicate roles, missing stops or live emitters', () => {
  for (const corrupt of [
    x => { x.preview.destroyedBase = 1 },
    x => { x.preview.partial = false },
    x => { x.proof.nextDraw.at = 0 },
    x => { x.proof.draw.value = 1 },
    x => { x.proof.idle.state = 2 },
    x => { Object.assign(x.proof.nextDraw, { value: 3 }) },
    x => { x.last.add(x.mesh.skeleton.bones[0]) },
    x => { x.proof.signals.pop() },
    x => { x.proof.stops.pop() },
    x => { x.first.userData.wotbAttachmentVisibility[1][0] = 1 },
    x => { x.last.userData.wotbDestroyedRole = 'branch' },
    x => { x.mesh.skeleton.bones[0] = new THREE.Bone() },
    x => { x.demo.userData.wotbAttachmentMotion.idle[0].repeats = -1 },
    x => { x.last.userData.wotbGradientSprites = { schema: 1, layers: [{}] } },
  ] as ((x: ReturnType<typeof fixture>) => void)[]) {
    const x = fixture()
    corrupt(x)
    expect(x.check()).toBe(false)
  }
})
