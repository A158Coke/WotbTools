import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { GLB_BUFFER } from '@gltf-transform/core'
import { sceneNodes } from './verify-scene-assets.mjs'
import { validMotionClock } from '../src/scene/motionClock.ts'
import { attachmentPartial, previewAnimations } from '../src/scene/tankViewer/appearance.ts'

// Check the declared archive independently of the renderer. A missing
// observer can leave a malformed row undrawn, so a browser pass alone
// isn't evidence that its clock or modifier is usable.
function checkSpeedCurve(line, end, limit, modifier = false) {
  const { keys, hold } = line ?? {}
  assert(Array.isArray(keys) && keys.length >= (modifier ? 2 : 1) && keys.length <= (modifier ? 8 : 64))
  assert(Array.isArray(hold) && hold.length === keys.length && hold.every(v => v === 0 || (!modifier && v === 1)))
  assert(keys.every(k => Array.isArray(k) && k.length === 4 && k.every(Number.isFinite)))
  assert(keys[0][0] === 0 && keys.at(-1)[0] <= end)
  if (modifier) assert(keys[0][1] === 0 && keys.at(-1)[1] === 1)
  for (const [i, [t, value, outgoing, incoming]] of keys.entries()) {
    assert(value >= 0 && value <= limit)
    if (!keys[i + 1]) continue
    const [next, target] = keys[i + 1]
    const span = next - t
    assert(span > 0)
    if (modifier) {
      assert(target >= value && outgoing === (target - value) / span && incoming === outgoing)
    } else {
      assert(Math.abs(value + span * outgoing / 3) <= limit && Math.abs(target - span * incoming / 3) <= limit)
    }
  }
}

function checkRateGeometry(row) {
  const vector = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite)
  assert(vector(row.position, 3) && vector(row.color, 3))
  if (row.shape === 'rect') assert(vector(row.rectSize, 3) && row.rectSize.every(x => x >= 0))
  assert([row.size, row.sizeVariation].every(v => vector(v, 2) && v.every(x => x >= 0)))
  assert([row.radius, row.innerRadius, row.range, row.angleBase, row.angleVariation,
    row.rotation, row.rotationVariation, row.spin, row.alpha].every(Number.isFinite))
  assert(row.alpha >= 0 && row.alpha <= 1 && row.innerRadius >= 0 && row.innerRadius <= row.radius)
  assert(Array.isArray(row.frames) && row.frames.length > 0 && row.frames.length <= 64
    && row.frames.every(frame => vector(frame, 8)))
  for (const curve of [row.alphaOverLife, row.sizeOverLife]) {
    assert(Array.isArray(curve) && curve.length > 0 && curve.length <= 8
      && curve.every((pair, i) => vector(pair, 2) && pair[0] >= 0 && pair[1] >= 0
        && (i === 0 || pair[0] > curve[i - 1][0])))
  }
}

function checkSpeedLayer(row, textures) {
  assert(row?.shape === 'rect' && row.blend === 'additive' && row.clearOnRestart === true && row.offset === 0)
  assert(Number.isSafeInteger(row.texture) && textures?.[row.texture])
  assert(Number.isSafeInteger(row.orientation) && row.orientation > 0 && row.orientation <= 15)
  assert(Array.isArray(row.birthWindow) && row.birthWindow.length === 2)
  const [start, end] = row.birthWindow
  assert([start, end, row.duration, row.count, row.countVariation, row.life, row.lifeVariation].every(Number.isFinite))
  assert(start >= 0 && end - start >= 1 / 60 && end <= row.duration && row.duration <= 1024)
  assert(row.count > 0 && row.countVariation >= 0 && row.count + row.countVariation <= 60)
  assert(row.life > 0 && row.lifeVariation >= 0 && row.life + row.lifeVariation <= 6)
  assert(row.speed === 0 && row.speedVariation === 0)
  const otherClocks = ['effectCues', 'layerLoop', 'spawnWindow', 'mapSingleCycle', 'repeatCount', 'prewarm',
    'socketStepPoses', 'socketBirthPoses', 'parentPath', 'parentBurst', 'nestedSource', 'singleParticle',
    'startEvent', 'stopAt', 'destructibleId', 'forceCycle', 'constantForces', 'frequencyWinds', 'simpleForce',
    'particleGravity', 'pointGravity', 'detachedBurst', 'flow', 'noise', 'winds', 'wind', 'stretchVelocity', 'ignoreWorldScale',
    'environmentFog', 'velocityOverLife']
  assert(!otherClocks.some(key => Object.hasOwn(row, key)), 'Unexpected speed layer clock')
  checkRateGeometry(row)
  checkSpeedCurve(row.speedModifier, 1, 1, true)
  checkSpeedCurve(row.countSegments, end, row.count)
  checkSpeedCurve(row.countVariationSegments, end, row.countVariation)
  if (start) assert(row.countSegments.keys.length === 1 && row.countVariationSegments.keys.length === 1)
}

