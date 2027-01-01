import { GLB_BUFFER } from '@gltf-transform/core'
import { crc32 } from 'node:zlib'
import * as THREE from 'three'
import { expect, it } from 'vitest'
import { verifyIdleChoice } from './verify-idle-choice.mjs'
import { verifyAlarmGraph, verifyAlarmVisibility, verifyIdleAlarm } from './verify-idle-alarm.mjs'
import { checkAlarmSkins, verifyIdlePreview } from './browser-fixtures/attachment-idle.js'

function graph() {
  const nodes = {}
  const add = (key, type, node = {}) => {
    nodes[key] = { type: 'Scenario' + type + 'Node', node, connections: {} }
  }
  const wire = (a, entry, b, output) => {
    const link = (from, pinIn, target, pinOut) => {
      const data = nodes[from].connections
      data[Object.keys(data).length] = { pinIn, pinOut, target }
    }
    link(a, entry, b, output)
    link(b, output, a, entry)
  }
  const literal = (value, kind = 'int64') => ({ 'any.type': kind, 'any.value': value })
  const fn = (key, name, defaults, group = 'Entity') => add(key, 'Function', {
    'scenarioFunctionNode.className': group, 'scenarioFunctionNode.functionName': name, defaults,
  })
  const event = (key, name, defaults) => add(key, 'Event', { 'ScenarioEventNode.eventName': name, defaults })
  const play = (key, source, output) => {
    fn(key, 'StartAnimation', { repeats: literal(1) })
    wire(key, 'entity', source, output)
  }
  const find = (key, name, parent, pin) => {
    fn(key, 'FindChildByName', { name: literal(name, 'String') })
    wire(key, 'entity', parent, pin)
  }
  add('self', 'SceneInfo', { 'scenarioSceneInfoNode.infoKind': 'GetCurrentEntity' })
  return { nodes, add, wire, literal, fn, event, play, find }
}

function idleAlarm() {
  const g = graph()
  g.event('idle', 'State Activated', { State: g.literal(0) })
  g.event('alarm', 'Alarm Clock')
  g.find('first', 'idle', 'self', 'entity')
  g.play('loop', 'first', 'result')
  g.nodes.loop.node.defaults.repeats = g.literal(-1)
  g.wire('idle', 'event', 'loop', 'exec')
  g.add('wait', 'SetAlarmClock', { defaults: { delay: g.literal(2, 'float32') } })
  g.wire('wait', 'entity', 'self', 'entity')
  g.wire('loop', 'exit', 'wait', 'exec')
  g.add('choice', 'Branch')
  g.wire('alarm', 'event', 'choice', 'exec')
  g.wire('choice', 'false', 'wait', 'exec')
  g.fn('roll', 'Random', { n: g.literal(2) }, 'Random')
  g.fn('match', '==', { b: g.literal(2) }, 'int64')
  g.wire('match', 'a', 'roll', 'result')
  g.wire('choice', 'condition', 'match', 'result')
  g.fn('switch', 'ActivateState', { state: g.literal(1) })
  g.wire('switch', 'entity', 'self', 'entity')
  g.wire('choice', 'true', 'switch', 'exec')
  g.find('second', 'other', 'self', 'entity')
  g.play('once', 'second', 'result')
  g.wire('switch', 'exit', 'once', 'exec')
  const reset = { 'act.type': 9, 'act.event': 3, 'act.entityName': 'root',
    'act.delay': 0, 'act.delayVariation': 0, 'act.switchIndex': 0 }
  const actor = { id: 9, name: 'other', components: { count: 1,
    '0000': { 'comp.typename': 'ActionComponent', 'ac.actionCount': 1, '0000': reset } } }
  const owner = { id: 7, name: 'root', components: { count: 2,
    '0000': { 'comp.typename': 'ScenarioComponent', 'scenario.scriptId': 'control' },
    '0001': { 'comp.typename': 'StateSwitcherComponent', 'ssc.statesCount': 2,
      'ssc.state0': 'idle', 'ssc.state1': 'other', 'ssc.activeState': 0 },
  }, '#hierarchy': [{ id: 8, name: 'idle', components: { count: 0 } }, actor] }
  const source = { '#hierarchy': [owner], '#sceneComponents': { '0000': { 'ssc.scripts': { control: { nodes: g.nodes } } } } }
  const proof = { owner: 7, entry: 'idle', draw: { at: 2, owner: 7, ordinal: 0, entry: 'alarm', node: 'roll', n: 2, value: 2 },
    idle: { state: 0, entity: 8, members: [8] }, branch: { state: 1, entity: 9, members: [9] } }
  return { source, proof, g, reset }
}

