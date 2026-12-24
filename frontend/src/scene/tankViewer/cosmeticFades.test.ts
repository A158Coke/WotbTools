import * as THREE from 'three'
import { expect, it, vi } from 'vitest'
import { setupCosmeticFades } from './cosmeticFades.js'

function fixture(material: THREE.Material, cues: unknown) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material)
  mesh.castShadow = true
  mesh.userData.wotbMaterialFade = { schema: 1, cues }
  return mesh
}

it('preserves cutout coverage, event timing and per-model state on reverse seeks', () => {
  const original = new THREE.MeshStandardMaterial({ alphaTest: .5, opacity: .8 })
  const cues = [[0, 13, 1.3, 2, 0], [0, 14, 14.5, 1, 60]]
  const a = fixture(original, cues), b = fixture(original, cues)
  const first = setupCosmeticFades(a), other = setupCosmeticFades(b)
  const free = vi.spyOn(a.material, 'dispose')
  expect(first.partial).toBe(false)
  first.update(0)
  other.update(3.3)
  expect(a.material.visible).toBe(false)
  expect(b.material.visible).toBe(true)
  for (const [at, alpha] of [[1, 0], [1.3, 0], [2.3, .5], [3.3, 1], [14.5, 1], [15, .5],
    [15.5, 0], [75.5, 0], [75.501, 1], [0, 0], [15, .5], [2.3, .5]]) {
    first.update(at)
    expect(a.material.opacity).toBeCloseTo(.8 * alpha)
    expect(a.material.alphaTest).toBeCloseTo(.5 * alpha)
    expect(a.material.visible).toBe(alpha > 0)
    expect(a.material.depthWrite).toBe(alpha === 1)
    expect(a.castShadow).toBe(alpha === 1)
    expect(b.material.opacity).toBeCloseTo(.8)
    expect(original.opacity).toBe(.8)
  }
  first.dispose()
  first.dispose()
  other.dispose()
  expect(a.material).toBe(original)
  expect(a.castShadow).toBe(true)
  expect(free).toHaveBeenCalledOnce()
})

it('restarts one fade channel while the other keeps its own clock', () => {
  const mesh = fixture(new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }),
    [[1, 13, 0, 2, 0], [1, 14, 0, 4, 1], [2, 13, 0, 2, 0]])
  const state = setupCosmeticFades(mesh)
  state.update(0)
  expect(mesh.material.opacity).toBe(1)
  state.update(2)
  expect(mesh.material.opacity).toBe(0)
  state.update(3)
  expect(mesh.material.opacity).toBeCloseTo(.25)
  state.update(1.5)
  expect(mesh.material.opacity).toBeCloseTo(.25 * .875)
  state.update(7)
  expect(mesh.material.transparent).toBe(true)
  expect(mesh.material.depthWrite).toBe(false)
  state.dispose()
})

it('reports invalid or unsupported fade batches without mutating shared materials', () => {
  const original = new THREE.MeshStandardMaterial()
  for (const cues of [[], [[1, 12, 0, 1, 0]], [[0, 13, -1, 1, 0]], [[0, 14, 1, 0, 0]],
    [[0, 13, 0, 1, 1]], [[0, 14, 0, 1, NaN]], [[1, 13, 0, 1, 0], [0, 14, 0, 1, 0]]]) {
    const mesh = fixture(original, cues)
    expect(setupCosmeticFades(mesh).partial).toBe(true)
    expect(mesh.material).toBe(original)
  }
  expect(setupCosmeticFades(fixture(new THREE.ShaderMaterial(), [[0, 13, 0, 1, 0]])).partial).toBe(true)
})
