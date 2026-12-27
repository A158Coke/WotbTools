import { expect, it } from 'vitest'
import { verifyIgnoredActions } from './verify-ignored-actions.mjs'

function fixture() {
  const action = { owner: 7, key: '0000', target: 'gone', reason: 'missingParticleTarget', kind: 1, event: 'Added' }
  const proof = { source: '~res:/model.sc2', ignoredActions: [action], rawPending: [''] }
  const command = { 'act.type': 1, 'act.event': 1, 'act.entityName': action.target, 'act.delay': 0,
    'act.delayVariation': 0, 'act.stopAfterNRepeats': -1, 'act.stopWhenEmpty': false,
    'act.userEventId': '', 'act.eventToTrigger': '' }
  const owner = { id: 7, name: 'owner', '##name': 'Entity',
    components: { count: 1, a: { 'comp.typename': 'ActionComponent', 'ac.actionCount': 1, '0000': command } } }
  const root = { id: 1, name: 'root', '##name': 'Entity', components: { count: 0 }, '#hierarchy': [owner] }
  const index = { scenes: { 'model.sc2.dvpl': { sceneData: 'scenes/model.sc2.json' } } }
  const files = { 'effects/index.json': index,
    'effects/scenes/model.sc2.json': { '#sceneComponents': { count: 0 }, '#hierarchy': [root] } }
  return { proof, action, command, root, owner, index, read: path => JSON.stringify(files[path]) }
}

it('verifies missing particle names against the original owner and the declared action slot', () => {
  const { proof, action, read } = fixture()
  expect(verifyIgnoredActions(proof, read)).toEqual([action])
  expect(verifyIgnoredActions({}, () => { throw new Error('legacy') })).toEqual([])
  for (const corrupt of [
    ({ root }) => { root.name = 'Gone' },
    ({ root }) => { root['#hierarchy'].push({ ...root['#hierarchy'][0] }) },
    ({ command }) => { command['act.delayVariation'] = .1 },
    ({ action }) => { action.owner = 1 },
    ({ action }) => { action.target = '../gone' },
    ({ action }) => { action.key = '0001' },
    ({ action }) => { action.kind = 6 },
    ({ proof }) => { proof.rawPending = [] },
    ({ proof }) => { delete proof.ignoredActions },
    ({ index }) => { index.scenes['model.sc2.dvpl'].sceneData = 'scenes/other.sc2.json' },
  ]) {
    const sample = fixture()
    corrupt(sample)
    expect(() => verifyIgnoredActions(sample.proof, sample.read)).toThrow()
  }
})

it('accounts for every sibling slot and component before dismissing an Added failure', () => {
  const { proof, read, owner, command } = fixture()
  const parts = owner.components
  const dust = { name: 'dust', id: 9, '##name': 'Entity', components: { count: 1, p: { 'comp.typename': 'ParticleEffectComponent' } } }
  owner['#hierarchy'] = [dust]
  const starts = parts.a
  starts['ac.actionCount'] = 2
  const live = { ...command, 'act.entityName': 'dust', 'act.event': 2, 'act.userEventId': 'OnShoot' }
  starts['0001'] = live
  expect(verifyIgnoredActions(proof, read)).toHaveLength(1)
  for (const row of [ { ...command, 'act.type': 99 }, { ...command, 'act.entityName': 'otherMissing' },
    { ...live, 'act.entityName': 'root' }, { ...live, 'act.type': 6 }, { ...live, 'act.delayVariation': 1 },
    { ...live, 'act.userEventId': '' }, { ...live, 'act.stopWhenEmpty': true }, { ...live, 'act.entityName': 'dust->gone' } ]) {
    starts['0001'] = row
    expect(() => verifyIgnoredActions(proof, read)).toThrow()
  }
  starts['0001'] = live
  starts['ac.actionCount'] = 1
  expect(() => verifyIgnoredActions(proof, read)).toThrow()
  starts['ac.actionCount'] = 2
  parts.count = 2
  for (const kind of ['UnknownComponent', 'ActionComponent', 'ScenarioComponent']) {
    parts.b = { 'comp.typename': kind }
    expect(() => verifyIgnoredActions(proof, read)).toThrow()
  }
})
