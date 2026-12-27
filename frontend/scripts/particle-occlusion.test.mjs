import * as THREE from 'three'
import { expect, it } from 'vitest'
import { probeOcclusion } from './browser-fixtures/particle-occlusion.js'

function fixture() {
  const scene = new THREE.Group()
  const target = new THREE.Mesh()
  const blockers = Array.from({ length: 17 }, (_, i) => {
    const mesh = new THREE.Mesh()
    mesh.name = 'panel' + i
    mesh.layers.mask = 1 | (1 << (i + 1))
    return mesh
  })
  scene.add(target, ...blockers)
  const times = new Map([[.24, () => new THREE.Vector3()], [.56, () => new THREE.Vector3()]])
  const detail = { samples: 2, changed: 1, unchanged: [.24] }
  const masks = scene.children.map(node => node.layers.mask)
  return {
    blockers,
    run(test) {
      const read = (group, opposite) => {
        const unchanged = [...group.keys()].filter(time => time === .24 && !test(opposite))
        return { unchanged, changed: group.size - unchanged.length }
      }
      try {
        return probeOcclusion(scene, target, read, times, detail)
      } finally {
        expect(scene.children.map(node => node.layers.mask)).toEqual(masks)
        expect(detail).toEqual({ samples: 2, changed: 1, unchanged: [.24] })
      }
    },
  }
}

it('identifies a blocker only with reversal, add-back and the same sample time', () => {
  const { blockers, run } = fixture()
  for (const panel of blockers) {
    const result = run(opposite => opposite || panel.layers.mask === 0)
    expect(result.occlusion).toEqual([{ at: .24, blocker: { name: panel.name, parent: '', material: '' }, oppositeVisible: true }])
  }
})

it('does not certify a missing layer, mixed blockers or a non-opaque mesh', () => {
  const { blockers, run } = fixture()
  const [a, b] = blockers
  expect(run(() => false).occlusion).toEqual([])
  expect(run(() => !a.layers.mask && !b.layers.mask).occlusion).toEqual([])
  expect(run(() => !a.layers.mask || !b.layers.mask).occlusion).toEqual([])
  for (const flag of [{ transparent: true }, { alphaTest: .2 }, { depthWrite: false }]) {
    a.material = new THREE.MeshBasicMaterial(flag)
    expect(run(() => !a.layers.mask).occlusion).toEqual([])
  }
})

it('restores masks if rendering a candidate group fails', () => {
  const { run } = fixture()
  let calls = 0
  expect(() => run(() => {
    if (++calls === 2) throw new Error('readback failed')
    return true
  })).toThrow('readback failed')
})
