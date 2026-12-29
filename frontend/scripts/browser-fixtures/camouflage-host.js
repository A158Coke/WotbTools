import * as THREE from 'three'
import { createAppearanceScene } from '../../src/scene/tankViewer/appearanceScene.ts'
import { disposeObject3D } from '../../src/scene/materialDispose.ts'

function snapshot(bones) {
  return bones.map(node => {
    const pose = [...node.position.toArray(), ...node.quaternion.toArray(), ...node.scale.toArray()]
    if (!pose.every(Number.isFinite)) throw new Error('Non-finite joint pose')
    return pose
  })
}

function changed(before, after) {
  if (before.length !== after.length) throw new Error('Joint list changed between samples')
  // A quaternion and its opposite encode the same orientation.
  return before.filter((pose, i) => {
    const next = after[i]
    const different = sign => pose.some((x, j) => Math.abs(x - (j >= 3 && j < 7 ? sign : 1) * next[j]) > 1e-6)
    return different(1) && different(-1)
  }).length
}

// Compare each controlled channel with its raw GLB interpolation. Counting
// moving joints alone cannot detect two equally frozen viewer sessions.
export function poseChecker(bones, checks) {
  const joints = new Map()
  for (const bone of bones) {
    const name = bone.userData.name
    joints.set(name, joints.has(name) ? null : bone)
  }
  return phase => {
    for (const check of checks) {
      const { name, property } = check
      const expected = check[phase]
      const actual = joints.get(name)?.[property]?.toArray()
      const near = sign => actual?.length === expected.length
        && actual.every((v, i) => Math.abs(sign * v - expected[i]) <= 2e-5 * Math.max(1, Math.abs(expected[i])))
      if (!near(1) && (property !== 'quaternion' || !near(-1))) {
        throw new Error('Turret pose mismatch ' + JSON.stringify({ name, property, phase, expected, actual }))
      }
    }
  }
}

async function observe({ tank, state, key, input }, { channels, ...preview }, turn, hide) {
  const scene = new THREE.Scene()
  const base = new THREE.Group()
  scene.add(base)
  let angle = 0, visible = true
  const host = createAppearanceScene({
    getScene: () => scene, getTank: () => base, getTankId: () => tank, getTurretDeg: () => angle,
    paintAllowed: () => visible, garageAllowed: () => false, disposeDetachedModel: disposeObject3D,
  })
  try {
    const paint = { key, names: {}, kind: [], presets: { [tank]: { preview } } }
    const result = await host.select({ tankId: tank, paint, paintState: state, attachment: null, garage: null })
    if (result.paint === 'error') throw new Error('Camouflage load failed ' + preview.file)
    host.show(input.start)
    const model = host.getVisualModel()
    if (!model || model === base || !model.visible) throw new Error('Missing selected preview ' + preview.file)
    const bones = []
    model.traverse(node => { if (node.isBone) bones.push(node) })
    const verify = poseChecker(bones, channels)
    verify('rest')
    const start = snapshot(bones)
    host.show(input.early)
    verify('rest')
    const early = snapshot(bones)
    angle = turn ? input.angleDeg : 0
    visible = !hide
    host.show(input.turn)
    host.show(input.hidden)
    if (model.visible !== visible) throw new Error('Preview visibility drift')
    visible = true
    host.show(input.reveal)
    if (!model.visible) throw new Error('Preview did not resume')
    verify(turn ? 'reveal' : 'rest')
    const reveal = snapshot(bones)
    host.show(input.later)
    verify(turn ? 'later' : 'rest')
    const later = snapshot(bones)
    host.show(input.early)
    verify('rest')
    if (changed(early, snapshot(bones))) throw new Error('Rewind changed the earlier pose ' + preview.file)
    return { start, early, reveal, later, partial: result.paint === 'unsupported' }
  } finally {
    host.dispose()
  }
}

async function measure(sample, preview) {
  // Never compare bone indices across releases. Run three fresh sessions
  // of one asset with exactly one change to the supplied host history.
  const still = await observe(sample, preview, false, false)
  const turned = await observe(sample, preview, true, false)
  const hidden = await observe(sample, preview, true, true)
  if (changed(still.start, turned.start) || changed(still.start, hidden.start)) throw new Error('Initial pose drift')
  if (changed(turned.reveal, hidden.reveal)) throw new Error('Hidden observation lost ' + preview.file)
  return {
    partial: still.partial, bones: still.start.length, turretChannels: preview.channels.length,
    neutralMotion: still.start.length ? { early: changed(still.start, still.early), later: changed(still.start, still.later) } : null,
    angleResponse: still.start.length ? changed(still.reveal, turned.reveal) : null,
    revealMatched: still.start.length ? true : null, rewindMatched: still.start.length ? true : null,
  }
}

export async function measureCamouflageHost(sample) {
  return { previous: await measure(sample, sample.previous), candidate: await measure(sample, sample.candidate) }
}