it('reads the alarm deadline, repeat path and one-shot return from the archive', () => {
  const x = idleAlarm()
  expect(verifyAlarmGraph(x.source, x.proof).branch.id).toBe(9)
  for (const mutate of [
    t => { t.proof.draw.at = 1 },
    t => { t.proof.draw.entry = 'idle' },
    t => { t.proof.draw.value = 0 },
    t => { t.proof.branch.members = [8] },
    t => { t.g.nodes.loop.node.defaults.repeats = t.g.literal(1) },
    t => { t.reset['act.switchIndex'] = 1 },
    t => { t.reset['act.delayVariation'] = .1 },
    t => { t.g.nodes.match.connections[0].pinOut = 'invalid'; t.g.nodes.roll.connections[0].pinIn = 'invalid' },
    t => { t.g.nodes.wait.connections[0].target = 'second' },
    t => { t.g.wire('choice', 'false', 'switch', 'exec') },
  ]) {
    const sample = idleAlarm()
    mutate(sample)
    expect(() => verifyAlarmGraph(sample.source, sample.proof)).toThrow()
  }
})

it('does not accept a missing proof on a later shared registration', () => {
  const scene = { nodes: [0] }
  const doc = { json: { nodes: [{}], scenes: [scene] } }
  const plain = { state: 'idle', part: {} }
  expect(verifyIdleAlarm(doc, scene, [plain])).toEqual([])
  expect(() => verifyIdleAlarm(doc, scene, [plain, { state: 'idle-alternate', part: {} }])).toThrow()
})

it('only permits the proven role roots to drive timed visibility', () => {
  const scene = { nodes: [0], extras: {} }
  const track = { wotbAttachmentVisibility: [[0, true]] }
  const json = { nodes: [{ children: [1, 2], extras: {} }, { extras: track },
    { children: [3], extras: track }, { children: [4, 5], extras: {} }, { extras: {} }, { extras: {} }] }
  const verify = () => verifyAlarmVisibility(json, scene, [1, 2])
  verify()
  for (const target of [scene, json.nodes[0], ...json.nodes.slice(3)]) {
    target.extras.wotbAttachmentVisibility = [[0, false]]
    expect(verify).toThrow()
    delete target.extras.wotbAttachmentVisibility
  }
  verify()
})

it('checks every mounted skin before, during and after the alarm in both directions', () => {
  const scene = new THREE.Scene(), model = new THREE.Group(), root = new THREE.Group()
  scene.add(model.add(root))
  model.userData.wotbIdleAlarm = { draw: { at: 2 }, returnAt: 5, idle: { members: [1, 2] }, branch: { members: [3, 4] } }
  for (const role of ['idle', 'branch']) {
    const actor = new THREE.Group()
    actor.userData.wotbIdleAlarmRole = role
    root.add(actor)
    for (let i = 0; i < 2; i++) {
      const mesh = new THREE.SkinnedMesh()
      mesh.bind(new THREE.Skeleton([new THREE.Bone()]))
      actor.add(mesh)
    }
  }
  for (const at of [0, 1.99, 2, 3, 4.99, 5, 6, 5, 4.99, 3, 2, 1.99, 0]) {
    const active = Number(at >= 2 && at < 5)
    root.children.forEach((child, i) => { child.visible = i === active })
    const verify = () => checkAlarmSkins(model, scene, at, 'test')
    expect(verify()).toBe(2)
    const mesh = root.children[active].children[1]
    mesh.visible = false
    expect(verify).toThrow(/hidden mesh/)
    mesh.visible = true
    root.visible = false
    expect(verify).toThrow(/hidden role/)
    root.visible = true
  }
})

