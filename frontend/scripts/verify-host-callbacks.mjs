import assert from 'node:assert/strict'
import { indexScene } from './verify-scenario-lookups.mjs'
import { component } from './verify-host-receivers.mjs'

function unique(items, label) {
  assert.equal(items.length, 1, 'Expected one ' + label)
  return items[0]
}

function sceneIndex(scene) {
  const { entities, parents, scripts } = indexScene(scene)
  const switches = new Map()
  for (const node of entities.values()) {
    const sw = component(node, 'StateSwitcherComponent')
    if (!sw) continue
    const children = node['#hierarchy'] ?? []
    const names = children.map((_, i) => sw['ssc.state' + i])
    const active = sw['ssc.activeState']
    assert(names.length && names.length === sw['ssc.statesCount'] && names.every(n => typeof n === 'string' && n)
      && names.length === new Set(names).size && Number.isSafeInteger(active) && active >= -1 && active < names.length,
      'Invalid source switch')
    assert.deepEqual(new Set(names), new Set(children.map(c => c.name)), 'Switch children do not match source')
    switches.set(node, { names, active })
  }
  function visible(node) {
    for (let child = node; parents.has(child); child = parents.get(child)) {
      const sw = switches.get(parents.get(child))
      if (sw && sw.names[sw.active] !== child.name) return false
    }
    return true
  }
  return { entities, parents, scripts, switches, visible }
}

// Only the paths with a known, deterministic source are supported here.
// SC2 stores a local pin and its peer on both ends of every connection.
const ports = {
  ScenarioEventNode: { event: '+exec' },
  ScenarioBranchNode: { exec: '-exec', condition: '-bool', true: '+exec', false: '+exec' },
  ScenarioSetAlarmClockNode: { exec: '-exec', entity: '-entity' },
  ScenarioSceneInfoNode: { entity: '+entity' },
  ScenarioGetVarNode: { value: '+int' },
  ScenarioSetVarNode: { exec: '-exec', exit: '+exec' },
  'member.parent': { object: '-entity', parent: '+entity' },
  'member.stateSwitcherVisibility': { object: '-entity', stateSwitcherVisibility: '+bool' },
  'Entity.FindChildByName': { entity: '-entity', result: '+entity' },
  'Entity.FindChildByPath': { entity: '-entity', result: '+entity' },
  'Entity.ActivateState': { exec: '-exec', exit: '+exec', entity: '-entity', state: '-int' },
  'Entity.StartAnimation': { exec: '-exec', exit: '+exec', entity: '-entity' },
  'Entity.StartParticles': { exec: '-exec', entity: '-entity', exit: '+exec' },
  'bool.Not': { a: '-bool', result: '+bool' },
  'bool.Or': { a: '-bool', b: '-bool', result: '+bool' },
  'bool.And': { a: '-bool', b: '-bool', result: '+bool' },
}

function kind({ type, node }) {
  if (type === 'ScenarioFunctionNode') return node['scenarioFunctionNode.className'] + '.' + node['scenarioFunctionNode.functionName']
  if (type === 'ScenarioGetMemberNode') {
    assert.equal(node['scenarioGetMemberNode.className'], 'Entity')
    return 'member.' + node['scenarioGetMemberNode.fieldName']
  }
  if (type === 'ScenarioSceneInfoNode') assert.equal(node['scenarioSceneInfoNode.infoKind'], 'GetCurrentEntity')
  assert(Object.hasOwn(ports, type) && type.startsWith('Scenario'), 'Unsupported host node ' + type)
  return type
}

function program(script) {
  const nodes = new Map()
  for (const [key, row] of Object.entries(script.nodes)) {
    const type = kind(row)
    assert(Object.hasOwn(ports, type), 'Unsupported host function ' + type)
    nodes.set(key, { key, type, data: row.node, wires: Object.values(row.connections), links: new Map() })
  }
  for (const node of nodes.values()) {
    for (const { pinIn, pinOut, target } of node.wires) {
      const other = nodes.get(target)
      const pin = ports[node.type][pinIn]
      assert(other && node !== other && typeof pin === 'string'
        && ports[other.type][pinOut] === (pin[0] === '+' ? '-' : '+') + pin.slice(1), 'Invalid host pin')
      unique(other.wires.filter(e => e.target === node.key && e.pinIn === pinOut && e.pinOut === pinIn), 'reciprocal wire')
      if (pin !== '-exec' && (pin[0] === '-' || pin === '+exec')) {
        assert(!node.links.has(pinIn), 'Ambiguous host pin')
        node.links.set(pinIn, other)
      }
    }
  }
  return [...nodes.values()].filter(n => n.type === 'ScenarioEventNode')
}

