import { expect, it } from 'vitest'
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
  return { '#hierarchy': [owner], '#sceneComponents': { '0000': { 'ssc.scripts': {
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
      { owner: 7, custom, at, ordinal, entry: 'repairLeft', commands: [] },
      { owner: 7, at, ordinal, entry: 'ActionComponent/receive/1', commands: [[1, 4, 1]] },
      { owner: 4, custom, at, ordinal, entry: 'ActionComponent/receive/4', commands: [[1, 4, 1]] },
      { owner: 9, at, ordinal, entry: 'ActionComponent/receive/8', commands: [[13, 9, [0, 1, 0]]] },
    )
  }
  return { input, output }
}

it('counts two same-target starts per occurrence and ignores unrelated lifecycle callbacks', () => {
  const { input, output } = receipt()
  expect(verifyReceiverActions(receiverPlan(scene(), spec).source, input, output)).toBe(4)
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
