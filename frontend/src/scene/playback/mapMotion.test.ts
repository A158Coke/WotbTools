import * as THREE from 'three'
import { expect, it } from 'vitest'
import { bakeMapMotionLightmap, installMapMotion, mapMotionFor } from './mapMotion.js'

function fixture(repeats: number, rewindOnFinish: boolean) {
  const scene = new THREE.Group()
  const joint = new THREE.Group()
  joint.name = 'map-motion-1'
  joint.position.x = -3
  joint.userData.mapMotionJoint = true
  joint.matrixAutoUpdate = false
  scene.add(joint)
  const clip = new THREE.AnimationClip(joint.name, 4, [
    new THREE.VectorKeyframeTrack(joint.name + '.position', [0, 4], [0, 0, 0, 8, 0, 0]),
  ])
  scene.userData.mapMotions = [{ clip: joint.name, delay: 2, duration: 4, playbackRate: 2, repeats, rewindOnFinish }]
  const root = new THREE.Group()
  root.add(scene)
  installMapMotion(root, { scene, animations: [clip] })
  return { joint, update: mapMotionFor(root)! }
}

it('advances a rigid joint at the authored speed and loop, then seeks back to its rest pose', () => {
  const { joint, update } = fixture(0, false)
  expect(joint.matrixAutoUpdate).toBe(true)
  update(2.5)
  expect(joint.position.x).toBe(2)
  update(4.5)
  expect(joint.position.x).toBe(2)
  update(1.9)
  expect(joint.position.x).toBe(-3)
  update(3.5)
  expect(joint.position.x).toBe(6)
})

it('holds the last keyed pose or rewinds as declared for completed finite motion', () => {
  const stopped = fixture(1, false)
  stopped.update(4)
  expect(stopped.joint.position.x).toBe(8)
  const rewind = fixture(1, true)
  rewind.update(4)
  expect(rewind.joint.position.x).toBe(0)
})

it('hides only the animated object with a matching destruction id and restores its pose on rewind', () => {
  const scene = new THREE.Group()
  const animations = [7058, 7059].map(destructibleId => {
    const joint = new THREE.Group()
    joint.name = 'boat-' + destructibleId
    joint.userData.mapMotionJoint = true
    scene.add(joint)
    return new THREE.AnimationClip(joint.name, 5, [
      new THREE.VectorKeyframeTrack(joint.name + '.position', [0, 5], [0, 0, 0, 5, 0, 0]),
    ])
  })
  scene.userData.mapMotions = animations.map((clip, index) => ({
    clip: clip.name, delay: 0, duration: 5, playbackRate: 1, repeats: 0,
    rewindOnFinish: false, destructibleId: 7058 + index,
  }))
  installMapMotion(scene, { scene, animations }, new Map([['7058', 12]]))
  const update = mapMotionFor(scene)!
  update(11.5, 0)
  expect(scene.children.every(node => node.visible)).toBe(true)
  expect(scene.children[0].position.x).toBe(1.5)
  update(12, 0)
  expect(scene.children.map(node => node.visible)).toEqual([false, true])
  update(2, 99)
  expect(scene.children.every(node => node.visible)).toBe(true)
  expect(scene.children[0].position.x).toBe(2)
})

it('reveals the authored wreck at its recorded destruction but samples the scene-start clip phase', () => {
  const scene = new THREE.Group()
  const wreck = new THREE.Group()
  wreck.name = 'boat-wreck'
  wreck.userData = { mapMotionJoint: true, mapInitiallyHidden: true }
  scene.add(wreck)
  const clip = new THREE.AnimationClip(wreck.name, 5, [
    new THREE.VectorKeyframeTrack(wreck.name + '.position', [0, 5], [0, 0, 0, 5, 0, 0]),
  ])
  scene.userData.mapMotions = [{ clip: clip.name, delay: 0, duration: 5, playbackRate: 1, repeats: 0,
    rewindOnFinish: false, destructibleId: 7058, showAfterDestruction: true }]
  installMapMotion(scene, { scene, animations: [clip] })
  mapMotionFor(scene)!(12)
  expect(wreck.visible).toBe(false)
  installMapMotion(scene, { scene, animations: [clip] }, new Map([['7058', 12]]))
  const update = mapMotionFor(scene)!
  update(11.99)
  expect(wreck.visible).toBe(false)
  update(12)
  expect(wreck.visible).toBe(true)
  expect(wreck.position.x).toBe(2)
  update(13)
  expect(wreck.position.x).toBe(3)
  update(11)
  expect(wreck.visible).toBe(false)
})

