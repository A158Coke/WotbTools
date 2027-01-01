import { expect, it } from 'vitest'
import { compareScenario, verifyJointProjection } from './verify-scenario-batch.mjs'
import { verifyHostCallbacks } from './verify-host-callbacks.mjs'
import { createScenarioTrace } from '../src/scene/playback/scenarioTrace.ts'
import { planHosts, receiverPlan, verifyReceiverActions } from './verify-host-receivers.mjs'

const script = name => ({ type: 'ScenarioEventNode', node: {
  'ScenarioEventNode.eventName': 'Custom', defaults: { 'Event Name': { 'any.type': 'String', 'any.value': name } },
} })
const action = (name, path) => ({
  'act.event': 2, 'act.type': 1, 'act.userEventId': name, 'act.entityName': path,
  'act.delay': 0, 'act.delayVariation': 0, 'act.stopAfterNRepeats': 1,
})
function actions(path) {
  return { 'comp.typename': 'ActionComponent', 'ac.actionCount': 3,
    '0000': { 'act.event': 1, 'act.type': 1 },
    '0001': action('left', path), '0002': action('right', path) }
}
function scene() {
  const self = { id: 4, name: 'flame', components: {
    '0000': { 'comp.typename': 'ParticleEffectComponent' }, '0001': actions('*** Self ***') } }
  const owner = { id: 7, name: 'book', components: {
    '0000': { 'comp.typename': 'ScenarioComponent', 'scenario.scriptId': 'x' }, '0001': actions('flame') },
  '#hierarchy': [self] }
  const fade = { id: 9, name: 'glow', components: {
    '0000': { 'comp.typename': 'ActionComponent', 'ac.actionCount': 1,
      '0000': { 'act.event': 4, 'act.type': 13, 'act.entityName': '*** Self ***', 'act.delay': 0, 'act.delayVariation': 0 } },
    '0001': { 'comp.typename': 'FadeInComponent', 'fadeIn.startDelay': 0, 'fadeIn.duration': 1, 'fadeIn.initialAlpha': 0 },
    '0002': { 'comp.typename': 'MotionComponent' },
  } }
  return { '#hierarchy': [owner, fade], '#sceneComponents': { '0000': { 'ssc.scripts': {
    x: { nodes: { repairLeft: script('left'), repairRight: script('right') } },
  } } } }
}
const spec = { file: 'scene', owner: 7, additionalOwners: [4], isolatedOwners: [7, 4], signals: ['left', 'right'] }

it('preserves the original individual probes and separately registers the explicit joint order', () => {
  const { trials } = planHosts([spec], scene)
  expect(trials).toEqual([
    { file: 'scene', signals: spec.signals, owner: 7 },
    { file: 'scene', signals: spec.signals, owner: 4 },
    { file: 'scene', signals: spec.signals, owner: 7, additionalOwners: [4], joint: true },
  ])
  const { trials: reverse } = receiverPlan(scene(), { ...spec, owner: 4, additionalOwners: [7] })
  expect(reverse.at(-1)).toMatchObject({ owner: 4, additionalOwners: [7] })
  expect(() => planHosts([spec, spec], scene)).toThrow(/Duplicate/)
})

it('rejects omitted or foreign receivers even before checking whether a replay has any matching events', () => {
  for (const change of [{ owner: 8 }, { additionalOwners: undefined, isolatedOwners: undefined },
    { additionalOwners: [4, 7] }, { additionalOwners: [9] }, { isolatedOwners: [8] },
    { isolatedOwners: [7, 7] }, { signals: ['left', 'absent'] }]) {
    expect(() => receiverPlan(scene(), { ...spec, ...change })).toThrow()
  }
  const raw = scene()
  raw['#hierarchy'][0]['#hierarchy'][0].components['0001']['0002']['act.userEventId'] = 'other'
  expect(() => receiverPlan(raw, spec)).toThrow(/Receiver mismatch/)
})

function receipt() {
  const input = { events: [] }, output = { events: [] }
  for (const ordinal of [0, 1]) {
    const at = 5, custom = 'left'
    input.events.push({ owner: 7, custom, at }, { owner: 4, custom, at })
    output.events.push(
      { owner: 7, custom, at, ordinal, entry: 'repairLeft', commands: [[6, 9, 1]] },
      { owner: 7, at, ordinal, entry: 'ActionComponent/receive/1', commands: [[1, 4, 1]] },
      { owner: 4, custom, at, ordinal, entry: 'ActionComponent/receive/4', commands: [[1, 4, 1]] },
      { owner: 9, at, ordinal, entry: 'ActionComponent/receive/6', commands: [[13, 9, [0, 1, 0]]] },
    )
  }
  return { input, output }
}

function jointAudit(mutate) {
  const { input, output } = receipt()
  const raw = scene()
  const sceneSha256 = 'a'.repeat(64), effectsSha256 = 'b'.repeat(64)
  input.until = 8
  input.host = { owner: 7, additionalOwners: [4], signals: spec.signals, vehicle: 1, replaySha256: 'c'.repeat(64), effectsSha256 }
  Object.assign(output, { schema: 1, status: 'ok', used: 0, until: input.until, host: input.host,
    sceneSha256, effectsSha256, blocked: [], unused: [], motionClocks: [[9, 1, 1, false]] })
  mutate?.(output.events)
  for (const row of output.events) row.draws = []
  compareScenario(output, sceneSha256, createScenarioTrace, input)
  const starts = verifyReceiverActions(receiverPlan(raw, spec).source, input, output)
  return { starts, ...verifyHostCallbacks(raw, input, output) }
}