function literal(row, key, type) {
  const raw = row.data.defaults?.[key]
  assert(raw?.['any.type'] === type && !row.links.has(key), 'Expected literal ' + key)
  const value = raw['any.value']
  if (type === 'String') assert(typeof value === 'string' && value)
  else if (type === 'int64') assert(Number.isSafeInteger(value))
  else if (type === 'float32') assert(Number.isFinite(value) && Math.fround(value) === value)
  else assert(type === 'bool' && typeof value === 'boolean')
  return value
}

function listener(world, id, signals, extra) {
  const actor = world.entities.get(id)
  assert(actor, 'Missing host listener')
  const binding = component(actor, 'ScenarioComponent')
  if (!binding) {
    assert(component(actor, 'ActionComponent'), 'Unbound host listener')
    return
  }
  const script = world.scripts.get(binding['scenario.scriptId'])
  assert(script && !component(actor, 'ActionComponent'), 'Missing or mixed host program')
  const variables = new Map(), custom = new Map(), alarms = []
  for (const [name, initial] of Object.entries(script.variables ?? {})) {
    assert(initial['any.type'] === 'int64' && Number.isSafeInteger(initial['any.value']))
    variables.set(name, initial['any.value'])
  }
  for (const row of program(script)) {
    const name = row.data['ScenarioEventNode.eventName']
    if (name === 'Custom') {
      const key = literal(row, 'Event Name', 'String')
      assert(!custom.has(key), 'Ambiguous host event')
      custom.set(key, row)
    } else if (name === 'Alarm Clock') {
      assert(!Object.keys(row.data.defaults ?? {}).length, 'Unsupported alarm discriminator')
      alarms.push(row)
    } else assert(name === 'Added' && !extra, 'Unverified host callback')
  }
  for (const name of signals) {
    assert(custom.has(name), 'Missing Custom receiver')
    if (extra) assert.equal(custom.get(name).links.get('event')?.type, 'ScenarioSetAlarmClockNode')
  }

  // A visibility read can have several matching descendants if every
  // result agrees. A command or a parent lookup needs a unique target.
  function resolve(row, depth = 0) {
    assert(row && depth < 64, 'Missing or cyclic entity input')
    if (row.type === 'ScenarioSceneInfoNode') return [actor]
    if (row.type === 'member.parent') {
      const parent = world.parents.get(unique(resolve(row.links.get('object'), depth + 1), 'parent subject'))
      assert(parent, 'Missing source parent')
      return [parent]
    }
    const recursive = row.type === 'Entity.FindChildByName'
    assert(recursive || row.type === 'Entity.FindChildByPath', 'Invalid entity source')
    const name = literal(row, recursive ? 'name' : 'path', 'String')
    const root = unique(resolve(row.links.get('entity'), depth + 1), 'lookup root')
    const scope = [...(root['#hierarchy'] ?? [])]
    if (recursive) for (const child of scope) scope.push(...(child['#hierarchy'] ?? []))
    const matches = scope.filter(node => node.name === name)
    assert(matches.length, 'Missing host target')
    return matches
  }

  function condition(row, memo = new Map()) {
    assert(row && memo.get(row) !== null, 'Missing or cyclic condition')
    if (memo.has(row)) return memo.get(row)
    memo.set(row, null)
    let value
    if (row.type === 'member.stateSwitcherVisibility') {
      const values = new Set(resolve(row.links.get('object')).map(world.visible))
      value = unique([...values], 'unambiguous visibility')
    } else {
      const a = condition(row.links.get('a'), memo)
      if (row.type === 'bool.Not') value = !a
      else {
        const b = condition(row.links.get('b'), memo)
        assert(row.type === 'bool.Or' || row.type === 'bool.And')
        value = row.type === 'bool.Or' ? a || b : a && b
      }
    }
    memo.set(row, value)
    return value
  }

  function dispatch(entry, at, isAlarm) {
    const commands = [], ignored = [], path = new Set()
    let row = entry.links.get('event'), deadline
    assert(row, 'Unconnected host event')
    while (row) {
      assert(!path.has(row), 'Cyclic execution path')
      path.add(row)
      if (row.type === 'ScenarioBranchNode') {
        row = row.links.get(String(condition(row.links.get('condition'))))
        continue
      }
      if (row.type === 'ScenarioSetVarNode') {
        const name = row.data['scenarioSetVarNode.varPath']
        assert(!extra && !isAlarm && variables.has(name), 'Unsupported callback variable')
        variables.set(name, literal(row, 'set', 'int64'))
      } else if (row.type === 'ScenarioSetAlarmClockNode') {
        const delay = literal(row, 'delay', 'float32')
        assert(!isAlarm && row.links.get('entity')?.type === 'ScenarioSceneInfoNode'
          && delay > 0 && Number.isFinite(at + delay) && at + delay > at && alarms.length, 'Invalid self alarm')
        deadline = at + delay
      } else {
        const target = unique(resolve(row.links.get('entity')), 'command target')
        assert(world.entities.get(target.id) === target, 'Command targets scene container')
        if (row.type === 'Entity.ActivateState') {
          const variable = row.links.get('state')
          if (variable) assert.equal(variable.type, 'ScenarioGetVarNode')
          const value = variable ? variables.get(variable.data['scenarioGetVarNode.varPath']) : literal(row, 'state', 'int64')
          const sw = world.switches.get(target)
          assert(Number.isSafeInteger(value) && value >= -1 && (sw ? value < sw.names.length : !extra && target === actor),
            'Invalid switch command')
          if (sw) commands.push([8, target.id, value])
          else ignored.push({ kind: 'ActivateState', target: target.id, reason: 'no switch' })
        } else {
          const animation = row.type === 'Entity.StartAnimation'
          assert(animation ? !extra && !isAlarm : row.type === 'Entity.StartParticles' && extra && isAlarm)
          assert(component(target, animation ? 'MotionComponent' : 'ParticleEffectComponent'), 'Missing command component')
          if (!animation) assert.equal(literal(row, 'stop when empty', 'bool'), false)
          assert.equal(literal(row, 'repeats', 'int64'), 1)
          commands.push([animation ? 6 : 1, target.id, 1])
        }
      }
      row = row.links.get('exit')
    }
    return { commands, ignored, deadline }
  }
  return { custom, alarms, dispatch, extra }
}

