import assert from 'node:assert/strict'
import { hasIdleAlarm } from '../src/scene/tankViewer/appearance.ts'
import { sourceScene } from './verify-ignored-actions.mjs'
import { sceneNodes } from './verify-scene-assets.mjs'
import { channelAt } from './verify-motion-cues.mjs'
import { one, component, script, graph, call, self, member, sourceClock } from './verify-idle-choice.mjs'
import { switchChild } from './verify-rest-preview.mjs'

function group(root) {
  return [root, ...(root['#hierarchy'] ?? []).flatMap(group)]
}

// Use the original event graph, including the wait on the non-selected path.
export function verifyAlarmGraph(source, proof) {
  const root = one(source['#hierarchy'], 'idle controller')
  const { nodes, events, edge, next, literal } = graph(script(source, root))
  const { idle, branch, owner, draw } = proof
  assert(root.id === owner && Number.isSafeInteger(owner))
  assert.equal(component(root, 'StateSwitcherComponent')['ssc.activeState'], idle.state)
  const actors = { idle: switchChild(root, idle.state), branch: switchChild(root, branch.state) }
  assert.notEqual(actors.idle, actors.branch)
  const all = group(root)
  assert(all.every(row => Number.isSafeInteger(row.id)))
  assert.equal(new Set(all.map(x => x.id)).size, all.length)
  const event = name => one(events.filter(e => e.node['ScenarioEventNode.eventName'] === name), name)
  assert(!events.some(e => e.node['ScenarioEventNode.eventName'] === 'Added'))
  const enter = event('State Activated'), wake = event('Alarm Clock')
  assert(nodes[proof.entry] === enter && nodes[draw.entry] === wake)
  assert.equal(literal(enter, 'State'), idle.state)
  function find(row) {
    call(row, 'FindChildByName')
    self(edge(row, 'entity', 'entity'))
    const name = literal(row, 'name', 'String')
    return one(all.slice(1).filter(e => e.name === name), 'motion target')
  }
  function starts(row, role, repeats) {
    const members = group(actors[role])
    assert(members.length <= 8 && members[0].id === proof[role].entity)
    assert.deepEqual(members.map(e => e.id), proof[role].members)
    for (const actor of members) {
      call(row, 'StartAnimation')
      assert(literal(row, 'repeats') === repeats && find(edge(row, 'entity', 'result')) === actor)
      row = edge(row, 'exit', 'exec', true)
    }
    return row
  }
  const wait = starts(next(enter, 'event'), 'idle', -1)
  assert.equal(wait.type, 'ScenarioSetAlarmClockNode')
  self(edge(wait, 'entity', 'entity'))
  assert(!edge(wait, 'exit', 'exec', true))
  const delay = literal(wait, 'delay', 'float32')
  assert(Number.isFinite(delay) && delay > 0 && delay <= 120)
  const choice = next(wake, 'event')
  assert.equal(choice.type, 'ScenarioBranchNode')
  assert.equal(next(choice, 'false'), wait)
  const test = edge(choice, 'condition', 'result')
  call(test, '==', 'int64')
  const random = edge(test, 'a', 'result')
  call(random, 'Random', 'Random')
  const n = literal(random, 'n')
  assert(Number.isSafeInteger(n) && n >= 1 && n <= 16 && literal(test, 'b') === n)
  assert(nodes[draw.node] === random && draw.owner === owner && draw.ordinal === 0
    && draw.value === n && draw.n === n && draw.at === delay)
  let change = next(choice, 'true')
  if (change.type === 'ScenarioBranchNode') {
    const check = edge(change, 'condition', 'stateSwitcherVisibility')
    member(check, 'stateSwitcherVisibility')
    assert.equal(find(edge(check, 'object', 'result')), actors.idle)
    change = next(change, 'true')
  }
  call(change, 'ActivateState')
  self(edge(change, 'entity', 'entity'))
  assert.equal(literal(change, 'state'), branch.state)
  assert.equal(starts(next(change), 'branch', 1), undefined)

  verifyReturn(all, root, actors, idle, branch)
  return actors
}

function verifyReturn(all, root, actors, idle, branch) {
  const finishes = []
  for (const actor of all) {
    const parts = Object.values(actor.components).filter(c => typeof c === 'object')
    assert.equal(parts.length, actor.components.count)
    if ([...idle.members, ...branch.members].includes(actor.id)) {
      assert(!parts.some(c => c['comp.typename'] === 'ParticleEffectComponent'))
    }
    assert.equal(new Set(parts.map(c => c['comp.typename'])).size, parts.length)
    if (actor !== root) assert(!parts.some(c => ['ScenarioComponent', 'StateSwitcherComponent'].includes(c['comp.typename'])))
    const actions = parts.find(c => c['comp.typename'] === 'ActionComponent')
    if (!actions) continue
    const count = actions['ac.actionCount']
    assert(Number.isSafeInteger(count) && count === Object.keys(actions).length - 2)
    for (let i = 0; i < count; i++) {
      const a = actions[String(i).padStart(4, '0')]
      assert([2, 3, 8, 11].includes(a['act.event']))
      if ([3, 8].includes(a['act.event']) && [...idle.members, ...branch.members].includes(actor.id)) {
        finishes.push({ actor, a })
      }
      if (a['act.event'] === 11 && actor === root) assert(![idle.state, branch.state].includes(a['act.stateActivated']))
    }
  }
  const { actor, a } = one(finishes, 'idle return')
  assert(actor === actors.branch && a['act.type'] === 9 && a['act.entityName'] === root.name
    && a['act.delay'] === 0 && a['act.delayVariation'] === 0 && a['act.switchIndex'] === idle.state)
}