function verifySpeedRegistrations(references, extras, textures) {
  const envelope = extras?.wotbSpeedRates
  const support = extras?.wotbPreviewSupport
  const requires = support?.particles?.requires_vehicle_speed
  if (envelope !== undefined) {
    assert(envelope?.schema === 1 && Array.isArray(envelope.layers) && envelope.layers.length > 0
      && envelope.layers.length <= 16 && requires === envelope.layers.length && support.partial === true,
    'Invalid speed layer count or diagnostics')
    for (const row of envelope.layers) checkSpeedLayer(row, textures)
  } else assert.equal(requires, undefined, 'Missing speed envelope')
  for (const { part, state } of references) {
    const selector = part.states?.[state]
    if (envelope === undefined) assert.equal(selector?.speedPreview, undefined, 'Unexpected speed preview')
    else assert(state && selector?.speedPreview === true && selector.partial === true && part.source === support.source,
      'Mismatched speed preview registration')
  }
}

// Load the same schema as the renderer from this checkout, never from a candidate.
let particleSchema, meshSchema, sparseSchema, jointSchema
async function validator(file) {
  const { runnerImport } = await import('vite')
  const root = fileURLToPath(new URL('../', import.meta.url))
  const path = fileURLToPath(new URL(file, import.meta.url))
  const { module } = await runnerImport(path, { root })
  return module
}

function checkClampedTexture(row, json) {
  const texture = json.textures?.[row.texture]
  assert(Number.isSafeInteger(row.texture) && row.texture >= 0 && Number.isSafeInteger(texture?.sampler))
  const sampler = json.samplers?.[texture.sampler]
  assert(sampler?.wrapS === 33071 && sampler.wrapT === 33071 && sampler.magFilter === 9729 && sampler.minFilter === 9729)
  return texture
}

function checkPartialMounts(references, support, label) {
  for (const { part, state } of references) {
    assert(part.source === support.source && attachmentPartial([part], state), 'Unmarked ' + label + ' mount')
  }
}

function rejectMisplacedBursts(extras, scene) {
  if (!extras) return
  if (!scene) {
    assert(extras.wotbDetachedRates === undefined && extras.wotbDetachedMeshes === undefined
      && extras.wotbPreviewSupport?.particles?.requires_detached_mesh_inputs === undefined
      && extras.wotbPreviewSupport?.particles?.requires_detached_burst_inputs === undefined,
    'Detached rates require an attachment scene')
  }
  assert(!extras.ambientMeshParticles?.some(row => row?.detached !== undefined || row?.sparse !== undefined),
    'Internal detached mesh binding in an ordinary layer')
  const ordinary = [extras.ambientParticles, extras.ambientMeshParticles, extras.ambientSprites,
    extras.wotbSpeedRates?.layers, extras.wotbNestedRates?.layers]
  for (const rows of ordinary) {
    assert(!rows?.some(row => row?.spinYZ !== undefined || row?.detachedBurst !== undefined || (row?.mesh !== undefined && row.countVariation !== undefined)),
      'Mesh or burst outside its envelope')
  }
}

