import { expect, it } from 'vitest'
import { verifyHostCallbacks } from './verify-host-callbacks.mjs'

const literal = (type, value) => ({ 'any.type': type, 'any.value': value })
const component = (type, data) => ({ 'comp.typename': type + 'Component', ...data })

function script(extra, delay) {
  const nodes = {}
  function add(key, type, node) {
    nodes[key] = { type: 'Scenario' + type + 'Node', node, connections: {} }
  }
  function wire(local, pinIn, target, pinOut) {
    function connect(name, pinIn, target, pinOut) {
      const links = nodes[name].connections
      links[Object.keys(links).length] = { pinIn, target, pinOut }
    }
    connect(local, pinIn, target, pinOut)
    connect(target, pinOut, local, pinIn)
  }
  function fn(key, name, defaults) {
    add(key, 'Function', { 'scenarioFunctionNode.className': 'Entity', 'scenarioFunctionNode.functionName': name, defaults })
  }
  function member(key, field) {
    add(key, 'GetMember', { 'scenarioGetMemberNode.className': 'Entity', 'scenarioGetMemberNode.fieldName': field })
  }
  add('me', 'SceneInfo', { 'scenarioSceneInfoNode.infoKind': 'GetCurrentEntity' })
  add('custom', 'Event', { 'ScenarioEventNode.eventName': 'Custom', defaults: { 'Event Name': literal('String', 'bang') } })
  add('alarm', 'Event', { 'ScenarioEventNode.eventName': 'Alarm Clock' })
  add('timer', 'SetAlarmClock', { defaults: { delay: literal('float32', delay) } })
  wire('timer', 'entity', 'me', 'entity')
  if (!extra) {
    fn('on', 'ActivateState', { state: literal('int64', 1) })
    fn('off', 'ActivateState', { state: literal('int64', 0) })
    wire('custom', 'event', 'on', 'exec')
    wire('on', 'entity', 'me', 'entity')
    wire('on', 'exit', 'timer', 'exec')
    wire('alarm', 'event', 'off', 'exec')
    wire('off', 'entity', 'me', 'entity')
  } else {
    wire('custom', 'event', 'timer', 'exec')
    member('root', 'parent')
    wire('root', 'object', 'me', 'entity')
    add('choose', 'Branch', {})
    wire('alarm', 'event', 'choose', 'exec')
    fn('subject', 'FindChildByName', { name: literal('String', 'lit') })
    wire('subject', 'entity', 'root', 'parent')
    member('visible', 'stateSwitcherVisibility')
    wire('visible', 'object', 'subject', 'result')
    wire('choose', 'condition', 'visible', 'stateSwitcherVisibility')
    if (extra === 'particle') {
      fn('target', 'FindChildByPath', { path: literal('String', 'flare') })
      fn('act', 'StartParticles', { repeats: literal('int64', 1), 'stop when empty': literal('bool', false) })
    } else {
      fn('target', 'FindChildByName', { name: literal('String', 'controller') })
      fn('act', 'ActivateState', { state: literal('int64', 0) })
    }
    wire('target', 'entity', 'root', 'parent')
    wire('choose', 'true', 'act', 'exec')
    wire('act', 'entity', 'target', 'result')
  }
  return { version: 0, variables: {}, nodes }
}

function fixture(extra = 'particle') {
  const scripts = { main: script(null, 2), extra: script(extra, 1) }
  const sw = component('StateSwitcher', { 'ssc.statesCount': 2, 'ssc.activeState': 0, 'ssc.state0': 'off', 'ssc.state1': 'lit' })
  const main = { name: 'controller', id: 11, components: {
    0: component('Scenario', { 'scenario.scriptId': 'main' }), 1: sw,
  }, '#hierarchy': [{ id: 13, name: 'lit' }, { id: 14, name: 'off' }] }
  const other = { name: 'flare', id: 12, components: {
    0: component('Scenario', { 'scenario.scriptId': 'extra' }), 1: component('ParticleEffect'),
  } }
  const scene = { '#sceneComponents': { 0: { 'ssc.scripts': scripts } }, '#hierarchy': [main, other] }
  const input = { host: { owner: 11, additionalOwners: [12], signals: ['bang'] }, until: 5, events: [] }
  const output = { status: 'ok', events: [] }
  const callback = (owner, at, ...commands) => ({ owner, at, commands, entry: 'alarm' })
  function fire(at) {
    for (const owner of [11, 12]) {
      const event = { owner, custom: 'bang', at }
      input.events.push(event)
      output.events.push({ ...event, entry: 'custom', commands: owner === 11 ? [[8, 11, 1]] : [] })
    }
  }
  fire(1)
  const effect = callback(12, 2, extra === 'particle' ? [1, 12, 1] : [8, 11, 0])
  const clear = callback(11, 3, [8, 11, 0])
  output.events.push(effect, clear)
  return { input, output, scene, sw, scripts, main, other, effect, clear, callback, fire,
    run: () => verifyHostCallbacks(scene, input, output) }
}

it('reconstructs both switch resets and delayed particles without mutating scene or trace', () => {
  for (const mode of ['reset', 'particle']) {
    const f = fixture(mode)
    const previous = JSON.stringify([f.scene, f.output])
    expect(f.run()).toEqual({ alarms: 1, commands: 1 })
    expect(JSON.stringify([f.scene, f.output])).toBe(previous)
  }
})

