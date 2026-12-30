import { jointLayer } from './browser-fixtures/attachment-joint-burst.js'
import { GLB_BUFFER } from '@gltf-transform/core'
import * as THREE from 'three'
import { expect, it } from 'vitest'
import { disposeObject3D } from '../src/scene/materialDispose.ts'
import { measureParticleLayers } from './browser-fixtures/particle-submission.js'
import { verifySceneBindings } from './verify-scene-assets.mjs'
import { verifyRateOwners, verifyRateRegistrations } from './verify-attachment-rates.mjs'

function meshRow() {
  const frame = [0, 0, 1, 1]
  const constant = { keys: [[0, 1, 0, 0]], hold: [0] }
  return {
    name: 'spark', mesh: 0, texture: 0, rect: frame, frames: [frame], blend: 'additive',
    doubleSided: true, backSide: false, softDepthSlope: 5, environmentFog: true,
    position: [0, 0, 0], offset: 0, repeatCount: 1, duration: .5, life: .125, lifeVariation: .125,
    count: 45, countVariation: 25, radius: .1, innerRadius: 0, emissionBasis: [0, 0, 0, 1],
    speed: 1, speedVariation: 1, velocityOverLife: [[0, 1], [1, .25]],
    size: [.1, .1, .1], sizeVariation: [.2, .2, .2], sizeOverLife: [[0, 0], [1, 1]],
    orientation: 8, angleVariation: [1, 1, -1], color: [1, 1, 1], alphaSegments: constant,
    uvScale: [1, 1], uvSpeed: [2, 0],
    mask: { texture: 1, frames: [frame], speed: [2, 0], scale: [.3, .3] },
    vertexAnimation: { texture: 2, frames: [frame], overLife: constant, masked: false, scale: [1, 1],
      speed: [1, 1], randomFrameOnStart: false, amplitude: .5 },
    lod: { distances: [5, 35, 75, 150], active: [true, true, true, false] },
    detachedBurst: { schema: 1, finish: .25, end: .1, gap: .05,
      poses: Array.from({ length: 30 }, (_, i) => [i / 60, 0, 0, 0, 0, 0, 1]) },
  }
}

function fixture() {
  const row = meshRow()
  const source = 'sample.sc2'
  const registrations = [0, 1].map(() => ({
    state: 'damaged', part: { source, partial: true, states: { damaged: { scene: 0, partial: true } } },
  }))
  const support = { schema: 1, source, partial: true, actionPartial: false, unboundChannels: 0,
    particles: { requires_detached_mesh_inputs: 1 } }
  const extras = { wotbDetachedMeshes: { schema: 1, layers: [row] }, wotbPreviewSupport: support }
  const attributes = { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }
  const primitive = { attributes, mode: 4, indices: 3 }
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQ52X9DwABkQEpCCro4QAAAABJRU5ErkJggg==', 'base64')
  const bytes = Buffer.alloc(104 + image.length)
  new Float32Array(bytes.buffer, bytes.byteOffset, 24).set([
    0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
  ])
  new Uint16Array(bytes.buffer, bytes.byteOffset + 96, 3).set([0, 1, 2])
  bytes.set(image, 104)
  const json = {
    asset: { version: '2.0' }, scenes: [{ nodes: [0], extras }], nodes: [{}],
    meshes: [{ primitives: [primitive] }],
    samplers: [{ wrapS: 10497, wrapT: 10497, magFilter: 9729, minFilter: 9729 }],
    textures: [0, 1, 2].map(source => ({ source, sampler: 0 })),
    images: [0, 1, 2].map(() => ({ bufferView: 4, mimeType: 'image/png' })),
    buffers: [{ byteLength: bytes.length }],
    bufferViews: [[0, 36], [36, 36], [72, 24], [96, 6], [104, image.length]]
      .map(([byteOffset, byteLength]) => ({ buffer: 0, byteOffset, byteLength })),
    accessors: ['VEC3', 'VEC3', 'VEC2', 'SCALAR'].map((type, bufferView) => ({
      bufferView, type, count: 3, componentType: bufferView === 3 ? 5123 : 5126,
    })),
  }
  async function run() {
    verifyRateOwners(json, true)
    await verifyRateRegistrations(registrations, extras, json, { [GLB_BUFFER]: bytes })
  }
  return { row, support, json, extras, registrations, attributes, primitive, bytes, run }
}