// The GLB may carry several previews with identical animation names. Bind
// the actual drawn skin and the selected clip by node and track identity.
function checkSparseClock(json, scene, nodes, joint, uid) {
  const skins = new Set()
  for (const id of nodes) {
    const node = json.nodes[id]
    if (json.meshes?.[node.mesh] && json.skins?.[node.skin]?.joints.includes(joint)) skins.add(node.skin)
  }
  assert(skins.size === 1 && json.skins.filter(skin => skin.joints.includes(joint)).length === 1,
    'Missing or shared sparse mesh skin')
  const [index] = skins
  const skin = json.skins[index]
  const names = skin.extras?.wotbJointUids
  assert(Array.isArray(names) && names[skin.joints.indexOf(joint)] === uid && names.filter(name => name === uid).length === 1,
    'Wrong sparse mesh joint UID')
  const clips = previewAnimations(json.animations ?? [], scene.extras?.wotbPreviewAnimations, json.scenes.length > 1)
  const owners = clips?.filter(clip => clip.channels.some(c => c.target.node === joint))
  assert(owners?.length === 1, 'Missing or shared sparse mesh clip')
  const [clip] = owners
  const proof = clip.extras?.wotbMotionBinding
  assert(proof?.schema === 2 && proof.owners === 1 && proof.unboundOwners === 0
    && proof.skins.length === 1 && proof.skins[0] === index
    && proof.tracks.some(track => track.uid === uid && track.targets.includes(joint))
    && validMotionClock(clip.extras.wotbMotionClock), 'Invalid sparse mesh motion binding')
  const cues = scene.extras?.wotbAttachmentMotion?.[clip.name]
  assert(Array.isArray(cues) && cues.length && cues.every((cue, i) =>
    Number.isFinite(cue.at) && (i ? cue.at > cues[i - 1].at : cue.at === 0)
    && cue.repeats === 1 && Object.keys(cue).length === 2), 'Invalid sparse mesh cues')
}

function jointOwners(json, pending) {
  const byScene = new Map()
  if (!pending.size) return byScene
  const claimed = new Set()
  for (const scene of json.scenes) {
    const nodes = sceneNodes(json, scene)
    for (const id of nodes) {
      if (!pending.has(id)) continue
      assert(!claimed.has(id), 'Sparse mesh joint shared across scenes')
      claimed.add(id)
      const extra = json.nodes[id].extras
      if (!byScene.has(scene)) byScene.set(scene, { sparse: [], joint: [] })
      const { sparse, joint } = byScene.get(scene)
      for (const [plan, rows] of [[extra.wotbSparseMeshes, sparse], [extra.wotbJointBursts, joint]]) {
        if (plan === undefined) continue
        assert(plan?.schema === 1 && typeof plan.jointUid === 'string' && plan.jointUid
          && Array.isArray(plan.layers) && plan.layers.length > 0 && plan.layers.length <= 16, 'Invalid joint envelope')
        checkSparseClock(json, scene, nodes, id, plan.jointUid)
        rows.push(...plan.layers)
      }
    }
  }
  assert.equal(claimed.size, pending.size, 'Unreachable sparse mesh joint')
  return byScene
}

export function verifyRateOwners(json, attachment) {
  const sparse = new Set()
  rejectMisplacedBursts(json.extras, false)
  assert(json.extras?.wotbSparseMeshes === undefined && json.extras?.wotbJointBursts === undefined
    && json.extras?.wotbPreviewSupport?.particles?.requires_joint_burst_inputs === undefined
    && json.extras?.wotbPreviewSupport?.particles?.requires_sparse_mesh_inputs === undefined, 'Unexpected root sparse mesh')
  for (const [id, node] of (json.nodes ?? []).entries()) {
    if (node.extras?.wotbSparseMeshes !== undefined || node.extras?.wotbJointBursts !== undefined) {
      assert(attachment, 'Sparse meshes require an attachment')
      sparse.add(id)
    }
    assert(node.extras?.wotbPreviewSupport?.particles?.requires_sparse_mesh_inputs === undefined
      && node.extras?.wotbPreviewSupport?.particles?.requires_joint_burst_inputs === undefined,
      'Sparse diagnostics require a scene owner')
    rejectMisplacedBursts(node.extras, false)
    if (attachment) {
      assert(node.extras?.wotbSpeedRates === undefined, 'Speed layers require a scene owner')
      assert(!node.extras?.ambientParticles?.some(row => row?.pointGravity !== undefined),
        'Point gravity requires a scene owner')
    }
  }
  for (const scene of json.scenes) {
    assert(scene.extras?.wotbSparseMeshes === undefined && scene.extras?.wotbJointBursts === undefined, 'Expected a joint')
    if (!attachment) assert.equal(scene.extras?.wotbPreviewSupport?.particles?.requires_joint_burst_inputs, undefined)
    if (!attachment) assert.equal(scene.extras?.wotbPreviewSupport?.particles?.requires_sparse_mesh_inputs, undefined)
    rejectMisplacedBursts(scene.extras, attachment)
  }
  return jointOwners(json, sparse)
}

