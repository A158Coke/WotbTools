import assert from 'node:assert/strict'
import { posix } from 'node:path'
import { crc32 } from 'node:zlib'
import { channelAt } from './verify-motion-cues.mjs'
import { sourceScene } from './verify-ignored-actions.mjs'
import { sceneNodes } from './verify-scene-assets.mjs'

const names = ['opening', 'idle', 'branch']
const signals = {
  garage: ['TankAliveInHangar', 'TankIsShownInNewScreen'],
  battle: ['TankAliveInBattle', 'onBattleStart', 'BattleStartWithNoLeague'],
  kill: ['TankAliveInBattle', 'KillEnemy'],
  'ammo-bay': ['TankAliveInBattle', 'KillEnemyAmmoBayDestroyed'],
  ram: ['TankAliveInBattle', 'KillEnemyRam'],
}

function one(rows, label) {
  assert(Array.isArray(rows) && rows.length === 1, 'Expected one ' + label)
  return rows[0]
}

function component(entity, kind) {
  return one(Object.values(entity.components).filter(c => c?.['comp.typename'] === kind), kind)
}

function script(source, entity) {
  const id = component(entity, 'ScenarioComponent')['scenario.scriptId']
  return one(Object.values(source['#sceneComponents']).flatMap(c =>
    c?.['ssc.scripts'] && Object.hasOwn(c['ssc.scripts'], id) ? [c['ssc.scripts'][id]] : []), 'bound script')
}

// Read the two authored execution paths from their connected pins. A
// script identifier or an event name alone cannot prove a draw or target.
function graph({ nodes }) {
  function edge(row, pin, from, optional = false) {
    const links = Object.values(row.connections).filter(c => c.pinIn === pin)
    if (optional && !links.length) return
    const link = one(links, pin + ' link')
    assert.equal(link.pinOut, from)
    const target = nodes[link.target]
    one(Object.values(target.connections).filter(c => c.pinIn === from && c.pinOut === pin && nodes[c.target] === row),
      'reciprocal link')
    return target
  }
  function literal(row, pin, kind = 'int64') {
    assert(!Object.values(row.connections).some(c => c.pinIn === pin))
    const value = row.node.defaults[pin]
    assert.equal(value['any.type'], kind)
    return value['any.value']
  }
  const events = Object.values(nodes).filter(r => r.type === 'ScenarioEventNode')
  return { nodes, events, edge, literal, next: (row, pin = 'exit') => edge(row, pin, 'exec') }
}

function call(row, name, type = 'Entity') {
  assert(row.type === 'ScenarioFunctionNode' && row.node['scenarioFunctionNode.className'] === type
    && row.node['scenarioFunctionNode.functionName'] === name, 'Unexpected function instead of ' + name)
}

function self(row) {
  assert(row.type === 'ScenarioSceneInfoNode' && row.node['scenarioSceneInfoNode.infoKind'] === 'GetCurrentEntity')
}

function member(row, field) {
  assert(row.type === 'ScenarioGetMemberNode' && row.node['scenarioGetMemberNode.className'] === 'Entity'
    && row.node['scenarioGetMemberNode.fieldName'] === field)
}

function checkIdleDraw(source, actors, plan) {
  const { nodes, events, edge, next, literal } = graph(script(source, actors.idle))
  const entry = one(events, 'idle finish')
  assert.equal(entry.node['ScenarioEventNode.eventName'], 'Motion Fragment Stop')
  const choice = next(entry, 'event')
  assert.equal(choice.type, 'ScenarioBranchNode')
  const test = edge(choice, 'condition', 'result')
  call(test, '==', 'int64')
  const random = edge(test, 'a', 'result')
  call(random, 'Random', 'Random')
  const { draw, repeat, alternate } = plan
  assert(draw.owner === actors.idle.id && draw.ordinal === 0 && nodes[draw.entry] === entry && nodes[draw.node] === random)
  assert(draw.n === literal(random, 'n') && Number.isSafeInteger(draw.n) && draw.n > 0 && draw.n <= 16)
  assert(repeat === 0 && alternate === draw.n && alternate === literal(test, 'b'), 'Unproved idle draw endpoints')
  const loop = next(choice, 'false')
  call(loop, 'StartAnimation')
  self(edge(loop, 'entity', 'entity'))
  const change = next(choice, 'true')
  call(change, 'ActivateState')
  assert.equal(literal(change, 'state'), plan.branch.state)
  const parent = edge(change, 'entity', 'parent')
  member(parent, 'parent')
  self(edge(parent, 'object', 'entity'))
  const start = next(change)
  call(start, 'StartAnimation')
  const find = edge(start, 'entity', 'result')
  call(find, 'FindChildByName')
  assert(edge(find, 'entity', 'parent') === parent && literal(find, 'name', 'String') === actors.branch.name)
  for (const action of [loop, start]) {
    assert.equal(literal(action, 'repeats'), 1)
    assert(!edge(action, 'exit', 'exec', true))
  }
}