it('fails closed if the clip target was pruned from the active map variant', () => {
  const scene = new THREE.Group()
  scene.userData.mapMotions = [{ clip: 'pruned', delay: 0, duration: 1, playbackRate: 1, repeats: 0, rewindOnFinish: true }]
  const clip = new THREE.AnimationClip('pruned', 1, [new THREE.VectorKeyframeTrack('pruned.position', [0], [1, 0, 0])])
  installMapMotion(scene, { scene, animations: [clip] })
  expect(mapMotionFor(scene)).toBeUndefined()
})

it('toggles the marked parent mount of a rigid wreck without detaching its animated joint', () => {
  const scene = new THREE.Group()
  const mount = new THREE.Group()
  mount.userData.mapInitiallyHidden = true
  const joint = new THREE.Group()
  joint.userData.mapMotionJoint = true
  joint.name = 'rigid'
  mount.add(joint)
  scene.add(mount)
  const clip = new THREE.AnimationClip(joint.name, 5, [
    new THREE.VectorKeyframeTrack('rigid.position', [0, 5], [0, 0, 0, 5, 0, 0]),
  ])
  scene.userData.mapMotions = [{ clip: joint.name, delay: 0, duration: 5, playbackRate: 1, repeats: 0,
    rewindOnFinish: false, destructibleId: 7, showAfterDestruction: true }]
  installMapMotion(scene, { scene, animations: [clip] }, new Map([['7', 12]]))
  for (const t of [11, 12, 14, 9]) {
    mapMotionFor(scene)!(t)
    expect(mount.visible && joint.visible).toBe(t >= 12)
    expect(joint.position.x).toBeCloseTo(t % 5)
  }
  const stale = mapMotionFor(scene)!
  installMapMotion(scene, { scene: new THREE.Group() })
  expect(mapMotionFor(scene)).toBeUndefined()
  stale(12)
  expect(mount.visible).toBe(false)
  expect(joint.position.x).toBe(0)
})

it('keeps wrecks hidden without a battle anchor and switches both branches when seeking across completion', () => {
  const scene = new THREE.Group()
  const flight = new THREE.Group()
  flight.name = 'flight'
  flight.userData.mapVisibilityTarget = true
  const wreck = new THREE.Group()
  wreck.name = 'wreck'
  wreck.userData = { mapVisibilityTarget: true, mapInitiallyHidden: true }
  scene.add(flight, wreck)
  scene.userData.mapVisibility = [
    { node: 'flight', at: 12, before: true, after: false },
    { node: 'wreck', at: 12, before: false, after: true },
  ]
  installMapMotion(scene, { scene })
  const update = mapMotionFor(scene)!
  update(30)
  expect([flight.visible, wreck.visible]).toEqual([true, false])
  update(50, 12)
  expect([flight.visible, wreck.visible]).toEqual([false, true])
  update(40, 2)
  expect([flight.visible, wreck.visible]).toEqual([true, false])
})

it('bakes the authored atlas transform without detaching the wreck or altering shared geometry', () => {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('uv1', new THREE.Float32BufferAttribute([0.25, 0.5, 1, 0], 2))
  const mesh = new THREE.Mesh(geometry)
  const state = new THREE.Group()
  state.add(mesh)
  mesh.userData.lm = [0.5, 0.25, 0.25, 0.5]
  bakeMapMotionLightmap(mesh)
  expect(mesh.parent).toBe(state)
  expect(Array.from(mesh.geometry.getAttribute('uv1').array)).toEqual([0.375, 0.625, 0.75, 0.5])
  expect(Array.from(geometry.getAttribute('uv1').array)).toEqual([0.25, 0.5, 1, 0])
})

it('seeks every socket in a standard multi-joint clip on the battle clock', () => {
  const scene = new THREE.Group()
  const rig = new THREE.Group()
  rig.name = 'rig'
  const bones = ['anchor', 'propeller'].map(name => {
    const bone = new THREE.Bone()
    bone.name = name
    bone.userData.mapMotionJoint = true
    return bone
  })
  rig.add(bones[0])
  bones[0].add(bones[1])
  scene.add(rig)
  scene.userData.mapMotions = [{ clip: 'flight', root: 'rig', startEvent: 'battleStart',
    delay: 3, duration: 4, playbackRate: 1, repeats: 1, rewindOnFinish: false }]
  const tracks = bones.map((bone, index) => new THREE.VectorKeyframeTrack(
    bone.name + '.position', [0, 4], [0, 0, 0, 4 * (index + 1), 0, 0],
  ))
  installMapMotion(scene, { scene, animations: [new THREE.AnimationClip('flight', 4, tracks)] })
  const update = mapMotionFor(scene)!
  update(55)
  expect(bones.map(bone => bone.position.x)).toEqual([0, 0])
  update(55, 5)
  expect(bones.map(bone => bone.position.x)).toEqual([2, 4])
  update(56, 1)
  expect(bones.map(bone => bone.position.x)).toEqual([0, 0])
})