function scripts() {
  const root = graph(), idle = graph()
  root.event('enter', 'Custom', { 'Event Name': root.literal('TankAliveInHangar', 'String') })
  root.event('return', 'State Activated', { State: root.literal(0) })
  root.fn('begin', 'ActivateState', { state: root.literal(1) })
  root.wire('begin', 'entity', 'self', 'entity')
  root.wire('enter', 'event', 'begin', 'exec')
  root.find('opening', 'entry', 'self', 'entity')
  root.play('intro', 'opening', 'result')
  root.wire('begin', 'exit', 'intro', 'exec')
  root.find('ready', 'rest', 'self', 'entity')
  root.play('resume', 'ready', 'result')
  root.wire('return', 'event', 'resume', 'exec')

  idle.event('end', 'Motion Fragment Stop')
  idle.add('branch', 'Branch')
  idle.wire('end', 'event', 'branch', 'exec')
  idle.fn('draw', 'Random', { n: idle.literal(2) }, 'Random')
  idle.fn('equal', '==', { b: idle.literal(2) }, 'int64')
  idle.wire('equal', 'a', 'draw', 'result')
  idle.wire('branch', 'condition', 'equal', 'result')
  idle.play('restart', 'self', 'entity')
  idle.wire('branch', 'false', 'restart', 'exec')
  idle.add('parent', 'GetMember', { 'scenarioGetMemberNode.className': 'Entity', 'scenarioGetMemberNode.fieldName': 'parent' })
  idle.wire('parent', 'object', 'self', 'entity')
  idle.fn('change', 'ActivateState', { state: idle.literal(2) })
  idle.wire('branch', 'true', 'change', 'exec')
  idle.wire('change', 'entity', 'parent', 'parent')
  idle.find('alt', 'move', 'parent', 'parent')
  idle.play('other', 'alt', 'result')
  idle.wire('change', 'exit', 'other', 'exec')
  return { root: { nodes: root.nodes }, idle: { nodes: idle.nodes } }
}

