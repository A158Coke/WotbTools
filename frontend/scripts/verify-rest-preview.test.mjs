import { GLB_BUFFER } from '@gltf-transform/core'
import { crc32 } from 'node:zlib'
import { expect, it } from 'vitest'
import { verifyRestPreview } from './verify-rest-preview.mjs'

const signal = 'TankAliveInBattle'
const literal = (value, type = 'int64') => ({ 'any.type': type, 'any.value': value })
const part = (kind, data = {}) => ({ 'comp.typename': kind + 'Component', ...data })
const scenario = key => part('Scenario', { 'scenario.scriptId': key })
const entity = (id, name, components, children = []) => ({
  id, name, components: { count: components.length, ...components }, '#hierarchy': children,
})

function programs() {
  function build(define) {
    const nodes = {}
    function add(key, type, data = {}) {
      nodes[key] = { type: 'Scenario' + type + 'Node', node: data, connections: {} }
    }
    function wire(a, b, pinIn = 'exit', pinOut = 'exec') {
      for (const [name, target, from, to] of [[a, b, pinIn, pinOut], [b, a, pinOut, pinIn]]) {
        const { connections } = nodes[name]
        connections[Object.keys(connections).length] = { target, pinIn: from, pinOut: to }
      }
    }
    const fn = (key, name, defaults = {}, owner = 'Entity') => add(key, 'Function', {
      'scenarioFunctionNode.className': owner, 'scenarioFunctionNode.functionName': name, defaults,
    })
    const event = (key, name, defaults = {}) => add(key, 'Event', { 'ScenarioEventNode.eventName': name, defaults })
    add('self', 'SceneInfo', { 'scenarioSceneInfoNode.infoKind': 'GetCurrentEntity' })
    define({ add, fn, wire, event })
    return { nodes, variables: { ready: literal(false, 'bool') }, version: 0 }
  }
  const custom = { 'Event Name': literal(signal, 'String') }
  const outer = build(({ event, fn, wire }) => {
    event('select', 'Custom', custom)
    fn('point', 'ActivateState', { state: literal(0) })
    wire('select', 'point', 'event')
    wire('point', 'self', 'entity', 'entity')
  })
  const intro = build(({ event, add, fn, wire }) => {
    event('finished', 'Motion Fragment Stop')
    fn('back', 'ActivateState', { state: literal(1) })
    add('parent', 'GetMember', { 'scenarioGetMemberNode.className': 'Entity', 'scenarioGetMemberNode.fieldName': 'parent' })
    wire('finished', 'back', 'event')
    wire('back', 'parent', 'entity', 'parent')
    wire('parent', 'self', 'object', 'entity')
  })
  const host = build(({ event, add, fn, wire }) => {
    event('begin', 'Custom', custom)
    add('set', 'SetVar', { 'scenarioSetVarNode.varPath': 'ready', defaults: { set: literal(true, 'bool') } })
    add('read', 'GetVar', { 'scenarioGetVarNode.varPath': 'ready' })
    add('gate', 'Branch')
    wire('begin', 'set', 'event')
    wire('set', 'gate')
    wire('gate', 'read', 'condition', 'value')
    add('scene', 'SceneInfo', { 'scenarioSceneInfoNode.infoKind': 'GetCurrentScene' })
    fn('player', 'GetPlayerTankComponent', {}, 'Scene')
    wire('player', 'scene', 'scene', 'scene')
    let previous = 'gate'
    for (const key of ['Speed', 'GunAngle', 'TurretAngle']) {
      add('check' + key, 'Branch')
      fn('test' + key, '==', { b: literal(0, 'float32') }, 'float32')
      fn(key, 'Get' + key, {}, 'TankComponent')
      wire(previous, 'check' + key, 'true')
      wire('check' + key, 'test' + key, 'condition', 'result')
      wire('test' + key, key, 'a', 'result')
      wire(key, 'player', 'tank', 'result')
      previous = 'check' + key
    }
    fn('go', 'ActivateState', { state: literal(0) })
    wire(previous, 'go', 'true')
    wire('go', 'self', 'entity', 'entity')
    event('return', 'State Activated', { State: literal(1) })
    for (const [name, repeats] of [['enter', 1], ['loop', -1]]) {
      fn('play' + name, 'StartAnimation', { repeats: literal(repeats) })
      fn(name, 'FindChildByName', { name: literal(name, 'String') })
      wire(name, 'self', 'entity', 'entity')
      wire('play' + name, name, 'entity', 'result')
    }
    wire('go', 'playenter')
    wire('return', 'playloop', 'event')
    add('timer', 'SetAlarmClock', { defaults: { delay: literal(1.75, 'float32') } })
    wire('playloop', 'timer')
    wire('timer', 'self', 'entity', 'entity')
    event('wait', 'Alarm Clock')
    add('random', 'Branch')
    fn('equals', '==', { b: literal(4) }, 'int64')
    fn('roll', 'Random', { n: literal(4) }, 'Random')
    wire('wait', 'random', 'event')
    wire('random', 'equals', 'condition', 'result')
    wire('equals', 'roll', 'a', 'result')
  })
  return { outer, host, intro }
}

