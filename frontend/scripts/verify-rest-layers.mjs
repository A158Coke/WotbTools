import assert from 'node:assert/strict'
import { component, one } from './verify-idle-choice.mjs'
import { emitterRefs } from './verify-ignored-actions.mjs'
import { sceneNodes } from './verify-scene-assets.mjs'

const counts = {
  ambientParticles: 'rendered', ambientSprites: 'rendered_sprite', wotbPathStripes: 'rendered_socket_stripe',
}
const otherLayers = ['wotbJointBursts', 'wotbSparseMeshes', 'wotbDetachedMeshes', 'wotbDetachedRates',
  'wotbSpeedRates', 'wotbNestedRates', 'ambientMeshParticles', 'attachmentStripes', 'wotbGradientSprites']

function resolveEmitters(source) {
  const resolve = emitterRefs(source)
  const data = new Map(source['#dataNodes'].map(node => {
    const raw = node['#id']
    const id = typeof raw === 'number' ? raw : Number(Buffer.from(raw.$bytes, 'hex').readBigUInt64LE())
    return [id, node]
  }))
  return instance => {
    for (const quality of ['Quality: [HIGH,HIGHEST]', 'Default']) {
      const rows = instance['emitter.data'].filter(r => r['emitter.quality'] === quality)
      if (!rows.length) continue
      const id = resolve(one(rows, 'emitter quality')['emitter.id'])
      return { quality, layers: data.get(id).layers }
    }
    assert.fail('Missing rest emitter quality')
  }
}

function boundJoint(actor, socket, skin) {
  const bindings = component(actor, 'SkeletonJointBindingComponent').map
  const { jointUid } = one(Object.values(bindings).filter(b => b.entityUid === socket.name), 'socket binding')
  const uids = skin.extras.wotbJointUids
  const index = uids.indexOf(jointUid)
  assert(typeof jointUid === 'string' && jointUid && index >= 0 && index === uids.lastIndexOf(jointUid))
  return skin.joints[index]
}

function checkLayerClock(row, source, timing) {
  assert.deepEqual(row.restSource, source, 'Wrong rest layer source or order')
  for (const [key, value] of Object.entries(timing)) {
    assert.deepEqual(row[key], value, 'Wrong rest particle ' + key)
  }
  for (const key of ['effectCues', 'layerLoop', 'birthWindow', 'mapSingleCycle', 'spawnWindow', 'playOnce',
    'start', 'end', 'socketHead', 'repeatCount', 'prewarm']) {
    if (!(key in timing)) assert.equal(row[key], undefined, 'Unexpected rest particle clock ' + key)
  }
}

function mask(layer) {
  const active = layer.activeLODS
  assert(Array.isArray(active) && active.length === 4 && active.every(v => typeof v === 'boolean') && active.some(Boolean))
  return active
}

function basicTiming(layer, effect, cue, distances) {
  const duration = effect['pe.effectDuration'], prewarm = effect['pe.startFromTime']
  assert(Number.isSafeInteger(effect['pe.repeatsCount']) && effect['pe.repeatsCount'] >= cue.repeats
    && effect['pe.stopWhenEmpty'] === false, 'Unsupported rest effect clock')
  assert(Number.isFinite(duration) && duration > 0 && Number.isFinite(prewarm) && prewarm >= 0 && prewarm < duration)
  assert(Number.isFinite(layer.life) && layer.life > 0 && Number.isFinite(layer.startTime)
    && layer.startTime >= 0 && Number.isFinite(layer.endTime) && layer.endTime > layer.startTime)
  assert([1, 3].includes(layer.blending))
  return { offset: cue.at, repeatCount: cue.repeats, duration, ...(prewarm ? { prewarm } : {}),
    lod: { distances, active: mask(layer) }, blend: layer.blending === 1 ? 'alpha' : 'additive' }
}

function spriteClock(layer, timing) {
  assert(layer.isSingle === true && typeof layer.isLooped === 'boolean')
  if (layer.isLooped) assert(Number.isFinite(layer.loopEndTime) && layer.loopEndTime >= layer.endTime)
  assert(['lifeVariation', 'deltaTime', 'deltaVariation', 'loopVariation'].every(k => (layer[k] ?? 0) === 0))
  return { ...timing, playOnce: true, nativeLife: true, life: layer.life, start: layer.startTime,
    end: layer.isLooped ? layer.loopEndTime : layer.endTime, fps: layer.frameOverLifeEnabled ? layer.frameOverLifeFPS : 0,
    loopFrames: layer.loopSpriteAnimation, blendFrames: layer.enableFrameBlend }
}

function rateClock(layer, timing) {
  assert(layer.isSingle === false && layer.isLooped === false && Number.isFinite(layer.number) && layer.number > 0)
  return { ...timing, particles: true, count: layer.number, countVariation: layer.numberVariation ?? 0,
    life: layer.life, lifeVariation: layer.lifeVariation ?? 0, spawnWindow: [layer.startTime, layer.endTime],
    frameFPS: layer.frameOverLifeEnabled ? layer.frameOverLifeFPS : 0,
    loopFrames: layer.loopSpriteAnimation, blendFrames: layer.enableFrameBlend }
}

function stripeClock(layer, child, timing) {
  assert(child.layerType === 'particlesStripe' && child.startTime === 0 && !child.isLooped && !layer.isLooped)
  assert(layer.startTime === 0 && layer.endTime > layer.startTime && layer.life > 0)
  const active = mask(layer).map((v, i) => v && child.activeLODS[i])
  assert(active.some(Boolean))
  assert(typeof layer.isSingle === 'boolean')
  const head = layer.isSingle
  return { ...timing, prewarm: timing.prewarm ?? 0, name: child.name, lod: { ...timing.lod, active },
    life: child.stripeLifetime ?? 1, opacityDuration: child.life, start: child.startTime,
    end: head ? Math.min(layer.life, child.life) : timing.duration, ...(head ? { socketHead: true, parent: null } : {}) }
}