function fixture() {
  const schedule = {}
  const plan = { schema: 1, owner: 40, signal: 'TankAliveInHangar',
    draw: { owner: 10, ordinal: 0, entry: 'end', node: 'draw', n: 2 }, repeat: 0, alternate: 2 }
  const support = { source: '~res:/3d/test.sc2', partial: true, actionPartial: true, requiresIdleInput: true, unboundChannels: 0 }
  const extras = { wotbPreviewAnimations: [0, 1, 2], wotbAttachmentMotion: schedule,
    wotbPreviewSupport: support, wotbIdlePreview: plan }
  const scene = { extras, nodes: [0] }
  const json = { scenes: [scene], nodes: [{ children: [] }], animations: [], skins: [], bufferViews: [], accessors: [] }
  const bind = id => ({ 'comp.typename': 'ScenarioComponent', 'scenario.scriptId': id })
  const sw = { 'comp.typename': 'StateSwitcherComponent', 'ssc.activeState': 0, 'ssc.statesCount': 3 }
  const root = { id: plan.owner, name: 'base', components: { 0: bind('root'), 1: sw, count: 2 }, '#hierarchy': [] }
  const programs = scripts()
  const source = { '#sceneComponents': { 0: { 'ssc.scripts': programs } }, '#hierarchy': [root] }
  const info = { sceneData: 'scenes/3d/test.sc2.json', references: {} }
  const index = { scenes: { '3d/test.sc2.dvpl': info }, clips: {} }
  const files = new Map(), payload = []
  for (const [i, [role, name, duration, state, entity]] of [
    ['opening', 'entry', 4, 1, 6], ['idle', 'rest', 2, 0, 10], ['branch', 'move', 3, 2, 15],
  ].entries()) {
    const clip = name + '.anim'
    plan[role] = { entity, state, clip }
    sw['ssc.state' + state] = name
    const motion = { 'comp.typename': 'MotionComponent', 'motion.filepath': clip,
      'motion.playbackRate': 1, 'simpleMotion.rewindOnFinish': false }
    const actor = { id: entity, name, components: { count: 3, 0: motion, 1: {
      'comp.typename': 'SkeletonComponent', jointsCount: 1, joints: { 0: { 'joint.uid': 'main' } },
    }, 2: role === 'idle' ? bind('idle') : { 'comp.typename': 'ActionComponent', 'ac.actionCount': 1,
      '0000': { 'act.entityName': 'base', 'act.event': 3, 'act.type': 9, 'act.delay': 0, 'act.delayVariation': 0, 'act.switchIndex': 0 } } } }
    root['#hierarchy'].push(actor)
    const path = 'source/3d/' + clip + '.dvpl'
    info.references[clip] = path
    const file = 'animations/3d/' + clip
    index.clips[path] = { duration, trackCount: 1, file }
    const bytes = Buffer.alloc(24)
    bytes.write('DVAF')
    bytes.writeUInt32LE(1, 4)
    bytes.writeUInt32LE(8, 12)
    bytes.writeFloatLE(duration, 16)
    bytes.writeUInt32LE(1, 20)
    bytes.writeUInt32LE(crc32(bytes.subarray(16)), 8)
    files.set('effects/' + file, bytes)
    const node = json.nodes.length, bone = node + 1
    json.nodes[0].children.push(node)
    const visible = role === 'branch' ? [[0, false]] : [[0, i === 0], [4, i === 1]]
    json.nodes.push({ name, children: [bone, node + 2], extras: { wotbIdleRole: role, wotbAttachmentVisibility: visible } },
      { name: 'joint' }, { mesh: 0, skin: i })
    json.skins.push({ joints: [bone], extras: { wotbJointUids: ['main'] } })
    for (const [type, values] of [['SCALAR', [0, duration]], ['VEC3', [0, 0, 0, duration, 0, 0]]]) {
      const bufferView = json.bufferViews.length
      json.bufferViews.push({ buffer: 0, byteOffset: 4 * payload.length, byteLength: values.length * 4 })
      json.accessors.push({ componentType: 5126, type, count: 2, bufferView })
      payload.push(...values)
    }
    json.animations.push({ name: clip, channels: [{ sampler: 0, target: { node: bone, path: 'translation' } }],
      samplers: [{ input: i * 2, output: i * 2 + 1 }], extras: {
        wotbMotionClock: { duration, playbackRate: 1, rewindOnFinish: false },
        wotbMotionBinding: { schema: 2, owners: 1, unboundOwners: 0, skins: [i] },
      } })
    schedule[clip] = [{ at: i === 1 ? 4 : 0, repeats: i === 2 ? 0 : 1 }]
  }
  const doc = { json, resources: { [GLB_BUFFER]: new Uint8Array(new Float32Array(payload).buffer) } }
  const read = path => files.get(path) ?? JSON.stringify(path === 'effects/index.json' ? index : source)
  const registrations = [0, 1].map(() => ({ part: { source: support.source, states: {
    garage: { scene: 0, idlePreview: true, partial: true },
  } }, state: 'garage' }))
  return { plan, support, root, extras, files, programs, json, registrations,
    run: () => verifyIdleChoice(doc, scene, registrations, read) }
}

it('checks the first draw and takes poses directly from each actor’s clip', () => {
  const { cases, poses, inputs } = fixture().run()
  expect(inputs).toEqual({ repeat: 0, alternate: 2 })
  function read(mode, time) {
    const { role, pose } = cases[mode].find(row => row.at === time)
    return [role, poses[pose][0][2][0]]
  }
  expect(read('default', 6)).toEqual(['idle', 2])
  expect(read('repeat', 6)).toEqual(['idle', 0])
  expect(read('repeat', 7)).toEqual(['idle', 1])
  expect(read('alternate', 6)).toEqual(['branch', 0])
  expect(read('alternate', 7.5)).toEqual(['branch', 1.5])
  expect(read('alternate', 9)).toEqual(['idle', 0])
  expect(read('alternate', 11)).toEqual(['idle', 2])
})

