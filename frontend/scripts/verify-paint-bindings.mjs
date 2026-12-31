import assert from 'node:assert/strict'
import { GLB_BUFFER } from '@gltf-transform/core'
import { sceneNodes } from './verify-scene-assets.mjs'
import { channelAt } from './verify-motion-cues.mjs'

const index = n => Number.isSafeInteger(n) && n >= 0
const vector = (a, n) => Array.isArray(a) && a.length === n && [...a].every(Number.isFinite)

function gradientTexture({ json, resources }, id) {
  const texture = json.textures?.[id]
  assert(index(id) && index(texture?.sampler) && index(texture.source), 'Missing gradient texture')
  const sampler = json.samplers?.[texture.sampler]
  assert(sampler?.wrapS === 33071 && sampler.wrapT === 33071 && sampler.magFilter === 9729 && sampler.minFilter === 9729,
    'Expected clamped linear gradient sampler')
  const image = json.images?.[texture.source]
  assert(index(image?.bufferView) && image.mimeType === 'image/png' && image.uri === undefined,
    'Missing embedded gradient image')
  const view = json.bufferViews?.[image.bufferView]
  const bytes = resources?.[GLB_BUFFER], start = view?.byteOffset ?? 0
  assert(view?.buffer === 0 && index(start) && index(view.byteLength) && view.byteLength > 0
    && start + view.byteLength <= bytes?.byteLength, 'Truncated gradient image')
}

function gradientRows(doc, extras) {
  assert(!extras.ambientSprites?.some(row => row?.gradient !== undefined), 'Gradient outside its envelope')
  const envelope = extras.wotbGradientSprites
  if (envelope === undefined) return 0
  const rows = envelope?.layers
  assert(envelope?.schema === 1 && Array.isArray(rows) && rows.length && rows.length <= 64 && !(rows.length % 2),
    'Expected paired gradient planes')
  for (let i = 0; i < rows.length; i += 2) {
    const row = rows[i]
    assert(row?.axes === 'x', 'Expected X gradient plane first')
    assert.deepEqual(rows[i + 1], { ...row, axes: 'z' }, 'Mismatched gradient pair')
    gradientTexture(doc, row.texture)
    assert(row.blend === 'additive' && row.nativeLife === true && row.ignoreWorldScale === true
      && vector(row.fresnel, 2) && row.fresnel[0] >= 0 && row.fresnel[0] <= 1 && row.fresnel[1] > 0
      && Number.isFinite(row.softDepthSlope) && row.softDepthSlope > 0 && row.fps === 0
      && row.loopFrames === false && row.blendFrames === false
      && ['flow', 'mask', 'noise', 'singleLoop', 'follow', 'stretchSpeed', 'startEvent', 'effectCues']
        .every(key => row[key] === undefined), 'Unverified gradient variant')
    assert([row.position, row.emitterOffset, row.sortOrigin, row.nativeRotation, row.color].every(v => vector(v, 3))
      && vector(row.size, 2) && row.size.every(n => n > 0) && vector(row.basis, 4)
      && vector(row.lod?.distances, 4) && Array.isArray(row.lod.active) && row.lod.active.length === 4
      && [...row.lod.active].every(v => typeof v === 'boolean'), 'Invalid gradient placement')
    assert(row.start === 0 && [row.life, row.prewarm, row.duration, row.end].every(Number.isFinite)
      && 0 < row.life && row.life <= row.prewarm && row.prewarm < row.duration && row.duration <= row.end
      && Array.isArray(row.alpha) && row.alpha.length === 1 && vector(row.alpha[0], 2)
      && row.alpha[0][0] === 0 && row.alpha[0][1] >= 0 && row.alpha[0][1] <= 1, 'Invalid gradient clock or alpha')
    assert(Array.isArray(row.frames) && row.frames.length === 1 && vector(row.frames[0], 8), 'Invalid gradient frame')
    const [u, v, w, h, ...trim] = row.frames[0]
    assert(0 <= u && u < u + w && u + w <= 1 && 0 <= v && v < v + h && v + h <= 1, 'Invalid gradient atlas rectangle')
    assert.deepEqual(trim, [0, 0, 1, 1], 'Cropped gradient plane')
    const ramp = row.gradient
    assert(Number.isFinite(ramp?.midpoint) && ramp.midpoint >= .001 && ramp.midpoint <= .999)
    for (const color of [ramp.black, ramp.middle, ramp.white]) {
      assert(vector(color, 4) && color.every(v => v >= 0 && v <= 1 && Number.isInteger(v * 255)), 'Invalid gradient stop')
    }
  }
  return rows.length
}

const particleKeys = ['ambientParticles', 'ambientSprites', 'ambientMeshParticles', 'wotbGradientSprites',
  'attachmentStripes', 'wotbPathStripes', 'wotbSparseMeshes', 'wotbSpeedRates', 'wotbNestedRates',
  'wotbJointBursts', 'wotbDetachedRates', 'wotbDetachedMeshes']

