import * as THREE from 'three'
import { comparePixels } from './particle-submission.js'

// Reconstruct the index of each birth from its ordinal, independently of
// the geometry builder. A partial last step cannot invent an extra birth.
function checkBirths(mesh, row, label) {
  const { aState, aSpawn } = mesh.geometry.attributes
  const count = Math.floor(row.count * row.birthWindow[1])
  // At e.g. 2.05 s the product may round down despite an exact deadline.
  const expected = (count + 1) / row.count <= row.birthWindow[1] ? count + 1 : count
  if (aState.count !== expected || mesh.geometry.instanceCount !== expected || !expected) {
    throw new Error('移动挂点发射数量不符 ' + label)
  }
  const point = new THREE.Vector3()
  for (let i = 0; i < expected; i++) {
    let tick = Math.ceil((i + 1) * 60 / row.count)
    if (Math.floor((tick - 1) * row.count / 60) >= i + 1) tick--
    else if (Math.floor(tick * row.count / 60) < i + 1) tick++
    const pose = row.socketStepPoses[tick - 1]
    if (!pose || aState.getX(i) !== Math.fround(tick / 60)) throw new Error('移动挂点发射时刻不符 ' + label)
    point.fromBufferAttribute(aSpawn, i).sub(new THREE.Vector3().fromArray(pose))
    const range = row.shape === 'rect' ? Math.hypot(...row.rectSize) / 2 : row.shape === 'point' ? 0 : row.radius
    const tolerance = 2e-6 * Math.max(1, ...pose.slice(0, 3).map(Math.abs))
    if (!(point.length() <= range + tolerance)) throw new Error('移动挂点出生位置不符 ' + label)
  }
  return expected
}

export function verifySocketWinds(renderer, view, camera, label, rows) {
  return rows.map(([mesh, row]) => {
    const births = checkBirths(mesh, row, label)
    const { aState, aSpawn } = mesh.geometry.attributes
    const times = new Map()
    for (const i of [0, births - 1]) {
      const time = row.offset + aState.getX(i) + Math.min(1 / 60, aState.getY(i) / 3)
      times.set(time, () => mesh.localToWorld(new THREE.Vector3().fromBufferAttribute(aSpawn, i)))
    }
    const read = (frames, options) => comparePixels(renderer, view, camera, label, [mesh], frames, options)
    const report = { births, offset: row.offset, ...read(times) }
    if (!report.unchanged) return report
    const size = renderer.getSize(new THREE.Vector2())
    try {
      renderer.setSize(size.x * 4, size.y * 4, false)
      report.detail = read(times)
      if (report.detail.unchanged) {
        // A layer can start at zero size. Preserve the original samples
        // and inspect the developing burst with the same mesh and pose.
        const mid = row.offset + aState.getX(0) + aState.getY(0) / 3
        const focus = () => mesh.localToWorld(new THREE.Vector3().fromBufferAttribute(aSpawn, 0))
        report.developed = read(new Map([[mid, focus]]), { distance: 6 })
      }
      return report
    } finally {
      renderer.setSize(size.x, size.y, false)
      view.host.show(0)
    }
  })
}

// The exporter can move whole emitter groups beneath a visibility node.
// Observe color submissions on both sides and after rewind. Keeping the
// clock running while hidden is distinct from restarting on reveal.
export function verifyParticleBranches(renderer, view, camera, label, model) {
  const tracks = [], times = new Set()
  model.traverse(node => {
    const keys = node.userData.wotbAttachmentVisibility
    if (!Array.isArray(keys) || keys.length !== 2 || keys[0][0] !== 0 || keys[0][1] === keys[1][1]) return
    const groups = node.children.filter(g => ['AmbientParticles', 'AmbientSprites', 'AttachmentMeshParticles'].includes(g.name))
    if (!groups.length) return
    const meshes = groups.flatMap(g => g.children)
    tracks.push({ node, keys, meshes })
    const at = keys[1][0]
    times.add(Math.max(0, at - .001))
    times.add(at)
    times.add(at + .001)
  })
  if (!tracks.length) return
  const calls = new Set(), saved = new Map(), frames = []
  try {
    for (const { meshes } of tracks) for (const mesh of meshes) {
      saved.set(mesh, mesh.onAfterRender)
      mesh.onAfterRender = (_, scene) => { if (!scene.overrideMaterial) calls.add(mesh) }
    }
    const forward = [...times].sort((a, b) => a - b)
    for (const at of [...forward, ...forward.toReversed()]) {
      calls.clear()
      view.host.show(at)
      view.host.renderScene(renderer, camera)
      for (const { node, keys, meshes } of tracks) {
        const visible = keys[at >= keys[1][0] ? 1 : 0][1]
        if (node.visible !== visible) throw new Error('粒子分支显隐时刻不符 ' + label)
        for (const mesh of meshes) {
          let submitted = visible
          for (let n = mesh; n; n = n.parent) submitted &&= n.visible
          if (calls.has(mesh) !== submitted) throw new Error('显隐切换后粒子提交不符 ' + label)
          const time = mesh.material.uniforms.uTime?.value
          if (time !== undefined && !mesh.material.userData.effectCues && time !== at) {
            throw new Error('隐藏时粒子时钟丢失 ' + JSON.stringify({ label, time, at }))
          }
        }
      }
      frames.push({ at, submitted: calls.size })
    }
    return { label, tracks: tracks.length, frames }
  } finally {
    for (const [mesh, after] of saved) mesh.onAfterRender = after
    view.host.show(0)
  }
}