function restLayers(source, json, support, host) {
  const high = 'Quality: [HIGH,HIGHEST]'
  const active = [false, true, true, false], distances = [2, 25, 60, 100]
  const timing = { duration: 10, lod: { active, distances }, repeatCount: 1, blend: 'alpha' }
  const basic = { activeLODS: active, blending: 1, life: 2, startTime: 0, endTime: .5,
    isLooped: false, layerType: 'particles', particleOrientation: 1, loopSpriteAnimation: true, enableFrameBlend: false }
  const instance = id => ({ 'emitter.id': id, 'emitter.quality': 'Default' })
  const inputs = [
    [instance(10), { 'emitter.id': 11, 'emitter.quality': high }],
    [instance(12)],
  ]
  for (const [i, actor] of host['#hierarchy'].entries()) {
    const fx = actor['#hierarchy'][0].components
    fx[0]['pe.emitters'] = [{ 'emitter.data': inputs[i] }]
    fx[0]['pe.effectDuration'] = 10
    fx[0]['pe.repeatsCount'] = 0xffffffff
    fx[0]['pe.stopWhenEmpty'] = false
    fx[0]['pe.startFromTime'] = i
    fx[fx.count++] = part('Lod', { 'lc.loddist': { distance0: 2, distance1: 25, distance2: 60, distance3: 100 } })
  }
  const idle = host['#hierarchy'][1].components
  idle[idle.count++] = part('SkeletonJointBinding', { map: { 0: { entityUid: 'fx', jointUid: 'root' } } })
  const outer = { ...basic, layerType: 'superEmitter', isSingle: false, number: 3,
    innerEmitter: { layers: [{ isDisabled: true },
      { ...basic, layerType: 'particlesStripe', stripeLifetime: .75, name: 'trail' }] },
    forces: [{ forceIsActive: true, forceType: 'wind', worldAlign: true, startTime: 0, endTime: 5,
      dragForceTimingType: 'ovr_layer' }] }
  const emit = (id, info) => ({ '##name': 'ParticleEmitterNode', '#id': id, ...info })
  source['#dataNodes'] = [
    emit(10, { layers: [{ ...basic, isSingle: false, number: 2 }] }),
    emit(11, { clone: true, 'reference.id': 10 }),
    emit(12, { layers: [{ ...basic, isSingle: true, isLooped: true, loopEndTime: 10 }, outer] }),
  ]
  const rate = { ...timing, offset: .5, life: 2, lifeVariation: 0, particles: true,
    restSource: { entity: 17, quality: high, emitter: 0, layer: 0 }, count: 2, countVariation: 0,
    spawnWindow: [0, .5], frameFPS: 0, loopFrames: true, blendFrames: false }
  const sprite = { ...timing, offset: 4, prewarm: 1, life: 2, nativeLife: true, playOnce: true,
    restSource: { entity: 19, quality: 'Default', emitter: 0, layer: 0 },
    start: 0, end: 10, fps: 0, loopFrames: true, blendFrames: false }
  const stripe = { ...timing, offset: 4, prewarm: 1, name: 'trail', life: .75, opacityDuration: 2,
    restSource: { entity: 19, quality: 'Default', emitter: 0, layer: 1, inner: 1 }, start: 0, end: 10,
    parent: { rate: 3, rateVariation: 0, life: 2, lifeVariation: 0, start: 0, end: .5,
      forces: [{ kind: 'wind', world: true, timing: 'ovr_layer', window: [0, 5] }] } }
  json.nodes[1].extras.ambientParticles = [rate]
  json.nodes[4].extras.ambientSprites = [sprite]
  json.nodes[5].extras = { wotbPathStripes: { schema: 1, layers: [stripe] } }
  support.particles = { rendered: 1, rendered_sprite: 1, rendered_socket_stripe: 1, approximate_socket_wind: 1 }
  return { sprite, rate, stripe, outer, inputs, emitters: source['#dataNodes'] }
}

