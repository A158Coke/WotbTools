import assert from 'node:assert/strict'
import { posix } from 'node:path'
import { bindClip, call, component, graph, member, one, script, self, sourceClock } from './verify-idle-choice.mjs'
import { sourceScene } from './verify-ignored-actions.mjs'
import { verifyRestLayers } from './verify-rest-layers.mjs'
import { sceneNodes } from './verify-scene-assets.mjs'

const signal = 'TankAliveInBattle'
const has = (actor, type) => Object.values(actor.components).some(c => c?.['comp.typename'] === type)
const child = (actor, name) => one(actor['#hierarchy'].filter(n => n.name === name), 'direct child ' + name)
const eventName = row => row.node['ScenarioEventNode.eventName']

function descendants(actor) {
  const nodes = [actor]
  for (const n of nodes) nodes.push(...(n['#hierarchy'] ?? []))
  return nodes
}

function actions(actor) {
  const table = component(actor, 'ActionComponent')
  const n = table['ac.actionCount']
  assert(Number.isSafeInteger(n) && n >= 0 && Object.keys(table).length === n + 2)
  return Array.from({ length: n }, (_, i) => table[String(i).padStart(4, '0')])
}

export function switchChild(actor, state) {
  const sw = component(actor, 'StateSwitcherComponent')
  const count = sw['ssc.statesCount']
  assert(Number.isSafeInteger(state) && state >= 0 && state < count && count === actor['#hierarchy'].length)
  const names = Array.from({ length: count }, (_, i) => sw['ssc.state' + i])
  assert(names.every(n => n && typeof n === 'string') && new Set(names).size === count)
  assert.deepEqual(new Set(actor['#hierarchy'].map(n => n.name)), new Set(names))
  return child(actor, names[state])
}

// Resolve the signal over *all* component bindings, including hidden siblings.
// A second copy of the same script is another receiver.
function subscriptions(source) {
  const root = one(source['#hierarchy'], 'source root')
  const ids = new Set(), receivers = []
  for (const actor of descendants(root)) {
    assert(Number.isSafeInteger(actor.id) && actor.id > 0 && !ids.has(actor.id))
    ids.add(actor.id)
    const parts = Object.values(actor.components).filter(c => typeof c === 'object')
    assert(parts.length === actor.components.count && new Set(parts.map(c => c['comp.typename'])).size === parts.length)
    if (has(actor, 'ActionComponent')) {
      for (const row of actions(actor)) {
        if (row['act.event'] === 1) {
          // A separate unresolved Added start is retained as actionPartial.
          assert(actor === root && row['act.type'] === 6 && row['act.entityName'] === '*** Self ***'
            && !has(actor, 'MotionComponent'))
        } else assert(row['act.event'] === 11 && row['act.type'] === 1 && has(actor, 'StateSwitcherComponent'))
      }
    }
    if (!has(actor, 'ScenarioComponent')) continue
    const program = script(source, actor)
    const g = graph(program)
    assert(program.version === 0 && g.events.every(e => eventName(e) !== 'Added'))
    for (const [entry, row] of Object.entries(g.nodes)) {
      if (row.type !== 'ScenarioEventNode' || eventName(row) !== 'Custom') continue
      if (g.literal(row, 'Event Name', 'String') === signal) receivers.push({ actor, program, g, entry })
    }
  }
  assert.equal(receivers.length, 2, 'Unexpected battle subscriptions')
  const [selector, host] = receivers
  const { edge, next, literal, nodes } = selector.g
  const select = next(nodes[selector.entry], 'event')
  call(select, 'ActivateState')
  self(edge(select, 'entity', 'entity'))
  assert(!edge(select, 'exit', 'exec', true))
  const state = literal(select, 'state')
  const branch = switchChild(selector.actor, state)
  assert(descendants(branch).includes(host.actor) && selector.actor !== host.actor
    && selector.g.events.every(e => eventName(e) === 'Custom')
    && host.g.events.every(e => ['Custom', 'State Activated', 'Alarm Clock'].includes(eventName(e))))
  return { host, branch, selector: { owner: selector.actor.id, state },
    receivers: receivers.map(({ actor, entry }) => ({ owner: actor.id, entry, at: 0 })) }
}