it('requires a validated scene envelope and a matching input diagnostic on every mount', async () => {
  const valid = fixture()
  await valid.run()
  expect(() => verifyRateOwners(valid.json, false)).toThrow()
  for (const change of [
    x => { delete x.extras.wotbDetachedMeshes }, x => { x.extras.wotbDetachedMeshes.schema = 0 },
    x => { x.extras.wotbDetachedMeshes.layers = [] }, x => { x.support.partial = false },
    x => { x.support.particles.requires_detached_mesh_inputs = 2 },
    x => { x.support.particles.requires_detached_mesh_inputs = 17; x.extras.wotbDetachedMeshes.layers = Array(17).fill(x.row) },
    x => { x.registrations[1].part.source = 'other.sc2' }, x => { delete x.registrations[1].part.states.damaged.partial },
    x => { x.registrations[1].part.states.damaged.partial = false }, x => { x.extras.gunEffectEnd = 1 },
    x => { x.json.nodes[0].extras = x.extras }, x => { x.extras.ambientMeshParticles = [x.row] },
    x => { x.extras.ambientMeshParticles = [{ detached: x.row }] },
    x => { x.extras.ambientParticles = [x.row] }, x => { x.extras.wotbNestedRates = { schema: 1, layers: [x.row] } },
    x => { delete x.row.detachedBurst }, x => { x.row.detachedBurst.poses.pop() },
    x => { x.row.vertexAnimation.amplitude = null }, x => { x.row.mask.frames = [] },
    x => { x.row.countVariation = 300 }, x => { x.row.duration = .4 },
  ]) {
    const f = fixture()
    change(f)
    await expect(f.run()).rejects.toThrow()
  }
})

it('checks all three repeat samplers, vertex channels and actual triangle indices', async () => {
  for (const change of [
    x => { x.row.mesh = 1 }, x => { x.primitive.mode = 5 }, x => { x.json.meshes[0].primitives.push(x.primitive) },
    x => { delete x.attributes.NORMAL }, x => { x.attributes.TEXCOORD_0 = 0 }, x => { x.attributes.COLOR_0 = 1 },
    x => { x.json.accessors[1].count-- }, x => { x.json.accessors[3].count-- },
    x => { x.json.bufferViews[2].byteLength-- }, x => { x.bytes.writeFloatLE(NaN, 0) },
    x => { x.bytes.writeUInt16LE(3, 100) }, x => { x.json.samplers[0].minFilter = 9987 },
    x => { x.json.samplers[0].wrapT = 33071 }, x => { x.row.mask.texture = 0 },
    x => { delete x.json.textures[2].sampler }, x => { x.json.textures[1].source = 8 },
    x => { x.json.bufferViews[4].byteLength++ },
  ]) {
    const f = fixture()
    change(f)
    await expect(f.run()).rejects.toThrow()
  }
})

it('separates detached slots from ordinary mesh timelines even when the total count is unchanged', () => {
  const root = new THREE.Group(), group = new THREE.Group()
  group.name = 'AttachmentMeshParticles'
  root.userData.ambientMeshParticles = [{ motion: { schema: 2 } }]
  root.userData.wotbDetachedMeshes = { schema: 1, layers: [meshRow()] }
  root.add(group)
  try {
    // 15 ticks of lifetime at up to 70/s reserve 18 slots.
    for (let i = 0; i <= 18; i++) {
      const material = new THREE.ShaderMaterial({ defines: { MESH_TIMELINE: 1, MESH_DETACHED_BURST: i ? 1 : 0 } })
      group.add(new THREE.Mesh(new THREE.BufferGeometry(), material))
    }
    const { meshes, timelines } = measureParticleLayers(root)
    expect(meshes).toEqual({ expected: 19, built: 19, hidden: 0, submitted: 0 })
    expect(timelines).toHaveLength(1)
    expect(timelines[0][0]).toBe(group.children[0])
    for (const mesh of group.children) mesh.onAfterRender(null, { overrideMaterial: null })
    expect(meshes.submitted).toBe(19)
    group.children[1].material.defines.MESH_DETACHED_BURST = 0
    expect(() => measureParticleLayers(root)).toThrow(/槽位/)
    group.children[0].material.defines.MESH_DETACHED_BURST = 1
    expect(() => measureParticleLayers(root)).toThrow(/槽位/)
  } finally {
    disposeObject3D(root)
  }
})