function fixture() {
  const scripts = programs()
  const receivers = [{ owner: 3, entry: 'select', at: 0 }, { owner: 8, entry: 'begin', at: 0 }]
  const observations = ['Speed', 'GunAngle', 'TurretAngle'].map(node => ({
    ...receivers[1], ordinal: 0, node, function: 'Get' + node, value: 0,
  }))
  const proof = { schema: 1, signal, receivers, observations, selector: { owner: 3, state: 0 },
    particles: [{ entity: 17, at: .5, repeats: 1 }, { entity: 19, at: 4, repeats: 1 }],
    nextDraw: { at: 5.75, owner: 8, entry: 'wait', ordinal: 0, node: 'roll', n: 4 } }
  const support = { schema: 1, source: '~res:/3d/demo.sc2', requiresRestInputs: true,
    partial: true, actionPartial: true, unboundChannels: 0 }
  const extras = { wotbPreviewSupport: support, wotbRestPreview: proof, wotbPreviewAnimations: [0, 1],
    wotbAttachmentDuration: 4, wotbAttachmentMotion: {} }
  const scene = { extras, nodes: [0] }
  const json = { scenes: [scene, { nodes: [] }], nodes: [{ name: 'controller', children: [] }], animations: [], skins: [], accessors: [], bufferViews: [] }
  const table = part('Action', { 'ac.actionCount': 2 })
  const host = entity(8, 'controller', [scenario('host'), table, part('StateSwitcher', {
    'ssc.activeState': 1, 'ssc.state0': 'enter', 'ssc.state1': 'loop', 'ssc.statesCount': 2,
  })])
  const root = entity(3, 'root', [scenario('outer'), part('StateSwitcher', {
    'ssc.activeState': 0, 'ssc.state0': 'controller', 'ssc.statesCount': 1,
  })], [host])
  const source = { '#sceneComponents': { 0: { 'ssc.scripts': scripts } }, '#hierarchy': [root] }
  const info = { sceneData: 'scenes/3d/demo.sc2.json', references: {} }
  const index = { scenes: { '3d/demo.sc2.dvpl': info }, clips: {} }
  const data = new Map(), values = []
  for (const [state, [name, id, duration, at, repeats]] of [['enter', 4, 4, 0, 1], ['loop', 7, 2, 4, -1]].entries()) {
    const clip = name + '.anim'
    proof[state ? 'idle' : 'opening'] = { owner: 8, state, entity: id, at, repeats, clip, duration }
    const components = [
      part('Motion', { 'motion.filepath': clip, 'motion.playbackRate': 1, 'simpleMotion.rewindOnFinish': false }),
      part('Skeleton', { jointsCount: 1, joints: { 0: { 'joint.uid': 'root' } } }),
    ]
    if (!state) components.push(scenario('intro'))
    host['#hierarchy'].push(entity(id, name, components,
      [entity(proof.particles[state].entity, 'fx', [part('ParticleEffect')])]))
    table['000' + state] = { 'act.event': 11, 'act.type': 1, 'act.delayVariation': 0, 'act.stopWhenEmpty': false,
      'act.delay': state ? 0 : .5, 'act.stateActivated': state, 'act.entityName': name + '->fx', 'act.stopAfterNRepeats': 1 }
    const file = 'animations/3d/' + clip
    const path = info.references[clip] = 'source/3d/' + clip + '.dvpl'
    index.clips[path] = { duration, file, trackCount: 1 }
    const bytes = Buffer.alloc(24)
    bytes.write('DVAF')
    bytes.writeUInt32LE(1, 4)
    bytes.writeUInt32LE(8, 12)
    bytes.writeFloatLE(duration, 16)
    bytes.writeUInt32LE(1, 20)
    bytes.writeUInt32LE(crc32(bytes.subarray(16)), 8)
    data.set('effects/' + file, bytes)
    const n = json.nodes.length
    json.nodes[0].children.push(n)
    const visibility = [[0, !state], [4, !!state]]
    json.nodes.push({ name, children: [n + 1, n + 2], extras: { wotbAttachmentVisibility: visibility } },
      { name: name + '_bone' }, { mesh: 0, skin: state })
    json.skins.push({ joints: [n + 1], extras: { wotbJointUids: ['root'] } })
    function accessor(type, raw) {
      const bufferView = json.bufferViews.push({ buffer: 0, byteOffset: 4 * values.length, byteLength: 4 * raw.length }) - 1
      values.push(...raw)
      return json.accessors.push({ bufferView, type, componentType: 5126, count: 2 }) - 1
    }
    json.animations.push({ name: clip, extras: {
      wotbMotionClock: { duration, playbackRate: 1, rewindOnFinish: false },
      wotbMotionBinding: { schema: 2, owners: 1, unboundOwners: 0, skins: [state] },
    }, channels: [{ target: { node: n + 1, path: 'translation' }, sampler: 0 }],
    samplers: [{ input: accessor('SCALAR', [0, duration]), output: accessor('VEC3', [0, 0, 0, duration, 0, 0]) }] })
    extras.wotbAttachmentMotion[clip] = [{ at, repeats }]
  }
  const doc = { json, resources: { [GLB_BUFFER]: new Uint8Array(new Float32Array(values).buffer) } }
  const read = path => data.get(path) ?? JSON.stringify(path === 'effects/index.json' ? index : source)
  const registrations = [1, 2].map(() => ({ state: 'battle-rest', part: { source: support.source,
    states: { battle: { scene: 1 }, 'battle-rest': { scene: 0, partial: true } } } }))
  return { host, table, scripts, data, index, proof, support, extras, json, registrations,
    ...restLayers(source, json, support, host),
    check: () => verifyRestPreview(doc, scene, registrations, read) }
}

