import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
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
let particleSchema
async function particleValidator() {
  const { runnerImport } = await import('vite')
  const root = fileURLToPath(new URL('../', import.meta.url))
  const path = fileURLToPath(new URL('../src/scene/playback/ambientParticleSchema.ts', import.meta.url))
  const { module } = await runnerImport(path, { root })
  return module.particlesEntry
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
    assert(extras.wotbDetachedRates === undefined
      && extras.wotbPreviewSupport?.particles?.requires_detached_burst_inputs === undefined,
    'Detached rates require an attachment scene')
  }
  const ordinary = [extras.ambientParticles, extras.wotbSpeedRates?.layers, extras.wotbNestedRates?.layers]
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

// A deterministic preview cannot certify the original direction table,
// allocation order or moving host. Every mount must report those gaps.
export async function verifyRateRegistrations(references, extras, json) {
  verifySpeedRegistrations(references, extras, json.textures)
  const points = (extras?.ambientParticles ?? []).filter(row => row?.pointGravity !== undefined)
  const support = extras?.wotbPreviewSupport
  const declared = support?.particles?.requires_point_gravity_inputs
  if (points.length) {
    assert(support?.partial === true && points.length === declared, 'Missing point gravity evidence gap')
    checkPartialMounts(references, support, 'point gravity')
  } else assert.equal(declared, undefined, 'Missing point gravity layer')

  const envelope = extras?.wotbDetachedRates
  const required = support?.particles?.requires_detached_burst_inputs
  if (envelope !== undefined) {
    assert(envelope?.schema === 1 && Array.isArray(envelope.layers) && envelope.layers.length > 0
      && envelope.layers.length <= 16 && envelope.layers.length === required && support.partial === true,
    'Invalid detached burst count or diagnostics')
    assert(extras.gunEffectEnd === undefined && extras.wotbAttachmentRelayPeriod === undefined
      && extras.wotbAttachmentParticleLoop === undefined && extras.wotbAttachmentHideAt === undefined,
    'Conflicting detached burst clock')
    checkPartialMounts(references, support, 'detached burst')
    for (const { part, state } of references) {
      assert(state !== undefined && part.states[state].partial === true, 'Missing detached burst state flag')
    }
  } else assert.equal(required, undefined, 'Missing detached burst envelope')

  if (!points.length && !envelope) return
  const valid = await (particleSchema ??= particleValidator())
  for (const row of points) {
    assert(valid(row) && Number.isInteger(row.prewarm), 'Unsupported point gravity layer')
    checkRateGeometry(row)
    checkClampedTexture(row, json)
  }
  for (const row of envelope?.layers ?? []) {
    assert(row?.detachedBurst?.schema === 1 && row.mdVariant === undefined && valid(row), 'Unsupported detached burst layer')
    checkRateGeometry(row)
    const texture = checkClampedTexture(row, json)
    assert(row.frames.length === 1 && Number.isSafeInteger(texture.source) && texture.source >= 0
      && json.images?.[texture.source], 'Invalid detached burst atlas')
  }
}
