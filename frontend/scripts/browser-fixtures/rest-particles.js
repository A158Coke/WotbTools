import { Vector3 } from 'three'
import { comparePixels } from './particle-submission.js'

function ensure(ok, message) {
  if (!ok) throw new Error('Stationary particles: ' + message)
}

// Each builder preserves the layer order. Fail if a missing material,
// texture or orientation caused a row to be dropped or shifted.
export function restMeshes(model, plan) {
  const groups = new Map(plan.particles.map(p => [p.entity, { ...p, layers: [] }]))
  model.traverse(node => {
    const data = node.userData
    for (const [key, rows] of [
      ['AmbientParticles', data.ambientParticles],
      ['AmbientSprites', data.ambientSprites],
      ['AttachmentParticleStripes', data.wotbPathStripes?.layers],
    ]) {
      if (!rows?.length) continue
      const built = node.children.filter(c => c.name === key && c.isGroup)
      ensure(built.length === 1, 'missing or duplicate ' + key)
      const meshes = built[0].children
      let cursor = 0
      for (const row of rows) {
        const start = groups.get(row.restSource?.entity)
        ensure(start && start.at === row.offset && start.repeats === row.repeatCount, 'unbound ' + key)
        const count = key === 'AmbientParticles'
          ? [1, 2, 4, 8].filter(bit => (row.orientation ?? 1) & bit).length : 1
        ensure(count, 'missing orientation')
        for (let i = 0; i < count; i++) {
          const mesh = meshes[cursor++]
          ensure(mesh?.isMesh && mesh.material?.uniforms?.uTime, 'missing rendered layer')
          start.layers.push({ mesh, row, stripe: key === 'AttachmentParticleStripes' })
        }
      }
      ensure(cursor === meshes.length, 'unexpected extra meshes')
    }
  })
  for (const start of groups.values()) ensure(start.layers.length, 'no layers for entity ' + start.entity)
  return [...groups.values()]
}

export function checkRestClocks(start, time) {
  for (const { mesh, row, stripe } of start.layers) {
    const u = mesh.material.uniforms
    ensure(u.uTime.value === time, 'wrong sample time on ' + start.entity)
    if (stripe) {
      if (time < start.at) ensure(mesh.geometry.drawRange.count === 0, 'early stripe')
    } else {
      ensure(u.uOffset?.value === start.at && u.uRepeatCount?.value === start.repeats
        && u.uDuration?.value === row.duration && u.uPrewarm?.value === (row.prewarm ?? 0),
      'shader timing mismatch on ' + start.entity)
    }
  }
}

export function verifyRestParticles(renderer, view, model, plan, camera, label) {
  const results = []
  for (const start of restMeshes(model, plan)) {
    const { at, layers, entity } = start
    const meshes = layers.map(l => l.mesh)
    const active = layers.find(l => !l.stripe)?.mesh ?? meshes[0]
    const focus = () => active.getWorldPosition(new Vector3())
    const times = [at, at + 1 / 60, at + .125, at + .25]
    if (at > 0) times.unshift(at - 1 / 60)
    const cameraCopy = camera.clone()
    const submitted = new Set()
    const original = meshes.map(mesh => mesh.onAfterRender)
    try {
      meshes.forEach((mesh, i) => {
        mesh.onAfterRender = function (...args) {
          if (!args[1].overrideMaterial) submitted.add(mesh)
          original[i].apply(this, args)
        }
      })
      for (const t of [...times, ...times.toReversed()]) {
        view.host.show(t)
        view.host.renderScene(renderer, cameraCopy)
        checkRestClocks(start, t)
      }
      ensure(submitted.size === meshes.length, 'missing submissions on ' + entity)
      const pixels = comparePixels(renderer, view, cameraCopy, label, meshes, new Map(times.map(t => [t, focus])))
      if (at > 0) ensure(pixels.unchanged?.includes(times[0]), 'visible before start on ' + entity)
      ensure(pixels.changed > 0, 'no sampled color contribution on ' + entity)
      results.push({ entity, at, layers: layers.length, samples: times.length * 2, pixels })
    } finally {
      meshes.forEach((mesh, i) => { mesh.onAfterRender = original[i] })
      view.host.show(0)
    }
  }
  return results
}