function checkRoot(source, root, actors, plan, registrations) {
  const binding = script(source, root)
  const { events, edge, next, literal } = graph(binding)
  const custom = new Map()
  for (const event of events) {
    const name = event.node['ScenarioEventNode.eventName']
    if (name === 'State Activated') continue
    assert.equal(name, 'Custom')
    const signal = literal(event, 'Event Name', 'String')
    assert(!custom.has(signal))
    custom.set(signal, event)
  }
  for (const { state } of registrations) {
    assert.deepEqual(signals[state]?.filter(s => custom.has(s)), [plan.signal], 'Unexpected preview signal')
  }
  const activation = one(events.filter(e => e.node['ScenarioEventNode.eventName'] === 'State Activated'), 'idle activation')
  assert.equal(literal(activation, 'State'), plan.idle.state)
  const variables = new Map()
  function target(find) {
    call(find, 'FindChildByName')
    self(edge(find, 'entity', 'entity'))
    const name = literal(find, 'name', 'String')
    return one(root['#hierarchy'].filter(c => c.name === name), 'child target')
  }
  function resolve(entry, actor) {
    let row = next(entry, 'event')
    const seen = new Set()
    while (row.type === 'ScenarioBranchNode') {
      assert(!seen.has(row), 'Cyclic selection')
      seen.add(row)
      const pin = one(Object.values(row.connections).filter(c => c.pinIn === 'condition'), 'condition')
      const input = edge(row, 'condition', pin.pinOut)
      let value
      if (input.type === 'ScenarioGetVarNode') {
        const name = input.node['scenarioGetVarNode.varPath']
        const variable = binding.variables[name]
        assert(pin.pinOut === 'value' && variable['any.type'] === 'bool')
        value = variables.get(name) ?? variable['any.value']
      } else {
        member(input, 'stateSwitcherVisibility')
        assert.equal(pin.pinOut, 'stateSwitcherVisibility')
        value = target(edge(input, 'object', 'result')) === actors.idle
      }
      assert.equal(typeof value, 'boolean')
      row = next(row, String(value))
    }
    if (actor === actors.opening) {
      call(row, 'ActivateState')
      self(edge(row, 'entity', 'entity'))
      assert.equal(literal(row, 'state'), plan.opening.state)
      row = next(row)
    }
    call(row, 'StartAnimation')
    assert(literal(row, 'repeats') === 1 && target(edge(row, 'entity', 'result')) === actor)
    const set = edge(row, 'exit', 'exec', true)
    if (set) {
      assert.equal(set.type, 'ScenarioSetVarNode')
      const name = set.node['scenarioSetVarNode.varPath']
      const value = literal(set, 'set', 'bool')
      assert(binding.variables[name]['any.type'] === 'bool' && typeof value === 'boolean')
      variables.set(name, value)
      assert(!edge(set, 'exit', 'exec', true))
    }
  }
  resolve(custom.get(plan.signal), actors.opening)
  resolve(activation, actors.idle)
  resolve(activation, actors.idle)
}