function checkStripeParent(row, layer) {
  if (layer.isSingle) return
  const p = row.parent
  assert(p && p.rate === layer.number && p.rateVariation === (layer.numberVariation ?? 0)
    && p.start === layer.startTime && p.end === layer.endTime && p.life === layer.life
    && p.lifeVariation === (layer.lifeVariation ?? 0), 'Wrong stripe parent clock')
  const forces = (layer.forces ?? []).filter(f => f.forceIsActive)
  assert.equal(p.forces.length, forces.length)
  for (const [i, force] of forces.entries()) {
    const f = p.forces[i]
    assert(f.kind === force.forceType && f.world === force.worldAlign && f.timing === force.dragForceTimingType)
    assert.deepEqual(f.window, [force.startTime, force.endTime])
  }
}

function layerInventory(json, scene) {
  const inventory = new Map()
  const diagnostics = {}
  const count = key => { diagnostics[key] = (diagnostics[key] ?? 0) + 1 }
  for (const index of [null, ...sceneNodes(json, scene)]) {
    const extras = (index === null ? scene : json.nodes[index]).extras ?? {}
    assert(otherLayers.every(k => extras[k] === undefined), 'Unexpected rest particle type')
    for (const kind of Object.keys(counts)) {
      const group = extras[kind]
      if (group === undefined) continue
      const stripes = kind === 'wotbPathStripes'
      if (stripes) assert.equal(group.schema, 1)
      const layers = stripes ? group.layers : group
      assert(Array.isArray(layers) && layers.length)
      inventory.set(index + '/' + kind, { layers, cursor: 0 })
    }
  }
  function take(index, kind, tag, timing) {
    const list = inventory.get(index + '/' + kind)
    assert(list && list.cursor < list.layers.length, 'Missing or misplaced rest layer ' + kind)
    const row = list.layers[list.cursor++]
    checkLayerClock(row, tag, timing)
    count(counts[kind])
    return row
  }
  function finish() {
    for (const { layers, cursor } of inventory.values()) assert.equal(cursor, layers.length, 'Extra rest particle layer')
    assert.deepEqual(scene.extras.wotbPreviewSupport.particles, diagnostics, 'Wrong rest particle diagnostics')
  }
  return { take, count, finish }
}

// Match the SC2 hierarchy in declaration order. The per-node lists are ordered,
// so swapping two otherwise identical left/right emitter tags also fails.
function* effectNodes(actor, socket) {
  if (Object.values(actor.components).some(c => c?.['comp.typename'] === 'ParticleEffectComponent')) {
    yield { actor, socket }
  }
  for (const child of actor['#hierarchy'] ?? []) yield* effectNodes(child, socket ?? child)
}

function* sourceLayers(emit, effect, entity) {
  for (const [emitter, instance] of effect['pe.emitters'].entries()) {
    const { quality, layers } = emit(instance)
    for (const [layer, outer] of layers.entries()) {
      if (outer.isDisabled !== true) yield { outer, tag: { entity, emitter, quality, layer } }
    }
  }
}

function verifyStripes(outer, tag, joint, effect, cue, distances, inventory) {
  let emitted = 0
  for (const [inner, child] of outer.innerEmitter.layers.entries()) {
    if (child.isDisabled === true) continue
    const timing = stripeClock(outer, child, basicTiming(child, effect, cue, distances))
    const row = inventory.take(joint, 'wotbPathStripes', { ...tag, inner }, timing)
    checkStripeParent(row, outer)
    emitted++
  }
  assert(emitted, 'Empty rest stripe group')
  // One limitation per parent even when several stripes share this clock.
  if (!outer.isSingle && outer.forces?.some(f => f.forceIsActive && f.worldAlign)) {
    inventory.count('approximate_socket_wind')
  }
}

export function verifyRestLayers(json, scene, source, cues, roles) {
  const emit = resolveEmitters(source)
  const inventory = layerInventory(json, scene)
  const covered = new Set()
  for (const { actor, clip } of roles) {
    for (const { actor: node, socket } of effectNodes(actor)) {
      const cue = one(cues.filter(c => c.entity === node.id), 'rest action')
      const effect = component(node, 'ParticleEffectComponent')
      const lod = component(node, 'LodComponent')['lc.loddist']
      const distances = [0, 1, 2, 3].map(i => lod['distance' + i])
      assert(distances.every((x, i) => Number.isFinite(x) && x >= (i ? distances[i - 1] : 0)))
      for (const { outer, tag } of sourceLayers(emit, effect, node.id)) {
        if (outer.layerType === 'particles') {
          const timing = basicTiming(outer, effect, cue, distances)
          if (outer.isSingle) inventory.take(clip.id, 'ambientSprites', tag, spriteClock(outer, timing))
          else inventory.take(clip.id, 'ambientParticles', tag, rateClock(outer, timing))
        } else {
          assert.equal(outer.layerType, 'superEmitter')
          const joint = boundJoint(actor, socket, json.skins[clip.skinId])
          verifyStripes(outer, tag, joint, effect, cue, distances, inventory)
        }
        covered.add(node.id)
      }
    }
  }
  assert.deepEqual(covered, new Set(cues.map(c => c.entity)), 'Unrendered rest particle action')
  inventory.finish()
}