function detachedLayers(references, extras, envelope, diagnostic, label) {
  const support = extras?.wotbPreviewSupport
  const required = support?.particles?.[diagnostic]
  if (envelope === undefined) {
    assert.equal(required, undefined, 'Missing ' + label + ' envelope')
    return []
  }
  assert(envelope?.schema === 1 && Array.isArray(envelope.layers) && envelope.layers.length > 0
    && envelope.layers.length <= 16 && envelope.layers.length === required && support.partial === true,
  'Invalid ' + label + ' count or diagnostics')
  checkMeshMounts(references, extras, label)
  return envelope.layers
}

function checkMeshMounts(references, extras, label) {
  const support = extras.wotbPreviewSupport
  assert(extras.gunEffectEnd === undefined && extras.wotbAttachmentRelayPeriod === undefined
    && extras.wotbAttachmentParticleLoop === undefined && extras.wotbAttachmentHideAt === undefined,
  'Conflicting ' + label + ' clock')
  checkPartialMounts(references, support, label)
  for (const { part, state } of references) {
    assert(state !== undefined && part.states[state].partial === true, 'Missing ' + label + ' state flag')
  }
}

function referenced(array, index, label) {
  assert(Array.isArray(array) && Number.isSafeInteger(index) && index >= 0 && array[index], 'Missing ' + label)
  return array[index]
}

// This custom mesh is referenced by scene extras, not by a glTF node.
// Check its actual buffers before the browser tries to draw any instances.
function checkMeshAccessor(json, bytes, index, width, vertices) {
  const accessor = referenced(json.accessors, index, 'mesh accessor')
  const view = referenced(json.bufferViews, accessor.bufferView, 'mesh buffer view')
  const { type, componentType, count, byteOffset = 0 } = accessor
  const size = width === 1 ? ({ 5123: 2, 5125: 4 })[componentType] : 4
  assert(Number.isInteger(componentType) && size && !accessor.sparse && !accessor.normalized
    && Number.isSafeInteger(count) && count > 0
    && (width === 1 ? type === 'SCALAR' && count % 3 === 0
      : type === 'VEC' + width && componentType === 5126 && (vertices === undefined || vertices === count)),
  'Invalid particle mesh accessor')
  const start = view.byteOffset ?? 0, stride = view.byteStride ?? width * size
  assert(view.buffer === 0 && [start, view.byteLength, stride, byteOffset].every(Number.isSafeInteger)
    && start >= 0 && start + view.byteLength <= bytes.byteLength && byteOffset >= 0
    && stride >= width * size && stride % size === 0 && (start + byteOffset) % size === 0
    && (width !== 1 || stride === size)
    && byteOffset + (count - 1) * stride + width * size <= view.byteLength,
  'Truncated particle mesh accessor')
  const data = new DataView(bytes.buffer, bytes.byteOffset + start, view.byteLength)
  for (let i = 0, offset = byteOffset; i < count; i++, offset += stride) {
    if (width === 1) {
      const value = size === 4 ? data.getUint32(offset, true) : data.getUint16(offset, true)
      assert(value < vertices, 'Detached mesh index out of bounds')
    } else {
      for (let k = 0; k < width; k++) assert(Number.isFinite(data.getFloat32(offset + k * 4, true)), 'Nonfinite mesh vertex')
    }
  }
  return count
}

function checkMeshResources(row, json, bytes, sparse) {
  const maps = [[row.texture, 10497], [row.mask.texture, sparse ? 33071 : 10497]]
  if (!sparse) maps.push([row.vertexAnimation.texture, 10497])
  checkAtlasResources(maps, json, bytes)
  checkTriangleMesh(row, json, bytes)
}

function checkAtlasResources(maps, json, bytes) {
  for (const [index, wrap] of maps) {
    const texture = referenced(json.textures, index, 'particle mesh texture')
    const sampler = referenced(json.samplers, texture.sampler, 'particle mesh sampler')
    assert(sampler.wrapS === wrap && sampler.wrapT === wrap && sampler.magFilter === 9729 && sampler.minFilter === 9729,
      'Invalid particle mesh sampler')
    const image = referenced(json.images, texture.source, 'particle mesh image')
    const view = referenced(json.bufferViews, image.bufferView, 'particle mesh image buffer')
    const start = view.byteOffset ?? 0
    assert(view.buffer === 0 && Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(view.byteLength)
      && view.byteLength > 0 && start + view.byteLength <= bytes.byteLength, 'Truncated particle mesh image')
  }
}

