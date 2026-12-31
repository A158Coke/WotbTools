import * as THREE from 'three'
import { expect, it } from 'vitest'
import { validDestroyedIdle } from './destroyedIdle.js'
import { attachmentPreviewStates, camouflagePreviewStates, selectAppearancePreviewState } from './appearance.js'

function fixture() {
  const base = new THREE.Group(), demo = new THREE.Group(), first = new THREE.Group(), last = new THREE.Group()
  const bone = new THREE.Bone(), mesh = new THREE.SkinnedMesh()
  bone.name = 'joint'
  first.add(bone, mesh)
  mesh.bind(new THREE.Skeleton([bone]))
  demo.add(first, last)
  first.userData = { wotbDestroyedRole: 'branch', wotbAttachmentVisibility: [[0, true], [5, false]] }
  last.userData = { wotbDestroyedRole: 'idle', wotbAttachmentVisibility: [[0, false], [5, true]] }
  const clip = new THREE.AnimationClip('idle', 5, [
    new THREE.VectorKeyframeTrack('joint.position', [0, 5], [0, 0, 0, 1, 0, 0]),
  ])
  clip.userData.wotbMotionClock = { duration: 5, playbackRate: 1, rewindOnFinish: false }
  const draw = { owner: 2, entry: 'added', node: 'roll', ordinal: 0, n: 3, value: 3 }
  const proof = { schema: 1, draw, idle: { entity: 9, state: 0 }, branch: { entity: 5, state: 2, clip: 'idle', duration: 5 },
    nextDraw: { owner: 2, entry: 'alarm', ordinal: 0, node: 'roll', n: 3, at: 3 }, equivalentUntil: 5,
    signals: ['TankDeadInBattle', 'TankDeadInHangar'], stops: [{ owner: 9, targets: [77] }, { owner: 5, targets: [88] }] }
  demo.userData = { wotbDestroyedIdle: proof, wotbCosmeticsPartial: true, wotbPreviewAnimations: [0],
    wotbPreviewSupport: { schema: 1, partial: true, actionPartial: true, particles: {}, unboundChannels: 0 },
    wotbAttachmentMotion: { idle: [{ at: 0, repeats: 1 }] } }
  const preview = { scene: 1, partial: true, destroyedBase: 0 }
  return { base, demo, first, last, mesh, proof, preview, check: () => validDestroyedIdle([base, demo], preview, [clip]) }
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