// In a mixed delivery the pure action receivers can only add the
// particle starts already checked against their own source slots. The
// remaining commands must come from actual script or motion entries.
function verifyMixedHistory(world, input, output) {
  const clocks = new Map((output.motionClocks ?? []).map(([id, duration, rate]) => [id, { duration, rate }]))
  const stops = new Map()
  for (const row of output.events) {
    const actor = world.entities.get(row.owner)
    assert(actor, 'Missing callback owner')
    if (row.entry.startsWith('ActionComponent/receive/')) continue
    const binding = component(actor, 'ScenarioComponent')
    const script = binding && world.scripts.get(binding['scenario.scriptId'])
    const entry = script?.nodes?.[row.entry]
    if (row.custom !== undefined) {
      assert(row.owner === input.host.owner && entry?.type === 'ScenarioEventNode'
        && entry.node['ScenarioEventNode.eventName'] === 'Custom'
        && entry.node.defaults?.['Event Name']?.['any.value'] === row.custom, 'Unbound Custom script')
    } else {
      assert(stops.get(row.owner) === row.at, 'Unexpected motion callback time')
      stops.delete(row.owner)
      if (row.entry.startsWith('ActionComponent/')) {
        const slot = row.entry.slice('ActionComponent/'.length)
        const action = component(actor, 'ActionComponent')?.[slot]
        assert(/^\d{4,}$/.test(slot) && [3, 8].includes(action?.['act.event'])
          && [8, 9].includes(action['act.type']) && action['act.delay'] === 0
          && action['act.delayVariation'] === 0, 'Unbound motion end action')
        const target = unique([...world.entities.values()].filter(n => n.name === action['act.entityName']), 'end target')
        assert.deepEqual(row.commands, [[8, target.id, action['act.switchIndex']]], 'Wrong motion end action')
      } else {
        assert(entry?.type === 'ScenarioEventNode' && ['Motion Fragment Stop', 'Motion Sequence Stop']
          .includes(entry.node['ScenarioEventNode.eventName']), 'Unbound motion callback')
      }
    }
    assert(!row.draws?.length && !row.ignored?.length, 'Unverified mixed callback input')
    for (const [kind, id, value] of row.commands) {
      if (kind === 8) {
        const sw = world.switches.get(world.entities.get(id))
        assert(sw && Number.isSafeInteger(value) && value >= -1 && value < sw.names.length, 'Invalid script switch')
        continue
      }
      assert((kind === 6 || kind === 7) && component(world.entities.get(id), 'MotionComponent'),
        'Unverified script command in action delivery')
      stops.delete(id)
      if (kind === 6 && value === 1) {
        const clock = clocks.get(id)
        assert(clock && clock.duration > 0 && clock.rate > 0, 'Missing callback clock')
        stops.set(id, row.at + clock.duration / clock.rate)
      }
    }
  }
}