it('preserves simultaneous deliveries and evaluates overlapping timers at their deadlines', () => {
  const f = fixture()
  f.output.events.splice(2)
  f.fire(1)
  f.fire(2)
  // The first two timers hide the branch before the third listener
  // checks it at t=3. The empty callback must still be present.
  f.output.events.push(f.effect, f.effect, f.clear, f.clear, f.callback(12, 3), f.callback(11, 4, [8, 11, 0]))
  expect(f.run()).toEqual({ alarms: 3, commands: 2 })
  f.output.events[10].commands = [[1, 12, 1]]
  expect(f.run).toThrow()
})

it('uses the original visibility state even when a different output history appears consistent', () => {
  const f = fixture()
  f.scripts.main.nodes.on.node.defaults.state['any.value'] = 0
  expect(f.run).toThrow()
  f.output.events[0].commands[0][2] = 0
  expect(f.run).toThrow()
  f.effect.commands = []
  expect(f.run()).toEqual({ alarms: 1, commands: 0 })
})

it('accepts exact end deadlines and excludes future alarms', () => {
  const f = fixture()
  f.input.until = 2
  f.output.events.pop()
  expect(f.run()).toEqual({ alarms: 1, commands: 1 })
  f.input.until -= 1e-6
  expect(f.run).toThrow()
  f.output.events.pop()
  expect(f.run()).toEqual({ alarms: 0, commands: 0 })
})

it('leaves pure component actions to the action slot verifier', () => {
  const f = fixture()
  f.main.components[2] = component('Action')
  f.other.components = { 0: component('Action') }
  f.output.events.splice(2)
  f.output.events[1].entry = 'ActionComponent/receive/0'
  expect(f.run()).toEqual({ alarms: 0, commands: 0 })
  f.output.events.push(f.effect)
  expect(f.run).toThrow()
})

it('allows only a bound motion completion at the exact active deadline for mixed delivery', () => {
  const f = fixture()
  f.other.components = { 0: component('Action') }
  f.main.components[2] = component('Motion')
  f.scripts.main.nodes.end = { type: 'ScenarioEventNode', node: { 'ScenarioEventNode.eventName': 'Motion Sequence Stop' } }
  f.output.motionClocks = [[11, 2, 1, false]]
  f.output.events.splice(2)
  f.output.events[0].commands.push([6, 11, 1])
  f.output.events[1].entry = 'ActionComponent/receive/0'
  const finish = { owner: 11, at: 3, entry: 'end', commands: [[8, 11, 0]] }
  f.output.events.push(finish)
  expect(f.run()).toEqual({ alarms: 0, commands: 0 })
  for (const edit of [{ at: 2.9 }, { entry: 'custom' }, { owner: 12 }, { commands: [[1, 12, 1]] }]) {
    f.output.events[2] = { ...finish, ...edit }
    expect(f.run).toThrow()
  }
  f.output.events.splice(2, 1, finish, finish)
  expect(f.run).toThrow()
})

it.each([
  ['missing timer', f => f.output.events.splice(2, 1)],
  ['extra timer', f => f.output.events.push(f.effect)],
  ['late alarm', f => { f.effect.at += .01 }],
  ['wrong listener', f => { f.effect.owner = 11 }],
  ['forged alarm entry', f => { f.effect.entry = 'other' }],
  ['wrong custom input', f => { f.output.events[1].custom = 'fake' }],
  ['wrong primary write', f => { f.output.events[0].commands[0][2] = 0 }],
  ['incomplete delivery', f => f.input.events.pop()],
  ['wrong target', f => { f.effect.commands[0][1] = 11 }],
  ['injected repeat', f => { f.effect.commands[0][2] = 3 }],
  ['unmarked empty callback', f => { f.effect.commands = [] }],
  ['duplicate entity', f => f.scene['#hierarchy'].push({ id: 13, name: 'other' })],
  ['swapped states', f => { f.sw['ssc.state1'] = 'off' }],
  ['missing default', f => { delete f.sw['ssc.activeState'] }],
  ['unsupported trigger', f => { f.scripts.extra.nodes.custom.node.defaults['Event Name']['any.value'] = 'gone' }],
  ['non-self clock', f => { f.scripts.extra.nodes.me.node['scenarioSceneInfoNode.infoKind'] = 'GetCurrentScene' }],
  ['dynamic delay', f => { f.scripts.extra.nodes.timer.node.defaults.delay['any.value'] = 'String' }],
  ['shifted source delay', f => { f.scripts.extra.nodes.timer.node.defaults.delay['any.value'] = 2 }],
  ['wrong remote pin', f => { f.scripts.extra.nodes.choose.connections[1].pinOut = 'parent' }],
  ['missing reciprocal', f => { delete f.scripts.extra.nodes.visible.connections[1] }],
  ['unsupported function class', f => { f.scripts.extra.nodes.act.node['scenarioFunctionNode.className'] = 'Other' }],
  ['ambiguous target', f => f.scene['#hierarchy'].push({ id: 98, name: 'flare' })],
  ['wrong target path', f => { f.scripts.extra.nodes.target.node.defaults.path['any.value'] = 'lit' }],
  ['missing particle component', f => { delete f.other.components[1] }],
  ['missing source script', f => { delete f.scripts.extra }],
])('rejects invalid callback history or evidence: %s', (_, corrupt) => {
  const f = fixture()
  corrupt(f)
  expect(f.run).toThrow()
})