function verifySource(plan, proof, read, registrations) {
  const source = sourceScene(proof, read)
  const root = one(source['#hierarchy'], 'switch root')
  const sw = component(root, 'StateSwitcherComponent')
  const children = root['#hierarchy']
  assert(plan.owner === root.id && sw['ssc.activeState'] === plan.idle.state)
  assert(children.length >= 3 && children.length <= 16 && children.length === sw['ssc.statesCount'])
  const states = children.map((_, i) => sw['ssc.state' + i])
  assert(new Set(states).size === children.length && children.every(c => states.includes(c.name)))
  assert([root, ...children].every(c => Number.isSafeInteger(c.id) && c.id > 0))
  assert(!Object.values(root.components).some(c => c?.['comp.typename'] === 'ActionComponent'))
  assert(new Set([root, ...children].map(c => c.id)).size === children.length + 1)
  const actors = {}
  for (const name of names) {
    const role = plan[name]
    assert(Number.isSafeInteger(role.state) && role.state >= 0 && role.state < children.length)
    const actor = one(children.filter(c => c.id === role.entity), 'source actor')
    assert(sw['ssc.state' + role.state] === actor.name && !actor['#hierarchy']?.length)
    const parts = Object.values(actor.components).filter(c => typeof c === 'object')
    const kinds = new Set(parts.map(c => c['comp.typename']))
    assert(kinds.size === actor.components.count && parts.length === kinds.size)
    assert(!kinds.has('StateSwitcherComponent') && !kinds.has('ParticleEffectComponent'))
    if (name === 'idle') assert(!kinds.has('ActionComponent'))
    else {
      assert(!kinds.has('ScenarioComponent'))
      const table = component(actor, 'ActionComponent')
      const action = table['0000']
      assert(table['ac.actionCount'] === 1 && Object.keys(table).length === 3 && action['act.entityName'] === root.name
        && [3, 8].includes(action['act.event']) && [8, 9].includes(action['act.type'])
        && action['act.delay'] === 0 && action['act.delayVariation'] === 0
        && action['act.switchIndex'] === plan.idle.state, 'Missing direct return to idle')
    }
    actors[name] = actor
  }
  assert.equal(new Set(Object.values(actors)).size, 3)
  checkRoot(source, root, actors, plan, registrations)
  checkIdleDraw(source, actors, plan)
  return actors
}

function sourceClock(actor, clip, proof, read) {
  const motion = component(actor, 'MotionComponent')
  const path = motion['motion.filepath']
  const scenePath = proof.source.slice(6)
  const ref = 'source/' + posix.join(posix.dirname(scenePath), path) + '.dvpl'
  const index = JSON.parse(read('effects/index.json'))
  assert(!ref.split('/').some(p => p === '..' || p === '.' || !p || p.includes('\\')))
  assert.equal(index.scenes[scenePath + '.dvpl'].references[path], ref)
  const record = index.clips[ref]
  assert.equal(record.file, 'animations/' + ref.slice(7, -5))
  assert.equal(clip.name, posix.basename(path))
  const bytes = Buffer.from(read('effects/' + record.file))
  assert(bytes.toString('ascii', 0, 4) === 'DVAF' && bytes.length === bytes.readUInt32LE(12) + 16
    && crc32(bytes.subarray(16)) === bytes.readUInt32LE(8) && record.duration === bytes.readFloatLE(16)
    && record.trackCount === bytes.readUInt32LE(20), 'Invalid idle source clock')
  const clock = clip.extras.wotbMotionClock
  assert((motion['motion.playbackRate'] ?? 1) === 1 && (motion['simpleMotion.rewindOnFinish'] ?? false) === false)
  assert.deepEqual(clock, { duration: record.duration, playbackRate: 1, rewindOnFinish: false })
  assert(Number.isFinite(record.duration) && record.duration > 0 && record.duration <= 120)
  return record.duration
}

function bindClip(doc, clip, root, actor) {
  const { json } = doc
  const nodes = sceneNodes(json, { nodes: [root] })
  const meshes = [...nodes].map(id => json.nodes[id]).filter(n => n.mesh !== undefined)
  const skinId = one([...new Set(meshes.map(m => m.skin))], 'drawn skin')
  const binding = clip.extras.wotbMotionBinding
  assert(binding.schema === 2 && binding.owners === 1 && binding.unboundOwners === 0 && meshes.length)
  assert.deepEqual(binding.skins, [skinId])
  const skin = json.skins[skinId]
  const skeleton = component(actor, 'SkeletonComponent')
  const uids = Object.keys(skeleton.joints).sort().map(k => skeleton.joints[k]['joint.uid'])
  assert.equal(uids.length, skeleton.jointsCount)
  assert.deepEqual(skin.extras.wotbJointUids, uids)
  assert(skin.joints.length === uids.length && skin.joints.every(id => nodes.has(id)))
  const joints = skin.joints.map(id => json.nodes[id].name)
  const samples = clip.channels.map(channel => {
    const index = skin.joints.indexOf(channel.target.node)
    assert(index >= 0, 'Channel outside role skin')
    const at = channelAt(doc, clip, channel)
    return time => {
      const [, property, value] = at(time)
      return [index, property, value]
    }
  })
  assert(samples.length)
  return { joints, meshCount: meshes.length, samples, skinId }
}

