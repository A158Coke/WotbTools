import * as THREE from 'three'
import { expect, it } from 'vitest'
import { installMapMotion, mapMotionFor } from './mapMotion.js'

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

it('fails closed if the clip target was pruned from the active map variant', () => {
  const scene = new THREE.Group()
  scene.userData.mapMotions = [{ clip: 'pruned', delay: 0, duration: 1, playbackRate: 1, repeats: 0, rewindOnFinish: true }]
  const clip = new THREE.AnimationClip('pruned', 1, [new THREE.VectorKeyframeTrack('pruned.position', [0], [1, 0, 0])])
  installMapMotion(scene, { scene, animations: [clip] })
  expect(mapMotionFor(scene)).toBeUndefined()
})