function sparseFixture() {
  const f = fixture()
  const { json, extras, support } = f
  delete extras.wotbDetachedMeshes
  support.particles = { requires_sparse_mesh_inputs: 1 }
  const rect = [0, 0, 1, 1]
  const row = {
    name: 'dots', mesh: 0, texture: 0, frames: [rect], rect, mask: { texture: 1, frames: [rect], scale: [1, 1] },
    matrix: new THREE.Matrix4().toArray(), orientation: 8, ignoreWorldScale: true, blend: 'additive',
    doubleSided: false, backSide: false, color: [1, 1, 1], alphaSegments: { keys: [[0, 1, 0, 0]], hold: [0] },
    uvScale: [1, 1], uvSpeed: [.55, 0], size: [1, 1, 1], duration: 10000, life: 1.7,
    offset: 0, prewarm: 0, count: 0, countVariation: .5, clearOnRestart: true,
  }
  const plan = { schema: 1, jointUid: 'marker', layers: [row] }
  json.samplers.push({ ...json.samplers[0], wrapS: 33071, wrapT: 33071 })
  json.textures[1].sampler = 1
  json.nodes = [{ children: [1, 2] }, { mesh: 0, skin: 0 }, { extras: { wotbSparseMeshes: plan } }]
  json.skins = [{ skeleton: 2, joints: [2], extras: { wotbJointUids: ['marker'] } }]
  json.accessors.push({ componentType: 5126, type: 'SCALAR', count: 3, max: [1] })
  json.animations = [{
    name: 'idle', channels: [{ target: { node: 2, path: 'translation' }, sampler: 0 }],
    samplers: [{ input: 4, output: 0 }],
    extras: {
      wotbMotionClock: { duration: 1, playbackRate: .65, rewindOnFinish: false },
      wotbMotionBinding: { schema: 2, owners: 1, unboundOwners: 0, skins: [0],
        tracks: [{ uid: 'marker', paths: ['translation'], targets: [2] }] },
    },
  }]
  extras.wotbPreviewAnimations = [0]
  extras.wotbAttachmentMotion = { idle: [{ at: 0, repeats: 1 }, { at: 3, repeats: 1 }] }
  return { ...f, row, plan, async run() {
    verifySceneBindings(json, [0])
    const sparse = verifyRateOwners(json, true)
    await verifyRateRegistrations(f.registrations, extras, json, { [GLB_BUFFER]: f.bytes }, sparse.get(json.scenes[0]))
  } }
}