function activateOpening({ g, actor, entry, program }) {
  const { nodes, literal, edge, next } = g
  function pass(branch) {
    assert(branch.type === 'ScenarioBranchNode' && !edge(branch, 'false', 'exec', true))
    return next(branch, 'true')
  }
  let row = next(nodes[entry], 'event')
  if (row.type === 'ScenarioSetVarNode') {
    assert.equal(literal(row, 'set', 'bool'), true)
    const variable = row.node['scenarioSetVarNode.varPath']
    assert.equal(program.variables[variable]['any.type'], 'bool')
    row = next(row)
    const read = edge(row, 'condition', 'value')
    assert(read.type === 'ScenarioGetVarNode' && read.node['scenarioGetVarNode.varPath'] === variable)
    row = pass(row)
  }
  const observations = []
  const sensors = new Set(['GetGunAngle', 'GetTurretAngle', 'GetSpeed'])
  while (sensors.size) {
    const branch = row
    row = pass(branch)
    const test = edge(branch, 'condition', 'result')
    call(test, '==', 'float32')
    assert.equal(literal(test, 'b', 'float32'), 0)
    const getter = edge(test, 'a', 'result')
    const name = getter.node['scenarioFunctionNode.functionName']
    assert(sensors.delete(name), 'Unknown or duplicate simulated observation')
    call(getter, name, 'TankComponent')
    const target = edge(getter, 'tank', 'result')
    call(target, 'GetPlayerTankComponent', 'Scene')
    const scene = edge(target, 'scene', 'scene')
    assert(scene.type === 'ScenarioSceneInfoNode' && scene.node['scenarioSceneInfoNode.infoKind'] === 'GetCurrentScene')
    const node = one(Object.keys(nodes).filter(k => nodes[k] === getter), 'getter')
    observations.push({ at: 0, owner: actor.id, entry, ordinal: 0, node, function: name, value: 0 })
  }
  call(row, 'ActivateState')
  self(edge(row, 'entity', 'entity'))
  return { observations, state: literal(row, 'state'), start: next(row) }
}

function findMotion(host, start, state, repeats) {
  const { edge, literal } = host.g
  call(start, 'StartAnimation')
  assert.equal(literal(start, 'repeats'), repeats)
  const find = edge(start, 'entity', 'result')
  call(find, 'FindChildByName')
  self(edge(find, 'entity', 'entity'))
  const actor = child(host.actor, literal(find, 'name', 'String'))
  assert.equal(actor, switchChild(host.actor, state))
  assert(!has(actor, 'ActionComponent') && !has(actor, 'StateSwitcherComponent'))
  return actor
}

function returnToIdle(source, opening, host) {
  const { events, edge, next, literal } = graph(script(source, opening))
  const finish = one(events, 'opening completion')
  assert.equal(eventName(finish), 'Motion Fragment Stop')
  const select = next(finish, 'event')
  call(select, 'ActivateState')
  const parent = edge(select, 'entity', 'parent')
  member(parent, 'parent')
  self(edge(parent, 'object', 'entity'))
  assert(!edge(select, 'exit', 'exec', true))
  const state = literal(select, 'state')
  const entry = one(host.g.events.filter(e => eventName(e) === 'State Activated'), 'idle activation')
  assert.equal(host.g.literal(entry, 'State'), state)
  assert.equal(component(host.actor, 'StateSwitcherComponent')['ssc.activeState'], state)
  const start = host.g.next(entry, 'event')
  const actor = findMotion(host, start, state, -1)
  assert(actor !== opening && !has(actor, 'ScenarioComponent'))
  return { actor, state, start }
}