const deathSignals = ['TankDeadInBattle', 'TankDeadInHangar']
const byId = (a, b) => a - b

function actionTarget(owner, action) {
  const path = action['act.entityName']
  assert(typeof path === 'string' && path, 'Missing mounted particle path')
  const steps = path.split('->')
  assert(steps.length <= 2, 'Unproved mounted path depth')
  let node = owner
  for (const step of steps) {
    const matches = node.children.filter(c => c.name === step)
    assert(step && matches.length === 1, 'Missing or ambiguous mounted child')
    node = matches[0]
  }
  assert(node.particle, 'Mounted action does not address a particle')
  return node.id
}

// Derive each signal's targets separately. Even a matching pair of death
// tables must cover every source emitter that starts on Added exactly once.
function mountedTargets(owner, shot) {
  const children = [...owner.children], particles = []
  for (const child of children) {
    assert(child.actions === undefined, 'Unexpected nested mounted actions')
    if (child.particle) {
      assert(!child.children.length, 'Expected a mounted particle leaf')
      particles.push(child.id)
    }
    children.push(...child.children)
  }
  assert(!owner.particle && particles.length && Array.isArray(owner.actions), 'Invalid mounted action owner')
  particles.sort(byId)
  const signals = new Map((shot ? ['OnShoot'] : ['', ...deathSignals]).map(name => [name, []]))
  for (const row of owner.actions) {
    const name = row?.['act.userEventId']
    const targets = signals.get(name)
    assert(targets && Object.keys(row).every(key => key.startsWith('act.'))
      && row['act.event'] === (name ? 2 : 1) && row['act.type'] === (deathSignals.includes(name) ? 4 : 1)
      && row['act.stopAfterNRepeats'] === (name ? 1 : -1) && row['act.stateActivated'] === -1
      && row['act.stopWhenEmpty'] === false && row['act.delay'] === 0 && row['act.delayVariation'] === 0
      && row['act.eventToTrigger'] === '', 'Invalid mounted particle action')
    targets.push(actionTarget(owner, row))
  }
  for (const [signal, ids] of signals) {
    assert.deepEqual(ids.sort(byId), particles, 'Mounted particle targets differ for ' + (signal || 'Added'))
  }
  return { owner: owner.id, targets: particles }
}

function verifyStops(proof, archive, nodes) {
  assert(archive?.schema === 1 && Array.isArray(archive.roots) && archive.roots.length === 2,
    'Missing mounted action evidence')
  for (const key of ['source', 'item', 'slot']) {
    assert(typeof archive[key] === 'string' && archive[key] && archive[key] === proof[key], 'Wrong mounted ' + key)
  }
  const entities = new Map()
  const pending = [...archive.roots]
  for (const node of pending) {
    assert(index(node?.id) && node.id > 0 && !entities.has(node.id)
      && typeof node.name === 'string' && node.name && typeof node.particle === 'boolean'
      && Array.isArray(node.children), 'Invalid or duplicate mounted entity')
    entities.set(node.id, node)
    pending.push(...node.children)
  }
  const control = entities.get(proof.draw.owner)
  assert(control && archive.roots.includes(control) && !control.particle && control.actions === undefined
    && control.children.length === 3, 'Missing mounted state selector')
  const siblings = control.children
  assert.equal(new Set(siblings.map(n => n.name)).size, 3, 'Ambiguous mounted state')
  const active = [proof.branch, proof.idle].map(role => {
    const actor = entities.get(role.entity)
    assert(siblings.includes(actor) && actor.name === nodes[role.node].name, 'Wrong mounted actor')
    return actor
  })
  // Only the remaining sibling has OnShoot starts. It is dormant here,
  // and cannot supply any of the three independently stopped groups.
  const shot = siblings.find(node => !active.includes(node))
  mountedTargets(shot, true)
  const other = archive.roots.find(node => node !== control)
  const expected = [...active, other].map(node => mountedTargets(node, false)).sort((a, b) => byId(a.owner, b.owner))
  assert.deepEqual(proof.stops, expected, 'Particle stops disagree with mounted actions')
}

// A descendant of the active branch may just be another prop. Only joints
// belonging to a mesh drawn by this branch can receive its motion channels.
function branchJoints(json, node) {
  const children = sceneNodes(json, { nodes: [node] })
  const joints = new Set()
  for (const id of children) {
    const { mesh, skin } = json.nodes[id]
    if (skin === undefined) continue
    const bones = json.skins?.[skin]?.joints
    assert(index(mesh) && json.meshes?.[mesh] && index(skin) && Array.isArray(bones) && bones.length,
      'Missing branch mesh or skeleton')
    for (const bone of bones) {
      assert(children.has(bone), 'Joint outside the active branch')
      joints.add(bone)
    }
  }
  return joints
}