function verifySkins(json, id, actor, clip, desc, support, read, owned) {
  const binding = clip.extras.wotbMotionBinding
  const members = group(actor)
  assert(binding.schema === 2 && binding.owners === members.length && binding.unboundOwners === 0)
  const nodes = sceneNodes(json, { nodes: [id] })
  const skins = new Set([...nodes].map(k => json.nodes[k]).filter(n => n.mesh !== undefined).map(n => n.skin))
  assert.equal(skins.size, members.length)
  assert.equal(binding.skins.length, members.length)
  assert.deepEqual(new Set(binding.skins), skins)
  const joints = new Set()
  for (const [i, person] of members.entries()) {
    assert.equal(sourceClock(person, clip, support, read), desc.duration)
    const skin = json.skins[binding.skins[i]], s = component(person, 'SkeletonComponent')
    assert.equal(s.jointsCount, skin.joints.length)
    assert.deepEqual(skin.extras.wotbJointUids, Object.keys(s.joints).sort().map(k => s.joints[k]['joint.uid']))
    assert(!owned.has(skin) && skin.joints.every(k => nodes.has(k)))
    owned.add(skin)
    assert(clip.channels.some(c => skin.joints.includes(c.target.node)), 'Unanimated timed idle skin')
    for (const j of skin.joints) joints.add(j)
  }
  return joints
}

// Only the two role roots may drive visibility. A hidden ancestor or a
// per-mesh override can suppress a correctly animated role completely.
export function verifyAlarmVisibility(json, scene, marked) {
  const root = json.nodes[one(scene.nodes, 'idle preview root')]
  assert(marked.length === 2 && root.children.length === 2 && root.children.every(k => marked.includes(k)))
  assert(scene.extras?.wotbAttachmentVisibility === undefined && scene.extras?.wotbIdleAlarmRole === undefined,
    'Unexpected timed scene visibility')
  const driven = [...sceneNodes(json, scene)].filter(i => json.nodes[i].extras?.wotbAttachmentVisibility !== undefined)
  assert.deepEqual(new Set(driven), new Set(marked), 'Unexpected timed visibility track')
}

export function verifyIdleAlarm(doc, scene, registrations, read) {
  const { json } = doc, ex = scene.extras ?? {}, plan = ex.wotbIdleAlarm, support = ex.wotbPreviewSupport
  const marked = [...sceneNodes(json, scene)].filter(i => json.nodes[i].extras?.wotbIdleAlarmRole !== undefined)
  if (plan === undefined) {
    assert(!marked.length && support?.requiresIdleAlarmInput === undefined
      && !registrations.some(row => row.state === 'idle-alternate'), 'Missing timed idle proof')
    return []
  }
  assert(plan?.schema === 1 && support?.schema === 1 && support.requiresIdleAlarmInput === true
    && support.actionPartial === true && support.partial === true && support.unboundChannels === 0)
  assert.deepEqual(support.particles, {})
  for (const key of ['wotbAttachmentRelayPeriod', 'wotbAttachmentLoopStart', 'wotbAttachmentOnce',
    'wotbAttachmentHideAt', 'wotbAttachmentParticleLoop', 'wotbPreviewDelay', 'wotbSpeedRates', 'wotbTurretMotion']) {
    assert.equal(ex[key], undefined, 'Conflicting timed idle input')
  }
  assert(registrations.length > 0)
  for (const { part, state } of registrations) {
    assert(state === 'idle-alternate' && part.source === support.source && hasIdleAlarm(part, json.scenes.length)
      && part.states[state].scene === json.scenes.indexOf(scene), 'Invalid timed idle registration')
  }
  const actors = verifyAlarmGraph(sourceScene(support, read), plan)
  verifyAlarmVisibility(json, scene, marked)
  const clips = ex.wotbPreviewAnimations.map(i => json.animations[i])
  assert(clips.length === 2 && new Set(clips.map(c => c.name)).size === 2)
  assert.equal(Object.keys(ex.wotbAttachmentMotion).length, 2)
  const { at } = plan.draw, back = at + plan.branch.duration
  assert(back === plan.returnAt && plan.nextDrawAt === back + at && back > at && plan.nextDrawAt > back)
  const samplers = {}, owned = new Set()
  for (const role of ['idle', 'branch']) {
    const desc = plan[role], actor = actors[role], waiting = role === 'idle'
    const id = one(marked.filter(i => json.nodes[i].extras.wotbIdleAlarmRole === role), role)
    const node = json.nodes[id]
    assert.equal(node.name, actor.name)
    assert.deepEqual(node.extras.wotbAttachmentVisibility, [[0, waiting], [at, !waiting], [back, waiting]])
    assert.deepEqual(ex.wotbAttachmentMotion[desc.clip], waiting
      ? [{ at: 0, repeats: -1 }, { at: back, repeats: -1 }] : [{ at, repeats: 1 }])
    const clip = one(clips.filter(c => c.name === desc.clip), 'timed idle clip')
    const joints = verifySkins(json, id, actor, clip, desc, support, read, owned)
    samplers[role] = clip.channels.map(c => {
      assert(joints.has(c.target.node))
      return channelAt(doc, clip, c)
    })
  }
  return [0, at / 2, at - 1e-6, at, at + 1e-6, (at + back) / 2, back - 1e-6, back, back + 1e-6, plan.nextDrawAt].map(t => {
    const active = t >= at && t < back
    const idleTime = t >= back ? t - back : t
    const frame = active ? t - at : idleTime % plan.idle.duration
    return { at: t, expected: samplers[active ? 'branch' : 'idle'].map(sample => sample(frame)) }
  })
}