function alarmDraw(host, start, at) {
  const { edge, next, literal, events, nodes } = host.g
  const alarm = next(start)
  assert(alarm.type === 'ScenarioSetAlarmClockNode' && !edge(alarm, 'exit', 'exec', true))
  self(edge(alarm, 'entity', 'entity'))
  const delay = literal(alarm, 'delay', 'float32')
  assert(Number.isFinite(delay) && delay > 0 && at + delay > at)
  const event = one(events.filter(e => eventName(e) === 'Alarm Clock'), 'alarm')
  const branch = next(event, 'event')
  assert.equal(branch.type, 'ScenarioBranchNode')
  const equals = edge(branch, 'condition', 'result')
  call(equals, '==', 'int64')
  const draw = edge(equals, 'a', 'result')
  call(draw, 'Random', 'Random')
  const n = literal(draw, 'n')
  assert(Number.isSafeInteger(n) && n > 0 && n <= 16 && literal(equals, 'b') === n)
  const key = row => one(Object.keys(nodes).filter(k => nodes[k] === row), 'alarm node')
  return { at: at + delay, owner: host.actor.id, entry: key(event), ordinal: 0, node: key(draw), n }
}

function particleStarts(actor, states) {
  const starts = []
  for (const row of actions(actor)) {
    const state = states.find(s => s.state === row['act.stateActivated'])
    if (!state) continue
    const delay = row['act.delay']
    assert(Number.isFinite(delay) && delay >= 0 && (state.at ? delay === 0 : delay < state.duration))
    assert(row['act.delayVariation'] === 0 && row['act.stopAfterNRepeats'] === 1 && row['act.stopWhenEmpty'] === false)
    const path = row['act.entityName'].split('->')
    const root = child(actor, path.shift())
    assert.equal(root.id, state.entity)
    const target = path.reduce(child, root)
    component(target, 'ParticleEffectComponent')
    starts.push({ entity: target.id, at: state.at + delay, repeats: 1 })
  }
  assert(starts.length && new Set(starts.map(s => s.entity)).size === starts.length)
  const targets = states.flatMap(s => descendants(switchChild(actor, s.state)).slice(1))
  assert(targets.every(n => !has(n, 'StateSwitcherComponent') && !has(n, 'MotionComponent')))
  assert.deepEqual(new Set(starts.map(s => s.entity)),
    new Set(targets.filter(n => has(n, 'ParticleEffectComponent')).map(n => n.id)))
  return starts.sort((a, b) => a.at - b.at)
}

function clipFor(doc, actors, actor, clips, support, read) {
  const { json } = doc
  const id = one(actors.children.filter(i => json.nodes[i].name === actor.name), 'rendered branch')
  const file = component(actor, 'MotionComponent')['motion.filepath']
  const clip = one(clips.filter(c => c.name === posix.basename(file)), 'bound clip')
  assert(file.endsWith('.anim') && !posix.isAbsolute(file) && !/[:\\]/.test(file) && !file.split('/').slice(1).includes('..'))
  assert.equal(clip.extras.wotbPreviewDelay, undefined)
  const duration = sourceClock(actor, clip, support, read)
  const { samples, skinId, joints } = bindClip(doc, clip, id, actor)
  assert.equal(new Set(joints).size, joints.length)
  const channels = samples.map(sample => frame => {
    const [index, property, value] = sample(frame)
    return [joints[index], property, value]
  })
  return { id, name: actor.name, file: clip.name, duration, channels, skinId, visible: json.nodes[id].extras.wotbAttachmentVisibility }
}

// The fixture continues the declared idle loop past the unobserved draw.
// Keep the random deadline separate from the actual skeleton loop seam.
function plan(opening, idle, draw) {
  const a = opening.duration, b = idle.duration
  const eps = Math.min(1e-6, a / 4, b / 4)
  const times = new Set([0, a / 2, a + b / 2, a + 1.5 * b])
  for (const at of [a, draw, a + b, a + 2 * b]) {
    times.add(at - eps).add(at).add(at + eps)
  }
  const samples = [...times].sort((x, y) => x - y).map(at => {
    const role = at < a ? 'opening' : 'idle'
    const channels = role === 'opening' ? opening.channels : idle.channels
    const frame = at < a ? at : (at - a) % b
    return { at, role, expected: channels.map(sample => sample(frame)) }
  })
  return { opening: { name: opening.name, duration: a }, idle: { name: idle.name, duration: b }, samples }
}

