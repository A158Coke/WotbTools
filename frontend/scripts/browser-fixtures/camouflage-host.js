import * as THREE from 'three'
import { createAppearanceScene } from '../../src/scene/tankViewer/appearanceScene.ts'
import { disposeObject3D } from '../../src/scene/materialDispose.ts'

function bonesOf(model) {
  const bones = []
  model.traverse(node => { if (node.isBone) bones.push(node) })
  return bones
}

function skinsOf(model) {
  const meshes = []
  model.traverse(node => { if (node.isSkinnedMesh) meshes.push(node) })
  return meshes
}

// A mesh can be rebound without changing a single node in the visible tree.
// Retain ordered bone identities, but copy the mutable bind transforms.
function bindingOf(mesh) {
  const { skeleton, bindMode } = mesh
  const bones = skeleton.bones.slice()
  const inverses = skeleton.boneInverses.map(matrix => matrix.clone())
  const bind = mesh.bindMatrix.clone(), inverse = mesh.bindMatrixInverse.clone()
  return current => current === mesh && current.skeleton === skeleton && current.bindMode === bindMode
    && bind.equals(current.bindMatrix) && inverse.equals(current.bindMatrixInverse)
    && bones.length === skeleton.bones.length && inverses.length === skeleton.boneInverses.length
    && bones.every((bone, i) => bone === skeleton.bones[i])
    && inverses.every((matrix, i) => matrix.equals(skeleton.boneInverses[i]))
}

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

async function observe({ tank, state, key, input }, { channels, ...preview }, turn, hide, hooks = {}) {
  const scene = new THREE.Scene()
  const base = new THREE.Group()
  scene.add(base)
  let angle = 0, visible = true
  const host = createAppearanceScene({
    getScene: () => scene, getTank: () => base, getTankId: () => tank, getTurretDeg: () => angle,
    paintAllowed: () => visible, garageAllowed: () => false, disposeDetachedModel: disposeObject3D,
  })
  function show(at) {
    host.show(at)
    hooks.onStep?.()
  }
  try {
    const paint = { key, names: {}, kind: [], presets: { [tank]: { preview } } }
    const result = await host.select({ tankId: tank, paint, paintState: state, attachment: null, garage: null })
    // The first show can undo a write made while the peer was loading.
    hooks.onLoad?.()
    if (result.paint === 'error') throw new Error('Camouflage load failed ' + preview.file)
    show(input.start)
    const model = host.getVisualModel()
    if (!model || model === base || !model.visible) throw new Error('Missing selected preview ' + preview.file)
    const bones = bonesOf(model)
    const verify = poseChecker(bones, channels)
    verify('rest')
    const start = snapshot(bones)
    show(input.early)
    verify('rest')
    const early = snapshot(bones)
    angle = turn ? input.angleDeg : 0
    visible = !hide
    show(input.turn)
    show(input.hidden)
    if (model.visible !== visible) throw new Error('Preview visibility drift')
    visible = true
    show(input.reveal)
    if (!model.visible) throw new Error('Preview did not resume')
    verify(turn ? 'reveal' : 'rest')
    const reveal = snapshot(bones)
    const skins = skinsOf(model)
    if (hooks.atReveal) {
      const bindings = skins.map(bindingOf)
      const check = () => {
        const current = bonesOf(model), meshes = skinsOf(model)
        if (host.getVisualModel() !== model || model.parent !== scene || !model.visible
            || current.length !== bones.length || current.some((bone, i) => bone !== bones[i])
            || meshes.length !== bindings.length || bindings.some((matches, i) => !matches(meshes[i]))
            || changed(reveal, snapshot(current))) {
          throw new Error('Camouflage isolation lost while paused ' + preview.file)
        }
      }
      await hooks.atReveal(check)
      check() // The peer has now been disposed, before this host updates again.
    }
    show(input.later)
    verify(turn ? 'later' : 'rest')
    const later = snapshot(bones)
    show(input.early)
    verify('rest')
    if (changed(early, snapshot(bones))) throw new Error('Rewind changed the earlier pose ' + preview.file)
    return { start, early, reveal, later, skinnedMeshes: skins.length, partial: result.paint === 'unsupported' }
  } finally {
    host.dispose()
  }
}

function compareSession(reference, actual, file) {
  // Only compare snapshots from the same release and the same input history.
  const phases = ['start', 'early', 'reveal', 'later']
  if (actual.partial !== reference.partial || actual.skinnedMeshes !== reference.skinnedMeshes
      || phases.some(phase => changed(reference[phase], actual[phase]))) {
    throw new Error('Camouflage isolation drift ' + file)
  }
}

async function measure(sample, side, peer, baseline) {
  const preview = sample[side], still = baseline[side]
  const turned = await observe(sample, preview, true, false)
  let isolationChecks = 0
  const hidden = await observe(sample, preview, true, true, {
    async atReveal(check) {
      // The peer runs on its own clock, without the paused host's turret turn.
      const other = await observe(sample, sample[peer], false, false, {
        onLoad: check,
        onStep() {
          check()
          isolationChecks++
        },
      })
      compareSession(baseline[peer], other, sample[peer].file)
    },
  })
  if (changed(still.start, turned.start) || changed(still.start, hidden.start)) throw new Error('Initial pose drift')
  compareSession(turned, hidden, preview.file)
  return {
    isolationChecks, skinnedMeshes: hidden.skinnedMeshes, partial: still.partial,
    bones: still.start.length, turretChannels: preview.channels.length,
    neutralMotion: still.start.length ? { early: changed(still.start, still.early), later: changed(still.start, still.later) } : null,
    angleResponse: still.start.length ? changed(still.reveal, turned.reveal) : null,
    revealMatched: still.start.length ? true : null, rewindMatched: still.start.length ? true : null,
  }
}

export async function measureCamouflageHost(sample) {
  const baseline = {
    previous: await observe(sample, sample.previous, false, false),
    candidate: await observe(sample, sample.candidate, false, false),
  }
  return {
    previous: await measure(sample, 'previous', 'candidate', baseline),
    candidate: await measure(sample, 'candidate', 'previous', baseline),
  }
}
