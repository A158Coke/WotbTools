import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { GLB_BUFFER } from '@gltf-transform/core'
import { attachmentPartial } from '../src/scene/tankViewer/appearance.ts'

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
let particleSchema, meshSchema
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
  assert(!extras.ambientMeshParticles?.some(row => row?.detached !== undefined),
    'Internal detached mesh binding in an ordinary layer')
  const ordinary = [extras.ambientParticles, extras.ambientMeshParticles, extras.ambientSprites,
    extras.wotbSpeedRates?.layers, extras.wotbNestedRates?.layers]
  for (const rows of ordinary) {
    assert(!rows?.some(row => row?.detachedBurst !== undefined), 'Detached burst outside its envelope')
  }
}

export function verifyRateOwners(json, attachment) {
  rejectMisplacedBursts(json.extras, false)
  for (const node of json.nodes ?? []) {
    rejectMisplacedBursts(node.extras, false)
    if (attachment) {
      assert(node.extras?.wotbSpeedRates === undefined, 'Speed layers require a scene owner')
      assert(!node.extras?.ambientParticles?.some(row => row?.pointGravity !== undefined),
        'Point gravity requires a scene owner')
    }
  }
  for (const scene of json.scenes) rejectMisplacedBursts(scene.extras, attachment)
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
  assert(extras.gunEffectEnd === undefined && extras.wotbAttachmentRelayPeriod === undefined
    && extras.wotbAttachmentParticleLoop === undefined && extras.wotbAttachmentHideAt === undefined,
  'Conflicting ' + label + ' clock')
  checkPartialMounts(references, support, label)
  for (const { part, state } of references) {
    assert(state !== undefined && part.states[state].partial === true, 'Missing ' + label + ' state flag')
  }
  return envelope.layers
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
  'Invalid detached mesh accessor')
  const start = view.byteOffset ?? 0, stride = view.byteStride ?? width * size
  assert(view.buffer === 0 && [start, view.byteLength, stride, byteOffset].every(Number.isSafeInteger)
    && start >= 0 && start + view.byteLength <= bytes.byteLength && byteOffset >= 0
    && stride >= width * size && stride % size === 0 && (start + byteOffset) % size === 0
    && (width !== 1 || stride === size)
    && byteOffset + (count - 1) * stride + width * size <= view.byteLength,
  'Truncated detached mesh accessor')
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

function checkDetachedResources(row, json, bytes) {
  const maps = [row.texture, row.mask.texture, row.vertexAnimation.texture]
  for (const index of maps) {
    const texture = referenced(json.textures, index, 'detached mesh texture')
    const sampler = referenced(json.samplers, texture.sampler, 'detached mesh sampler')
    assert(sampler.wrapS === 10497 && sampler.wrapT === 10497 && sampler.magFilter === 9729 && sampler.minFilter === 9729,
      'Invalid detached mesh sampler')
    const image = referenced(json.images, texture.source, 'detached mesh image')
    const view = referenced(json.bufferViews, image.bufferView, 'detached mesh image buffer')
    const start = view.byteOffset ?? 0
    assert(view.buffer === 0 && Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(view.byteLength)
      && view.byteLength > 0 && start + view.byteLength <= bytes.byteLength, 'Truncated detached mesh image')
  }
  const { primitives } = referenced(json.meshes, row.mesh, 'detached mesh')
  assert(Array.isArray(primitives) && primitives.length === 1 && (primitives[0].mode === undefined || primitives[0].mode === 4),
    'Expected one detached triangle mesh')
  const { attributes, indices } = primitives[0]
  assert.deepEqual(Object.keys(attributes).sort(), ['NORMAL', 'POSITION', 'TEXCOORD_0'], 'Unexpected mesh channels')
  const vertices = checkMeshAccessor(json, bytes, attributes.POSITION, 3)
  checkMeshAccessor(json, bytes, attributes.NORMAL, 3, vertices)
  checkMeshAccessor(json, bytes, attributes.TEXCOORD_0, 2, vertices)
  checkMeshAccessor(json, bytes, indices, 1, vertices)
}

// A deterministic preview cannot certify the original direction table,
// allocation order or moving host. Every mount must report those gaps.
export async function verifyRateRegistrations(references, extras, json, resources) {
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
      checkDetachedResources(row, json, resources[GLB_BUFFER])
    }
  }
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