it('binds sparse meshes to the exact joint, active clip, ordered cues and declared partial mounts', async () => {
  const normal = sparseFixture()
  await normal.run()
  expect(() => verifyRateOwners(normal.json, false)).toThrow()
  const once = sparseFixture()
  Object.assign(once.row, { offset: .5, repeatCount: 1 })
  await once.run()
  for (const change of [
    x => { x.plan.jointUid = 'other' }, x => { x.plan.schema = 2 }, x => { x.plan.layers = [] },
    x => { x.plan.layers = Array(17).fill(x.row); x.support.particles.requires_sparse_mesh_inputs = 17 },
    x => { x.json.nodes[0].extras = { wotbSparseMeshes: x.plan } },
    x => { x.json.nodes.push({ extras: { wotbSparseMeshes: x.plan } }) },
    x => { x.extras.wotbSparseMeshes = x.plan }, x => { x.extras.ambientMeshParticles = [x.row] },
    x => { x.extras.ambientMeshParticles = [{ sparse: x.row }] }, x => { x.extras.ambientParticles = [x.row] },
    x => { delete x.json.animations[0].extras.wotbMotionBinding },
    x => { delete x.json.animations[0].extras.wotbMotionClock },
    x => { x.json.skins.push(structuredClone(x.json.skins[0])) },
    x => { x.json.nodes[1].skin = 1 }, x => { x.json.skins[0].extras.wotbJointUids[0] = 'moved' },
    x => { x.extras.wotbAttachmentMotion.idle[0].at = 1 }, x => { x.extras.wotbAttachmentMotion.idle[1].at = 0 },
    x => { x.extras.wotbAttachmentMotion.idle[0].repeats = -1 }, x => { delete x.extras.wotbAttachmentMotion },
    x => { x.support.partial = false }, x => { x.support.particles.requires_sparse_mesh_inputs++ },
    x => { x.registrations[1].part.source = 'other' }, x => { delete x.registrations[1].part.states.damaged.partial },
    x => { x.json.samplers[0].wrapS = 33071 }, x => { x.json.samplers[1].wrapT = 10497 },
    x => { x.row.matrix[0] = -1 }, x => { x.row.countVariation = .25 }, x => { x.row.life = 2.1 },
    x => { x.row.offset = .5 }, x => { x.row.repeatCount = 1 }, x => { x.row.ignoreWorldScale = false },
  ]) {
    const candidate = sparseFixture()
    change(candidate)
    await expect(candidate.run()).rejects.toThrow()
  }
})

it('keeps pivoted joint bursts tied to the exact skin, frame, schedule and diagnostics', async () => {
  function make() {
    const f = sparseFixture()
    const row = { ...jointLayer(), texture: 1 }
    const joint = { schema: 1, jointUid: 'marker', layers: [row] }
    f.json.nodes[2].extras.wotbJointBursts = joint
    f.support.particles.requires_joint_burst_inputs = 1
    return { ...f, row, joint }
  }
  await make().run()
  for (const change of [
    f => { f.joint.jointUid = 'other' }, f => { f.joint.schema = 0 }, f => { f.joint.layers = [] },
    f => { f.joint.layers = Array(17).fill(f.row); f.support.particles.requires_joint_burst_inputs = 17 },
    f => { f.extras.wotbJointBursts = f.joint }, f => { f.extras.ambientParticles = [f.row] },
    f => { delete f.support.particles.requires_joint_burst_inputs }, f => { f.row.texture = 0 },
    f => { delete f.json.nodes[2].extras.wotbJointBursts }, f => { f.row.spinYZ = [1] },
    f => { f.json.nodes[0].extras = { wotbJointBursts: f.joint } },
  ]) {
    const f = make()
    change(f)
    await expect(f.run()).rejects.toThrow()
  }
})

it('accounts for each sparse slot under a hidden parent without adding it to old timeline probes', () => {
  const parent = new THREE.Group(), bone = new THREE.Bone(), group = new THREE.Group()
  parent.add(bone)
  bone.userData.wotbSparseMeshes = sparseFixture().plan
  bone.add(group)
  group.name = 'AttachmentMeshParticles'
  const material = new THREE.ShaderMaterial({ defines: { MESH_TIMELINE: 1, MESH_SPARSE: 1 } })
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material)
  group.add(mesh)
  try {
    parent.visible = false
    const hidden = measureParticleLayers(parent)
    expect(hidden.meshes).toEqual({ expected: 1, built: 1, hidden: 1, submitted: 0 })
    parent.visible = true
    const live = measureParticleLayers(parent)
    mesh.onAfterRender(null, { overrideMaterial: null })
    expect(live.meshes).toEqual({ expected: 1, built: 1, hidden: 0, submitted: 1 })
    expect(live.timelines).toHaveLength(0)
    material.defines.MESH_TIMELINE = 0
    expect(() => measureParticleLayers(parent)).toThrow(/时间轴/)
    material.defines.MESH_TIMELINE = 1
    material.defines.MESH_SPARSE = 0
    expect(() => measureParticleLayers(parent)).toThrow(/槽位/)
    material.defines.MESH_DETACHED_BURST = 1
    expect(() => measureParticleLayers(parent)).toThrow(/槽位/)
  } finally {
    disposeObject3D(parent)
  }
})
