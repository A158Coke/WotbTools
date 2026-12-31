import { Group, Mesh, ShaderMaterial } from 'three'
import { expect, it } from 'vitest'
import { checkRestClocks, restMeshes } from './browser-fixtures/rest-particles.js'

function scene() {
  const model = new Group()
  const group = new Group()
  group.name = 'AmbientParticles'
  model.add(group)
  const row = { restSource: { entity: 8 }, offset: 3.2, duration: 100, repeatCount: 1 }
  model.userData.ambientParticles = [row]
  const uniforms = { uTime: { value: 3.2 }, uOffset: { value: 3.2 }, uRepeatCount: { value: 1 },
    uDuration: { value: 100 }, uPrewarm: { value: 0 } }
  const mesh = new Mesh(undefined, new ShaderMaterial({ uniforms }))
  group.add(mesh)
  const plan = { particles: [{ entity: 8, at: 3.2, repeats: 1 }] }
  return { model, group, mesh, row, uniforms, collect: () => restMeshes(model, plan) }
}

it('requires all authored starts to reach the matching built meshes', () => {
  const s = scene()
  expect(s.collect()[0].layers[0].mesh).toBe(s.mesh)
  for (const edit of [
    x => x.group.clear(),
    x => x.group.add(new Mesh()),
    x => x.model.clear(),
    x => { x.row.restSource.entity++ },
    x => { x.row.repeatCount++ },
    x => { x.row.offset = 7 },
  ]) {
    const bad = scene()
    edit(bad)
    expect(bad.collect).toThrow('Stationary particles')
  }
})

it('rejects material clock drift even if GLB and SC2 agree', () => {
  for (const name of ['uOffset', 'uTime', 'uRepeatCount', 'uPrewarm', 'uDuration']) {
    const { collect, uniforms } = scene()
    const [start] = collect()
    checkRestClocks(start, 3.2)
    uniforms[name].value++
    expect(() => checkRestClocks(start, 3.2)).toThrow('Stationary particles')
  }
})

it('rejects an early draw on a CPU stripe before its delayed activation', () => {
  const { collect, uniforms, mesh } = scene()
  const [start] = collect()
  start.layers[0].stripe = true
  uniforms.uTime.value = 3.1
  mesh.geometry.setDrawRange(0, 0)
  checkRestClocks(start, 3.1)
  mesh.geometry.setDrawRange(0, 6)
  expect(() => checkRestClocks(start, 3.1)).toThrow('early stripe')
})