it('rejects bad source pins, unsupported clocks, crossed owners and a hidden erroneous mount', () => {
  for (const change of [
    f => { f.plan.repeat = 1 }, f => { f.plan.alternate = 0 }, f => { f.plan.draw.owner++ },
    f => { f.plan.draw.ordinal++ }, f => { f.plan.draw.node = 'other' }, f => { f.plan.signal = 'KillEnemy' },
    f => { f.support.actionPartial = false }, f => { delete f.support.requiresIdleInput },
    f => { f.registrations[1].part.states.garage.partial = false }, f => { f.registrations[1].part.source = 'other' },
    f => { f.registrations[1].part.states.garage.idlePreview = false }, f => { delete f.extras.wotbIdlePreview },
    f => { f.programs.idle.nodes.equal.node.defaults.b['any.value'] = 1 },
    f => { f.programs.idle.nodes.draw.node.defaults.n['any.value'] = 1 },
    f => { f.programs.idle.nodes.branch.connections[1].target = 'restart' },
    f => { f.root['#hierarchy'][2].components[2]['0000']['act.delay'] = .1 },
    f => { f.root['#hierarchy'][1].components[0]['motion.playbackRate'] = .5 },
    f => { f.files.get('effects/animations/3d/move.anim')[16]++ },
    f => { f.json.nodes[7].extras.wotbAttachmentVisibility[0][1] = true },
    f => { f.json.nodes[4].extras.wotbIdleRole = 'opening' }, f => { f.json.nodes[9].skin = 1 },
    f => { f.json.animations[0].channels[0].target.node = 5 },
    f => { f.json.animations[2].extras.wotbMotionClock.duration = 5 },
    f => { f.extras.wotbAttachmentMotion['move.anim'][0].repeats = -1 },
    f => { f.extras.wotbAttachmentRelayPeriod = 4 },
  ]) {
    const f = fixture()
    change(f)
    expect(f.run).toThrow()
  }
})

it('leaves unmarked legacy scenes alone', async () => {
  const scene = { nodes: [] }
  expect(verifyIdleChoice({ json: {} }, scene, [], () => { throw new Error('unexpected read') })).toBeUndefined()
  await expect(verifyIdlePreview({}, {}, '')).resolves.toBeUndefined()
})

function browser(hostError) {
  const preview = fixture().run()
  const scene = new THREE.Scene(), layer = new THREE.Group(), mount = new THREE.Group(), model = new THREE.Group()
  scene.add(new THREE.Group(), new THREE.Group(), layer)
  layer.add(mount)
  mount.add(model)
  model.userData.wotbPreviewAnimations = [0, 1, 2]
  const nodes = {}
  const geometry = new THREE.BufferGeometry(), material = new THREE.MeshBasicMaterial()
  for (const [role, info] of Object.entries(preview.roles)) {
    const actor = new THREE.Group(), bone = new THREE.Bone()
    actor.userData = { wotbIdleRole: role, name: info.name }
    bone.userData.name = 'joint'
    model.add(actor)
    const skin = new THREE.SkinnedMesh(geometry, material)
    actor.add(skin, bone)
    skin.bind(new THREE.Skeleton([bone]))
    nodes[role] = { actor, bone, skin }
  }
  const options = []
  let choice
  const view = { scene,
    async select(_, input) {
      options.push(input)
      if (!hostError?.keep || input !== undefined) choice = input
      return { attachment: 'unsupported' }
    },
    host: { show(t) {
      const alternate = choice === 'alternate' && t >= 6
      const role = t < 4 ? 'opening' : alternate && t < 9 ? 'branch' : 'idle'
      const origin = t < 4 ? 0 : alternate ? (t < 9 ? 6 : 9) : choice === 'repeat' && t >= 6 ? 6 : 4
      for (const [key, { actor, bone, skin }] of Object.entries(nodes)) {
        actor.visible = role === key
        skin.visible = !(hostError?.hidden && key === 'branch')
        bone.position.x = Math.min(t - origin, preview.roles[key].duration)
        if (hostError?.wrong && t === 7.5) bone.position.x = 0
      }
    } },
  }
  const sample = { clips: [0, 1, 2], idlePreview: preview }
  return { options, async run() {
    try {
      return await verifyIdlePreview(sample, view, 'test')
    } finally {
      for (const { skin } of Object.values(nodes)) skin.skeleton.dispose()
      material.dispose()
      geometry.dispose()
    }
  } }
}

it('walks each direction, clears a previous branch and rejects hidden or stale skins', async () => {
  const pass = browser()
  const result = await pass.run()
  expect(result.checks).toBe(result.samples)
  expect(result.visibleSkins).toBe(result.samples)
  expect(pass.options).toEqual([undefined, 'repeat', 'alternate', undefined, 'alternate', undefined])
  for (const fault of [{ wrong: true }, { hidden: true }, { keep: true }]) {
    await expect(browser(fault).run()).rejects.toThrow(/Idle preview mismatch/)
  }
})
