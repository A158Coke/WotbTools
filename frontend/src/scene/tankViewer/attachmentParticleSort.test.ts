import * as THREE from 'three'
import { expect, it } from 'vitest'
import { attachmentParticleSort } from './attachmentParticleSort.js'

it('sorts the Tesla cylinder at its emitter origin instead of its pivoted draw position', () => {
  const root = new THREE.Group()
  const cylinder = new THREE.Object3D()
  cylinder.position.set(0, 0.737, 0.527)
  cylinder.userData.attachmentParticleSortOrigin = new THREE.Vector3(0, 1.085, 0.558)
  const arc = new THREE.Object3D()
  arc.position.set(0, 0.510, 0.513)
  arc.userData.attachmentParticleSortOrigin = arc.position.clone()
  root.add(cylinder, arc)
  root.updateMatrixWorld(true)
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
  camera.position.z = 5
  camera.updateMatrixWorld(true)
  const mesh = { object: cylinder, id: cylinder.id, groupOrder: 0, renderOrder: 0, z: 0.95 }
  const sprite = { object: arc, id: arc.id, groupOrder: 0, renderOrder: 0, z: 0.96 }
  const compare = attachmentParticleSort(camera)
  expect([sprite, mesh].sort(compare)).toEqual([mesh, sprite])
  camera.position.y = 1.5
  camera.updateMatrixWorld(true)
  expect([mesh, sprite].sort(compare)).toEqual([sprite, mesh])
})

it('preserves the normal renderer priority and depth for other transparent items', () => {
  const camera = new THREE.PerspectiveCamera()
  const object = new THREE.Object3D()
  const a = { object, id: 1, groupOrder: 0, renderOrder: 0, z: 0.4 }
  const b = { object, id: 2, groupOrder: 0, renderOrder: 0, z: 0.8 }
  const compare = attachmentParticleSort(camera)
  expect([a, b].sort(compare)).toEqual([b, a])
  expect([b, { ...a, renderOrder: 1 }].sort(compare)).toEqual([b, { ...a, renderOrder: 1 }])
})