function buildCases(roles) {
  const a = roles.opening.duration, b = roles.idle.duration, c = roles.branch.duration
  const first = a + b, back = first + c
  const choices = {}
  const poses = []
  const seen = new Map()
  for (const mode of ['default', 'repeat', 'alternate']) {
    const end = mode === 'alternate' ? back + b : mode === 'repeat' ? first + b : first
    const times = new Set([0, a / 2, a + b / 2, end + .25])
    for (const edge of [a, first, end, ...(mode === 'alternate' ? [back] : [])]) {
      const delta = Math.min(1e-6, a / 4, b / 4, c / 4)
      times.add(edge - delta).add(edge).add(edge + delta)
    }
    if (mode === 'alternate') times.add(first + c / 2).add(back + b / 2)
    if (mode === 'repeat') times.add(first + b / 2)
    choices[mode] = [...times].sort((x, y) => x - y).map(at => {
      let role = at < a ? 'opening' : 'idle'
      let start = at < a ? 0 : a
      if (at >= first && mode !== 'default') {
        if (mode === 'alternate' && at < back) role = 'branch'
        start = mode === 'alternate' && at >= back ? back : first
      }
      const local = at >= start + roles[role].duration ? roles[role].duration : at - start
      const key = role + '/' + local
      if (!seen.has(key)) {
        seen.set(key, poses.length)
        poses.push(roles[role].samples.map(sample => sample(local)))
      }
      return { at, role, pose: seen.get(key) }
    })
  }
  return { cases: choices, poses }
}

export function verifyIdleChoice(doc, scene, registrations, read) {
  const extras = scene.extras ?? {}, proof = extras.wotbPreviewSupport
  const plan = extras.wotbIdlePreview
  const marked = [...sceneNodes(doc.json, scene)].filter(i => doc.json.nodes[i].extras?.wotbIdleRole !== undefined)
  assert(extras.wotbIdleRole === undefined, 'Idle role outside actor node')
  for (const { part, state } of registrations) {
    const selector = part.states?.[state]
    assert(part.idlePreview === undefined)
    if (plan === undefined) assert.equal(selector?.idlePreview, undefined, 'Missing idle envelope')
    else assert(selector?.idlePreview === true && selector.partial === true && part.source === proof?.source,
      'Mismatched idle preview registration')
  }
  if (plan === undefined) {
    assert(proof?.requiresIdleInput === undefined && !marked.length, 'Orphan idle preview')
    return
  }
  assert(plan?.schema === 1 && registrations.length && proof?.requiresIdleInput === true
    && proof.partial === true && proof.actionPartial === true && proof.unboundChannels === 0, 'Invalid idle evidence')
  for (const key of ['wotbAttachmentRelayPeriod', 'wotbAttachmentLoopStart', 'wotbAttachmentHideAt', 'wotbTurretMotion']) {
    assert.equal(extras[key], undefined, 'Conflicting idle preview clock')
  }
  const actors = verifySource(plan, proof, read, registrations)
  const root = doc.json.nodes[one(scene.nodes, 'scene root')]
  assert(marked.length === 3 && root.children.length === 3 && root.children.every(i => marked.includes(i)))
  const clips = extras.wotbPreviewAnimations.map(i => doc.json.animations[i])
  assert(clips.length === 3 && new Set(clips.map(c => c.name)).size === 3)
  assert.equal(Object.keys(extras.wotbAttachmentMotion).length, 3)
  const roles = {}
  for (const name of names) {
    const id = one(marked.filter(i => doc.json.nodes[i].extras.wotbIdleRole === name), 'role ' + name)
    const node = doc.json.nodes[id]
    assert.equal(node.name, actors[name].name)
    const clip = one(clips.filter(c => c.name === plan[name].clip), name + ' clip')
    const duration = sourceClock(actors[name], clip, proof, read)
    roles[name] = { ...bindClip(doc, clip, id, actors[name]), duration, name: node.name }
    const first = name === 'opening'
    const at = name === 'idle' ? roles.opening.duration : 0
    const visible = name === 'branch' ? [[0, false]] : [[0, first], [roles.opening.duration, !first]]
    assert.deepEqual(node.extras.wotbAttachmentVisibility, visible)
    assert.deepEqual(extras.wotbAttachmentMotion[clip.name], [{ at, repeats: name === 'branch' ? 0 : 1 }])
  }
  assert.equal(new Set(names.map(k => roles[k].skinId)).size, 3)
  const expected = buildCases(roles)
  for (const role of Object.values(roles)) delete role.samples
  return { ...expected, roles, inputs: { repeat: plan.repeat, alternate: plan.alternate } }
}

export { one, component, script, graph, call, self, member, sourceClock, bindClip }