export function verifyRestPreview(doc, scene, registrations, read) {
  const { json } = doc
  const extras = scene.extras ?? {}
  const proof = extras.wotbRestPreview, support = extras.wotbPreviewSupport
  if (proof === undefined) {
    assert(support?.requiresRestInputs === undefined && !registrations.some(r => r.state === 'battle-rest'),
      'Missing battle-rest proof')
    return
  }
  assert(support?.schema === 1 && support.partial === true && support.actionPartial === true
    && support.requiresRestInputs === true && support.unboundChannels === 0, 'Missing rest input diagnostics')
  const sceneIndex = json.scenes.indexOf(scene)
  assert(sceneIndex >= 0 && registrations.length)
  for (const { part, state } of registrations) {
    const row = part.states?.[state], battle = part.states?.battle
    assert(battle && !Object.hasOwn(battle, 'file') && Number.isSafeInteger(battle.scene)
      && battle.scene >= 0 && json.scenes[battle.scene] && battle.scene !== sceneIndex
      && !json.scenes[battle.scene].extras?.wotbRestPreview, 'Invalid battle-rest registration')
    assert(state === 'battle-rest' && part.source === support.source && row?.partial === true
      && !Object.hasOwn(row, 'file') && row.scene === sceneIndex && !part.hangarOnly, 'Invalid battle-rest registration')
  }
  for (const key of ['wotbAttachmentRelayPeriod', 'wotbAttachmentOnce', 'wotbAttachmentLoopStart', 'wotbAttachmentHideAt',
    'wotbAttachmentParticleLoop', 'wotbPreviewDelay', 'wotbIdlePreview', 'wotbTurretMotion']) {
    assert.equal(extras[key], undefined, 'Conflicting rest preview clock')
  }
  const source = sourceScene(support, read)
  const { host, selector, receivers, branch } = subscriptions(source)
  const entry = activateOpening(host)
  const opening = findMotion(host, entry.start, entry.state, 1)
  assert(!host.g.edge(entry.start, 'exit', 'exec', true))
  const idle = returnToIdle(source, opening, host)
  const ids = [...sceneNodes(json, scene)]
  const byName = name => one(ids.filter(i => json.nodes[i].name === name), 'visible source entity')
  const hostId = byName(host.actor.name)
  const parent = json.nodes[hostId]
  assert(sceneNodes(json, { nodes: [byName(branch.name)] }).has(hostId) && parent.children.length === 2)
  const clips = extras.wotbPreviewAnimations.map(i => json.animations[i])
  assert(clips.length === 2 && clips[0].name !== clips[1].name)
  const first = clipFor(doc, parent, opening, clips, support, read)
  const loop = clipFor(doc, parent, idle.actor, clips, support, read)
  assert.notEqual(first.skinId, loop.skinId)
  assert.equal(extras.wotbAttachmentDuration, Math.max(first.duration, loop.duration))
  const expected = { schema: 1, signal, receivers, observations: entry.observations, selector }
  const schedule = {}
  for (const [role, actor, state, clip, at, repeats] of [
    ['opening', opening, entry.state, first, 0, 1], ['idle', idle.actor, idle.state, loop, first.duration, -1],
  ]) {
    expected[role] = { owner: host.actor.id, state, entity: actor.id, at, repeats, clip: clip.file, duration: clip.duration }
    schedule[clip.file] = [{ at, repeats }]
    assert.deepEqual(clip.visible, [[0, role === 'opening'], [first.duration, role === 'idle']])
  }
  assert.deepEqual(extras.wotbAttachmentMotion, schedule)
  expected.particles = particleStarts(host.actor, [expected.opening, expected.idle])
  expected.nextDraw = alarmDraw(host, idle.start, first.duration)
  assert.deepEqual(proof, expected, 'Rest preview does not match its source')
  verifyRestLayers(json, scene, source, expected.particles, [
    { actor: opening, clip: first }, { actor: idle.actor, clip: loop },
  ])
  return { ...plan(first, loop, expected.nextDraw.at), particles: proof.particles }
}