it('counts two same-target starts per occurrence and accepts verified lifecycle callbacks', () => {
  expect(jointAudit()).toEqual({ starts: 4, alarms: 0, commands: 0 })
})

it.each([
  ['unknown receipt on a registered owner', 7, '999'],
  ['unknown receipt on a foreign owner', 70, '900'],
  ['registered lifecycle on a wrong owner', 7, '6'],
  ['misused Added on a registered owner', 4, '3'],
  ['unrequested signal on a registered owner', 4, '5'],
  ['unregistered delayed receipt', 7, '1/0'],
])('rejects an injected %s through the joint audit', (_, owner, token) => {
  expect(() => jointAudit(rows => {
    rows.splice(3, 0, { owner, at: 5, ordinal: 0, entry: 'ActionComponent/receive/' + token, commands: [[1, 4, 1]] })
  })).toThrow(/receipt|delivery|lifecycle/i)
})

it.each([
  ['extra command on a real Custom entry', rows => rows[0].commands.push([1, 4, 1])],
  ['extra callback on the primary', rows => rows.splice(3, 0, {
    owner: 7, at: 5, ordinal: 0, entry: 'nonexistentScenarioEntry', commands: [[1, 4, 1]],
  })],
  ['unregistered foreign callback', rows => rows.push({
    owner: 999, at: 6, ordinal: 0, entry: 'nonexistent-alarm', commands: [[1, 4, 1]],
  })],
  ['invented callback without commands', rows => rows.push({
    owner: 7, at: 6, ordinal: 0, entry: 'invented', commands: [],
  })],
  ['unmarked Custom entry', rows => rows.push({
    owner: 7, at: 6, ordinal: 2, entry: 'repairLeft', commands: [],
  })],
  ['invented end action', rows => rows.push({
    owner: 9, at: 6, ordinal: 0, entry: 'ActionComponent/0001', commands: [[8, 7, 0]],
  })],
])('rejects %s in a mixed Scenario and action delivery', (_, inject) => {
  expect(() => jointAudit(inject)).toThrow()
})

it('rejects registered lifecycle receipts at the wrong time or beyond the number of starts', () => {
  expect(() => jointAudit(rows => { rows.at(-1).at = 6 })).toThrow(/lifecycle cause/)
  expect(() => jointAudit(rows => rows.push({ ...rows.at(-1), ordinal: 2 }))).toThrow(/lifecycle cause/)
})

it('rejects a forged particle start in place of a real lifecycle fade', () => {
  expect(() => jointAudit(rows => { rows[3].commands = [[1, 4, 1]] })).toThrow(/lifecycle/i)
})

it('compares the full mixed history with each independent delivery', () => {
  const { input, output } = receipt()
  input.host = spec
  const isolated = new Map([7, 4].map(id => [id, {
    status: 'ok', events: structuredClone(output.events.filter(row => id === 7 ? row.owner !== 4 : row.owner === 4)),
  }]))
  verifyJointProjection(input, output, isolated)
  const baseline = structuredClone(output)
  output.events[0].commands.push([6, 9, 1])
  expect(() => verifyJointProjection(input, output, isolated)).toThrow()
  baseline.events.splice(3, 1)
  expect(() => verifyJointProjection(input, baseline, isolated)).toThrow()
  isolated.delete(4)
  expect(() => verifyJointProjection(input, receipt().output, isolated)).toThrow()
})

it('checks slot identity, source paths, message order and exact owner even if the final state is unchanged', () => {
  for (const mutate of [
    rows => rows.splice(1, 1),
    rows => rows.splice(2, 1),
    rows => { rows[1].entry = 'ActionComponent/receive/4' },
    rows => { rows[1].entry = 'ActionComponent/receive/2' },
    rows => { rows[1].commands[0][1] = 7 },
    rows => { rows[1].commands[0][2] = 0 },
    rows => { rows[2].owner = 7 },
    rows => { rows[2].at += .1 },
    rows => { rows[4].ordinal = 0 },
    rows => { rows[0].entry = 'repairRight' },
    rows => rows.push({ ...rows[1], ordinal: 2 }),
  ]) {
    const { input, output } = receipt()
    mutate(output.events)
    expect(() => verifyReceiverActions(receiverPlan(scene(), spec).source, input, output)).toThrow()
  }
  for (const mutate of [
    owner => { owner.components['0001']['0001']['act.delay'] = 1 },
    owner => { owner.components['0001']['0001']['act.entityName'] = 'elsewhere' },
    owner => owner['#hierarchy'].push({ ...owner['#hierarchy'][0], id: 33, components: {} }),
    owner => { delete owner['#hierarchy'][0].components['0000'] },
  ]) {
    const raw = scene()
    mutate(raw['#hierarchy'][0])
    const { input, output } = receipt()
    expect(() => verifyReceiverActions(receiverPlan(raw, spec).source, input, output)).toThrow()
  }
})