export function verifyPaintBindings(doc, scene, state, states) {
  const { json } = doc
  const { extras = {} } = scene
  const support = extras.wotbPreviewSupport
  const ids = sceneNodes(json, scene)
  const nodes = Array.from(ids, id => json.nodes[id])
  const scopes = [extras, ...nodes.map(node => node.extras ?? {})]
  const planes = scopes.reduce((sum, data) => sum + gradientRows(doc, data), 0)
  const recorded = support?.particles?.rendered_gradient_sprite
  assert(planes ? support?.schema === 1 && planes === recorded : recorded === undefined, 'Gradient inventory mismatch')
  const markers = scopes.filter(x => x.wotbDestroyedRole !== undefined)
  const proof = extras.wotbDestroyedIdle
  assert(nodes.every(node => node.extras?.wotbDestroyedIdle === undefined
    && node.extras?.wotbMountedActions === undefined), 'Unexpected nested idle proof')
  if (state !== 'destroyed-idle') {
    assert(proof === undefined && extras.wotbMountedActions === undefined && !markers.length,
      'Idle example outside its state')
    return
  }
  const normal = states.find(([s]) => s === 'destroyed')?.[1]
  const preview = states.find(([s]) => s === state)?.[1]
  const base = json.scenes[normal?.scene]
  assert(index(normal?.scene) && base && base !== scene && base.extras?.wotbDestroyedIdle === undefined
    && base.extras?.wotbMountedActions === undefined,
    'Missing independent original wreck')
  assert(index(preview?.scene) && json.scenes[preview.scene] === scene && preview.partial === true
    && proof?.schema === 1 && markers.length === 2 && support?.schema === 1 && support.actionPartial === true
    && support.partial === true && support.unboundChannels === 0 && extras.wotbCosmeticsPartial === true,
  'Invalid destroyed example registration')
  assert.deepEqual(support.particles, {}, 'Destroyed example declares particle activity')
  assert(scopes.every(o => particleKeys.every(k => o[k] === undefined)), 'Destroyed example still contains emitters')
  const { branch, idle, draw, nextDraw } = proof
  assert([branch?.entity, idle?.entity, draw?.owner].every(Number.isSafeInteger)
    && branch.entity !== idle.entity && index(branch.state) && index(idle.state) && branch.state !== idle.state
    && ids.has(branch.node) && ids.has(idle.node), 'Invalid destroyed actors')
  assert([draw.node, draw.entry, nextDraw?.entry].every(v => typeof v === 'string' && v)
    && draw.ordinal === 0 && draw.value === draw.n && Number.isSafeInteger(draw.n) && draw.n > 0
    && nextDraw.owner === draw.owner && nextDraw.node === draw.node && nextDraw.entry !== draw.entry
    && nextDraw.ordinal === 0 && nextDraw.n === draw.n && nextDraw.value === undefined
    && Number.isFinite(nextDraw.at) && nextDraw.at > 0 && nextDraw.at < branch.duration, 'Invalid destroyed draw')
  assert.deepEqual(proof.signals, deathSignals)
  verifyStops(proof, extras.wotbMountedActions, json.nodes)
  const animations = extras.wotbPreviewAnimations
  assert(Array.isArray(animations) && animations.length === 1 && index(animations[0]), 'Expected one branch animation')
  const clip = json.animations?.[animations[0]]
  const duration = branch.duration
  assert(typeof clip?.name === 'string' && clip.name && clip.name === branch.clip
    && Number.isFinite(duration) && duration > 0 && duration === proof.equivalentUntil, 'Invalid branch clock')
  assert.deepEqual(clip.extras.wotbMotionClock, { duration, playbackRate: 1, rewindOnFinish: false })
  assert.deepEqual(extras.wotbAttachmentMotion, { [clip.name]: [{ at: 0, repeats: 1 }] })
  assert([scene.nodes, ...nodes.map(node => node.children)].some(group =>
    group?.includes(branch.node) && group.includes(idle.node)), 'Destroyed actors must share a parent')
  for (const [role, actor] of [['branch', branch], ['idle', idle]]) {
    const data = json.nodes[actor.node].extras
    assert.equal(data?.wotbDestroyedRole, role)
    assert.deepEqual(data.wotbAttachmentVisibility, [[0, role === 'branch'], [duration, role === 'idle']])
  }
  const joints = branchJoints(json, branch.node)
  const channels = clip.channels.map(channel => {
    assert(joints.has(channel.target.node), 'Destroyed motion outside the branch skeleton')
    return channelAt(doc, clip, channel)
  })
  assert(channels.length)
  const times = [0, duration / 4, nextDraw.at, duration * .75, duration - 1e-6, duration, duration + 1e-6]
  return times.sort((a, b) => a - b).map(at => ({
    at, role: at < duration ? 'branch' : 'idle',
    expected: at < duration ? channels.map(sample => sample(at)) : [],
  }))
}