it('uses actual clips before, at and after the transition, missing draw and second loop', () => {
  const { opening, idle, samples } = fixture().check()
  expect(opening).toEqual({ name: 'enter', duration: 4 })
  expect(idle).toEqual({ name: 'loop', duration: 2 })
  for (const [at, role, frame] of [[0, 'opening', 0], [2, 'opening', 2], [4, 'idle', 0],
    [5.75, 'idle', 1.75], [6, 'idle', 0], [7, 'idle', 1], [8, 'idle', 0]]) {
    expect(samples.find(s => s.at === at)).toEqual({ at, role, expected: [
      [(role === 'idle' ? 'loop' : 'enter') + '_bone', 'position', [frame, 0, 0]],
    ] })
  }
  expect(samples.some(s => s.at > 3.999 && s.at < 4 && s.role === 'opening')).toBe(true)
  expect(samples.some(s => s.at > 6 && s.at < 6.001 && s.expected[0][2][0] > 0)).toBe(true)
})

it('checks a separate regular battle scene even on the second registration', () => {
  for (const battle of [undefined, { file: 'legacy.glb' }, { scene: 0 }, { scene: -1 }, { scene: 2 },
    { scene: .5 }, { scene: '1' }, { scene: 1, file: 'other.glb' }]) {
    const f = fixture()
    if (battle) f.registrations[1].part.states.battle = battle
    else delete f.registrations[1].part.states.battle
    expect(f.check).toThrow('Invalid battle-rest registration')
  }
})