function checkTriangleMesh(row, json, bytes) {
  const { primitives } = referenced(json.meshes, row.mesh, 'particle mesh')
  assert(Array.isArray(primitives) && primitives.length === 1 && (primitives[0].mode === undefined || primitives[0].mode === 4),
    'Expected one particle triangle mesh')
  const { attributes, indices } = primitives[0]
  assert.deepEqual(Object.keys(attributes).sort(), ['NORMAL', 'POSITION', 'TEXCOORD_0'], 'Unexpected mesh channels')
  const vertices = checkMeshAccessor(json, bytes, attributes.POSITION, 3)
  checkMeshAccessor(json, bytes, attributes.NORMAL, 3, vertices)
  checkMeshAccessor(json, bytes, attributes.TEXCOORD_0, 2, vertices)
  checkMeshAccessor(json, bytes, indices, 1, vertices)
}

async function verifyJointLayers(references, extras, json, resources, sparse, joint) {
  const support = extras?.wotbPreviewSupport
  const jointCount = support?.particles?.requires_joint_burst_inputs
  if (joint.length) {
    assert(support?.partial === true && jointCount === joint.length, 'Missing joint burst evidence gap')
    checkMeshMounts(references, extras, 'joint burst')
    const { validJointBurst } = await (jointSchema ??= validator('../src/scene/playback/jointBursts.ts'))
    for (const row of joint) {
      assert(validJointBurst(row), 'Invalid joint burst')
      checkAtlasResources([[row.texture, 33071]], json, resources[GLB_BUFFER])
    }
  } else assert.equal(jointCount, undefined, 'Missing joint bursts')
  const sparseCount = support?.particles?.requires_sparse_mesh_inputs
  if (sparse.length) {
    assert(support?.partial === true && sparseCount === sparse.length, 'Missing sparse mesh evidence gap')
    checkMeshMounts(references, extras, 'sparse mesh')
    const { validSparseMesh } = await (sparseSchema ??= validator('../src/scene/tankViewer/sparseMesh.ts'))
    for (const row of sparse) {
      assert(validSparseMesh(row), 'Unsupported sparse mesh layer')
      checkMeshResources(row, json, resources[GLB_BUFFER], true)
    }
  } else assert.equal(sparseCount, undefined, 'Missing sparse mesh envelope')
}

// A deterministic preview cannot certify the original direction table,
// allocation order or moving host. Every mount must report those gaps.
export async function verifyRateRegistrations(references, extras, json, resources, { sparse = [], joint = [] } = {}) {
  verifySpeedRegistrations(references, extras, json.textures)
  const points = (extras?.ambientParticles ?? []).filter(row => row?.pointGravity !== undefined)
  const support = extras?.wotbPreviewSupport
  const declared = support?.particles?.requires_point_gravity_inputs
  if (points.length) {
    assert(support?.partial === true && points.length === declared, 'Missing point gravity evidence gap')
    checkPartialMounts(references, support, 'point gravity')
  } else assert.equal(declared, undefined, 'Missing point gravity layer')

  const bursts = detachedLayers(references, extras, extras?.wotbDetachedRates,
    'requires_detached_burst_inputs', 'detached burst')
  const meshes = detachedLayers(references, extras, extras?.wotbDetachedMeshes,
    'requires_detached_mesh_inputs', 'detached mesh')
  if (meshes.length) {
    const { validDetachedMesh } = await (meshSchema ??= validator('../src/scene/tankViewer/detachedMeshSchema.ts'))
    for (const row of meshes) {
      assert(validDetachedMesh(row), 'Unsupported detached mesh layer')
      checkMeshResources(row, json, resources[GLB_BUFFER], false)
    }
  }
  await verifyJointLayers(references, extras, json, resources, sparse, joint)
  if (!points.length && !bursts.length) return
  const { particlesEntry: valid } = await (particleSchema ??= validator('../src/scene/playback/ambientParticleSchema.ts'))
  for (const row of points) {
    assert(valid(row) && Number.isInteger(row.prewarm), 'Unsupported point gravity layer')
    checkRateGeometry(row)
    checkClampedTexture(row, json)
  }
  for (const row of bursts) {
    assert(row?.detachedBurst?.schema === 1 && row.mesh === undefined && row.mdVariant === undefined && valid(row), 'Unsupported detached burst layer')
    checkRateGeometry(row)
    const texture = checkClampedTexture(row, json)
    assert(row.frames.length === 1 && Number.isSafeInteger(texture.source) && texture.source >= 0
      && json.images?.[texture.source], 'Invalid detached burst atlas')
  }
}
