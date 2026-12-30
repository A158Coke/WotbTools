import * as THREE from 'three'
import { expect, it } from 'vitest'
import { sparseMeshLayer } from './browser-fixtures/attachment-sparse-mesh.js'
import { sparseAge, sparseBirthTicks, sparseJoint, validSparseMesh } from '../src/scene/tankViewer/sparseMesh.ts'

function adjacent(n, delta) {
  const f = new Float64Array([n])
  new BigUint64Array(f.buffer)[0] += BigInt(delta)
  return f[0]
}

it('keeps a single occupant with exact birth and death boundaries under reverse seeks', () => {
  for (const variation of [.5, 1]) {
    const row = { ...sparseMeshLayer(), countVariation: variation, life: 1 / variation }
    const ticks = sparseBirthTicks(variation)
    expect(validSparseMesh(row)).toBe(true)
    expect(ticks.every((tick, i) => !i || tick - ticks[i - 1] >= 60 / variation)).toBe(true)
    for (const t of [ticks.at(-2), ticks[100], ticks[1], ticks[0]]) {
      const birth = t / 60, death = (t + 60 / variation) / 60
      expect(sparseAge(row, adjacent(birth, -1))).toBe(-1)
      expect(sparseAge(row, birth)).toBe(0)
      expect(sparseAge(row, adjacent(death, -1))).toBeGreaterThan(0)
      expect(sparseAge(row, death)).toBe(-1)
    }
  }
})

it('clears a repeating cycle strictly after its end but retains a delayed one-shot tail', () => {
  const row = sparseMeshLayer()
  const tick = sparseBirthTicks(.5)[0]
  row.duration = Math.ceil(tick / 60)
  expect(sparseAge(row, row.duration)).toBeGreaterThanOrEqual(0)
  expect(sparseAge(row, adjacent(row.duration, 1))).toBe(-1)
  expect(sparseAge(row, row.duration + tick / 60)).toBe(0)
  const once = { ...row, offset: .5, repeatCount: 1 }
  const birth = .5 + tick / 60, end = birth + row.life
  expect(sparseAge(once, adjacent(birth, -1))).toBe(-1)
  expect(sparseAge(once, birth)).toBe(0)
  expect(sparseAge(once, adjacent(end, -1))).toBeGreaterThan(0)
  expect(sparseAge(once, end)).toBe(-1)
  expect(sparseAge(once, birth + row.duration)).toBe(-1)
  for (const offset of [.5, 24.1, 998.95]) {
    const actual = { ...once, offset, life: 1.7000000476837158 }
    const death = offset + tick / 60 + actual.life
    expect(sparseAge(actual, adjacent(death, -1))).toBeGreaterThan(0)
    expect(sparseAge(actual, death)).toBe(-1)
  }
})

it('only enables a sparse layer on its unique owned joint', () => {
  const root = new THREE.Group(), bone = new THREE.Bone()
  const mesh = new THREE.SkinnedMesh()
  mesh.bind(new THREE.Skeleton([bone]))
  root.add(mesh, bone)
  const plan = { schema: 1, jointUid: 'uid', layers: [sparseMeshLayer()] }
  bone.userData.wotbSparseMeshes = plan
  const skin = { joints: [1], extras: { wotbJointUids: ['uid'] } }
  const parser = { json: { nodes: [{}, { extras: bone.userData }], skins: [skin] } }
  expect(sparseJoint(root, bone, parser)).toBe(true)
  plan.jointUid = 'wrong'
  expect(sparseJoint(root, bone, parser)).toBe(false)
  plan.jointUid = 'uid'
  parser.json.skins.push(skin)
  expect(sparseJoint(root, bone, parser)).toBe(false)
  mesh.geometry.dispose()
  mesh.material.dispose()
  mesh.skeleton.dispose()
})

it('refuses unproved timing, scale, sampler and cross-clock inputs', () => {
  for (const change of [{ countVariation: .25 }, { count: 1 }, { life: adjacent(2, 1) },
    { matrix: new THREE.Matrix4().makeScale(.01, .01, .01).toArray() }, { ignoreWorldScale: false },
    { texture: 1 }, { offset: .5 }, { repeatCount: 1 }, { prewarm: 1 }, { clearOnRestart: false },
    { duration: 10001 }, { duration: 1.5 }, { start: 1 }, { motion: {} }, { size: [1, 2, 1] }]) {
    expect(validSparseMesh({ ...sparseMeshLayer(), ...change }), JSON.stringify(change)).toBe(false)
  }
})