export function verifyHostCallbacks(scene, input, output) {
  const { events, until, host: { owner, additionalOwners, signals } } = input
  const ids = [owner, ...additionalOwners]
  assert(output.status === 'ok' && Array.isArray(output.events) && !output.blocked?.length)
  assert(ids.length > 1 && ids.length <= 32 && ids.every(Number.isSafeInteger) && new Set(ids).size === ids.length)
  assert(Array.isArray(signals) && signals.length && new Set(signals).size === signals.length)
  assert(Array.isArray(events) && events.length && events.length <= 8192 && !(events.length % ids.length)
    && Number.isFinite(until) && until >= 0)
  const world = sceneIndex(scene)
  const count = { alarms: 0, commands: 0 }
  // ActionComponent delivery has a separate source-slot check.
  const extra = additionalOwners.map(id => listener(world, id, signals, true))
  if (extra.every(l => !l)) {
    verifyMixedHistory(world, input, output)
    return count
  }
  const listeners = [listener(world, owner, signals, false), ...extra]
  assert(listeners.every(Boolean), 'Mixed host callbacks')
  const pending = events.map(({ owner, at, custom }, i) => {
    const slot = i % ids.length
    assert(owner === ids[slot] && signals.includes(custom) && Number.isFinite(at) && at >= 0 && at <= until
      && (!i || events[i - 1].at <= at) && (!slot || (events[i - 1].at === at && events[i - 1].custom === custom)),
      'Invalid host delivery')
    const receiver = listeners[slot]
    return { owner, at, custom, receiver, entries: [receiver.custom.get(custom)] }
  })
  let cursor = 0
  for (let i = 0; i < pending.length; ++i) {
    const { owner, at, custom, receiver, entries } = pending[i]
    const writes = new Map()
    for (const entry of entries) {
      const { commands, ignored, deadline } = receiver.dispatch(entry, at, custom === undefined)
      const actual = output.events[cursor++]
      assert(actual && actual.owner === owner && actual.at === at && actual.custom === custom && actual.entry === entry.key,
        'Missing or misordered Scenario callback')
      assert.deepEqual(actual.commands, commands, 'Wrong Scenario callback commands')
      assert.deepEqual(actual.ignored ?? [], ignored, 'Wrong ignored commands')
      assert(!actual.draws?.length, 'Unsupported random host input')
      if (receiver.extra && custom === undefined) {
        count.alarms++
        count.commands += commands.length
      }
      for (const [kind, id, value] of commands) if (kind === 8) {
        assert(!writes.has(id), 'Conflicting switch writes')
        writes.set(id, value)
      }
      if (deadline !== undefined && deadline <= until) {
        // External signals are queued first. Insert each alarm after
        // all equal-time entries, including earlier alarms.
        let lo = i + 1, hi = pending.length
        while (lo < hi) {
          const mid = (lo + hi) >>> 1
          if (pending[mid].at <= deadline) lo = mid + 1
          else hi = mid
        }
        pending.splice(lo, 0, { at: deadline, owner, receiver, entries: receiver.alarms })
      }
    }
    for (const [id, value] of writes) world.switches.get(world.entities.get(id)).active = value
  }
  assert.equal(cursor, output.events.length, 'Extra Scenario callbacks')
  return count
}