it('requires every registration and the unresolved input diagnostic', () => {
  expect(verifyRestPreview({}, {}, [{ state: 'battle' }], () => { throw Error('unused') })).toBeUndefined()
  for (const change of [
    f => { f.registrations[1].state = 'battle' }, f => { f.registrations[1].part.source = 'other' },
    f => { f.registrations[0].part.states['battle-rest'].partial = false }, f => { f.registrations.length = 0 },
    f => { f.registrations[0].part.states['battle-rest'].scene = 1 }, f => { delete f.support.requiresRestInputs },
    f => { f.extras.wotbAttachmentDuration++ }, f => { f.json.animations[1].extras.wotbPreviewDelay = {} },
    f => { f.support.partial = false }, f => { f.support.actionPartial = false }, f => { delete f.extras.wotbRestPreview },
    f => { f.extras.wotbTurretMotion = {} }, f => { f.proof.nextDraw.at++ }, f => { f.proof.receivers.reverse() },
  ]) {
    const f = fixture()
    change(f)
    expect(f.check, String(change)).toThrow()
  }
})

it('rejects altered source pins, nonzero sensor inputs, shifted starts or swapped skins', () => {
  for (const change of [
    f => { f.scripts.outer.nodes.select.node.defaults['Event Name']['any.value'] = 'other' },
    f => { f.scripts.host.nodes.scene.node['scenarioSceneInfoNode.infoKind'] = 'GetCurrentEntity' },
    f => { f.scripts.host.nodes.testSpeed.node.defaults.b['any.value'] = .1 },
    f => { f.scripts.host.nodes.checkSpeed.connections[3] = { target: 'go', pinIn: 'false', pinOut: 'exec' } },
    f => { f.scripts.host.nodes.extra = structuredClone(f.scripts.host.nodes.begin) },
    f => { f.scripts.host.nodes.read.node['scenarioGetVarNode.varPath'] = 'other' },
    f => { f.scripts.host.nodes.testGunAngle.connections[1].target = 'Speed' },
    f => { f.scripts.host.nodes.Speed.node['scenarioFunctionNode.functionName'] = 'GetGunAngle' },
    f => { f.scripts.host.nodes.playloop.node.defaults.repeats['any.value'] = 1 },
    f => { f.scripts.host.nodes.timer.node.defaults.delay['any.value'] = 2 },
    f => { f.scripts.intro.nodes.back.node.defaults.state['any.value'] = 0 },
    f => { f.host['#hierarchy'][1].components[0]['motion.playbackRate'] = 2 },
    f => { f.table['0001']['act.entityName'] = 'enter->fx' }, f => { f.table['0000']['act.delay'] = .75 },
    f => { f.proof.observations[1].value = 1 }, f => { f.proof.observations[2].ordinal++ },
    f => { f.proof.observations[0].node = 'other' }, f => { f.proof.nextDraw.n++ },
    f => { f.data.get('effects/animations/3d/enter.anim')[16]++ },
    f => { f.index.scenes['3d/demo.sc2.dvpl'].references['loop.anim'] = 'source/3d/enter.anim.dvpl' },
    f => { f.json.skins[0].extras.wotbJointUids[0] = 'missing' },
    f => { f.json.nodes[1].extras.wotbAttachmentVisibility[1][0] = 5 },
    f => { f.json.nodes[4].children[1] = 3 },
    f => { f.json.animations[0].extras.wotbMotionClock.rewindOnFinish = true },
    f => { f.json.animations[1].channels[0].target.node = 2 },
    f => { f.extras.wotbAttachmentMotion['loop.anim'][0].at++ },
  ]) {
    const f = fixture()
    change(f)
    expect(f.check, String(change)).toThrow()
  }
})

