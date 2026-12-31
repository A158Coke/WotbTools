import { Vector3 } from 'three'
import { comparePixels } from './particle-submission.js'

function check(ok, label) {
  if (!ok) throw new Error('Paint preview mismatch: ' + label)
}

function visible(node) {
  for (let p = node; p; p = p.parent) if (!p.visible) return false
  return true
}

function center(mesh) {
  const offset = mesh.material.uniforms.uEmitterOffset.value
  const world = mesh.matrixWorld
  const position = new Vector3().setFromMatrixPosition(world)
  for (let i = 0; i < 3; i++) {
    position.addScaledVector(new Vector3().setFromMatrixColumn(world, i).normalize(), offset.getComponent(i))
  }
  return position
}

export function checkPaintGradients(renderer, view, model, camera, label) {
  const groups = []
  model.traverse(node => {
    const rows = node.userData.wotbGradientSprites?.layers
    if (!rows) return
    const meshes = node.children.filter(n => n.name === 'AmbientSprites')
      .flatMap(n => n.children.filter(m => m.material?.defines?.SPRITE_GRADIENT === 1))
    check(meshes.length === rows.length, label + ' gradient count')
    for (const [i, mesh] of meshes.entries()) {
      const u = mesh.material.uniforms, row = rows[i]
      for (const [key, field] of [['Black', 'black'], ['Middle', 'middle'], ['White', 'white']]) {
        check(u['uGradient' + key].value.toArray().every((v, k) => v === row.gradient[field][k]), label + ' tint')
      }
      check(u.uGradientMidpoint.value === row.gradient.midpoint && u.uOffset.value === row.offset
        && u.uEmitterOffset.value.toArray().every((v, j) => v === row.emitterOffset[j]), label + ' origin')
    }
    groups.push({ node, meshes })
  })
  if (!groups.length) return
  const results = []
  for (const { node, meshes } of groups) {
    for (let i = 0; i < meshes.length; i += 2) {
      const pair = meshes.slice(i, i + 2)
      const times = new Map()
      for (const at of [0, .5, 1.5, 3, 6]) {
        view.host.show(at)
        if (visible(node)) times.set(at, () => center(pair[0]))
      }
      check(times.size > 0, label + ' unreachable beams')
      const pixels = comparePixels(renderer, view, camera.clone(), label, pair, times, { distance: 3 })
      const opposite = comparePixels(renderer, view, camera.clone(), label, pair, times, { opposite: true, distance: 3 })
      check(pixels.changed + opposite.changed > 0, label + ' no gradient pixels in either view')
      results.push({ label, node: node.name, joint: !!node.isBone, planes: pair.length, index: i, ...pixels, opposite })
    }
  }
  view.host.show(0)
  return results
}

export function checkDestroyedIdle(renderer, view, model, camera, sample, label, status) {
  if (!sample.destroyedIdle) return
  check(status === 'unsupported', label + ' lost input diagnostic')
  const roles = new Map(), joints = new Map(), meshes = new Map()
  model.traverse(node => {
    const role = node.userData.wotbDestroyedRole
    if (role === undefined) return
    check(!roles.has(role), label + ' duplicate role')
    roles.set(role, node)
    node.traverse(child => {
      if (!child.isMesh) return
      meshes.set(child, role)
      if (role !== 'branch' || !child.isSkinnedMesh) return
      for (const bone of child.skeleton.bones) {
        const name = bone.userData.name
        check((!joints.has(name) || joints.get(name) === bone) && node.getObjectById(bone.id) === bone,
          label + ' foreign joint')
        joints.set(name, bone)
      }
    })
  })
  check(roles.has('idle') && roles.has('branch') && joints.size > 0, label + ' absent role')
  const drawn = new Set(), original = new Map()
  let checks = 0, submissions = 0
  try {
    for (const mesh of meshes.keys()) {
      original.set(mesh, mesh.onAfterRender)
      mesh.onAfterRender = function (...args) {
        if (!args[1].overrideMaterial) drawn.add(mesh)
        original.get(mesh).apply(this, args)
      }
    }
    for (const { role, at, expected } of [...sample.destroyedIdle, ...sample.destroyedIdle.toReversed()]) {
      view.host.show(at)
      drawn.clear()
      view.host.renderScene(renderer, camera)
      check(visible(roles.get(role)) && drawn.size, label + ' no visible draw at ' + at)
      for (const [mesh, owner] of meshes) check(drawn.has(mesh) === (owner === role), label + ' wrong role at ' + at)
      submissions += drawn.size
      for (const [joint, property, values] of expected) {
        const actual = joints.get(joint)?.[property]?.toArray()
        const near = sign => actual?.length === values.length && values.every((v, i) =>
          Math.abs(v - sign * actual[i]) <= 2e-5 * Math.max(1, Math.abs(v)))
        check(near(1) || (property === 'quaternion' && near(-1)), label + ' ' + joint + ' at ' + at)
        checks++
      }
    }
  } finally {
    for (const [mesh, callback] of original) mesh.onAfterRender = callback
    view.host.show(0)
  }
  return { label, checks, submissions, samples: sample.destroyedIdle.length * 2 }
}
