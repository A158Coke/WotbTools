import { expect, it } from 'vitest'
import { verifyIgnoredActions } from './verify-ignored-actions.mjs'

function fixture() {
  const action = { owner: 7, key: '0000', target: 'gone', reason: 'missingParticleTarget', kind: 1, event: 'Added' }
  const proof = { source: '~res:/model.sc2', ignoredActions: [action], rawPending: [''] }
  const command = { 'act.type': 1, 'act.event': 1, 'act.entityName': action.target, 'act.delay': 0,
    'act.delayVariation': 0, 'act.stopAfterNRepeats': -1, 'act.stopWhenEmpty': false,
    'act.userEventId': '', 'act.eventToTrigger': '' }
  const owner = { id: 7, name: 'owner', '##name': 'Entity',
    components: { count: 1, a: { 'comp.typename': 'ActionComponent', '0000': command } } }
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