it('tracks every enabled source layer through quality selection, clone resolution, sockets and actual clocks', () => {
  const original = fixture()
  expect(original.check().particles).toEqual([{ entity: 17, at: .5, repeats: 1 }, { entity: 19, at: 4, repeats: 1 }])
  for (const change of [
    f => { delete f.json.nodes[1].extras.ambientParticles },
    f => { delete f.json.nodes[4].extras.ambientSprites },
    f => { delete f.json.nodes[5].extras.wotbPathStripes },
    f => { f.json.nodes[4].extras.ambientSprites.push(f.sprite) },
    f => { f.extras.ambientParticles = [f.rate] },
    f => { f.json.nodes[1].extras.ambientSprites = f.json.nodes[4].extras.ambientSprites
      delete f.json.nodes[4].extras.ambientSprites },
    f => { f.json.nodes[2].extras = f.json.nodes[5].extras
      delete f.json.nodes[5].extras },
    f => { f.host['#hierarchy'][1].components[2].map[0].jointUid = 'other' },
    f => { f.host['#hierarchy'][0]['#hierarchy'][0].components[0]['pe.repeatsCount'] = 0 },
    f => { f.inputs[0].push(f.inputs[0][1]) },
    f => { f.emitters[1]['reference.id'] = 11 },
    f => { f.emitters[0].layers.push({ ...f.emitters[0].layers[0] }) },
    f => { f.outer.innerEmitter.layers[1].isDisabled = true },
    f => { delete f.rate.restSource }, f => { f.rate.restSource.quality = 'Default' },
    f => { f.sprite.restSource.entity = 17 }, f => { f.stripe.restSource.inner = 0 },
    f => { f.stripe.restSource.layer = 0 }, f => { f.sprite.restSource.emitter++ },
    f => { f.rate.spawnWindow[0] = .1 }, f => { f.rate.count++ }, f => { f.rate.offset = 0 },
    f => { f.rate.repeatCount++ }, f => { f.rate.duration++ }, f => { f.sprite.offset = 0 },
    f => { f.sprite.prewarm++ }, f => { f.sprite.playOnce = false }, f => { f.sprite.end = .5 },
    f => { f.stripe.parent.end++ }, f => { f.stripe.offset++ }, f => { f.stripe.opacityDuration++ },
    f => { f.stripe.parent.forces[0].world = false }, f => { f.rate.effectCues = { keys: [[0, false]] } },
    f => { delete f.support.particles.approximate_socket_wind }, f => { f.support.particles.rendered++ },
  ]) {
    const f = fixture()
    change(f)
    expect(f.check, String(change)).toThrow()
  }
})

it('counts one world-wind limitation per parent while verifying every child clock', () => {
  const f = fixture()
  f.outer.innerEmitter.layers.push({ ...f.outer.innerEmitter.layers[1], name: 'second' })
  const next = structuredClone(f.stripe)
  next.name = 'second'
  next.restSource.inner = 2
  f.json.nodes[5].extras.wotbPathStripes.layers.push(next)
  f.support.particles.rendered_socket_stripe++
  expect(f.check).not.toThrow()
  next.parent.forces[0].window[1]++
  expect(f.check).toThrow()
})
