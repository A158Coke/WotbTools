import { expect, it } from 'vitest'
import { verifyParticleTargets } from './verify-ignored-actions.mjs'

function fixture() {
  function component(kind, data = {}) { return { 'comp.typename': kind + 'Component', ...data } }
  function entity(id, name, children, ...parts) {
    const table = Object.fromEntries(parts.map((p, i) => [String(i).padStart(4, '0'), p]))
    return { '##name': 'Entity', id, name, components: { count: parts.length, ...table }, '#hierarchy': children }
  }
  function leaf(id, data) {
    return entity(id, 'flare', [], component('Transform'), component('ParticleEffect', {
      'pe.emitters': [{ 'emitter.data': [{ 'emitter.quality': 'Default', 'emitter.id': data }] }],
    }))
  }
  const command = { 'act.event': 1, 'act.type': 1, 'act.delay': .25, 'act.delayVariation': 0, 'act.entityName': 'flare',
    'act.userEventId': '', 'act.eventToTrigger': '', 'act.stateActivated': -1, 'act.stopWhenEmpty': false, 'act.stopAfterNRepeats': 1 }
  const owner = entity(2, 'parent', [leaf(5, 15), entity(4, 'other', []), leaf(3, 16), leaf(7, 9)],
    component('Action', { 'ac.actionCount': 2, '0000': command, '0001': { ...command, 'act.entityName': 'absent', 'act.delay': .5 } }))
  const root = entity(1, 'root', [owner])
  const clone = { '##name': 'ParticleEmitterNode', '#id': 15, clone: true, 'reference.id': 16 }
  const data = [clone, { ...clone, '#id': 16, 'reference.id': 9 },
    { '##name': 'ParticleEmitterNode', '#id': { $bytes: '0900000000000000' }, layers: [{ number: 2 }] }]
  const scene = { '#sceneComponents': { count: 0 }, '#hierarchy': [root], '#dataNodes': data }
  const starts = [
    { key: '0000', target: 'flare', delay: .25, candidates: [5, 3, 7], selected: 5 },
    { key: '0001', target: 'absent', delay: .5, candidates: [], selected: null },
  ]
  const proof = { source: '~res:/demo.sc2', particleTargetProof: { schema: 1, owner: 2, starts } }
  const files = {
    'effects/index.json': { scenes: { 'demo.sc2.dvpl': { sceneData: 'scenes/demo.sc2.json' } } },
    'effects/scenes/demo.sc2.json': scene,
  }
  return { proof, starts, root, owner, data, scene, command, run: () => verifyParticleTargets(proof, path => JSON.stringify(files[path])) }
}

it('derives a single particle dispatch from verified sibling order across pure clones', () => {
  const { proof, run } = fixture()
  expect(run()).toEqual(proof.particleTargetProof)
  expect(verifyParticleTargets({}, () => { throw new Error('legacy') })).toBeUndefined()
})

it('rejects an unaccounted fade without changing the original particle proof', () => {
  const { root, command, run, starts } = fixture()
  const self = { ...command, 'act.entityName': '*** Self ***', 'act.stopAfterNRepeats': -1 }
  const enter = { 'comp.typename': 'FadeInComponent', 'fadeIn.initialAlpha': 0, 'fadeIn.startDelay': .1, 'fadeIn.duration': 2 }
  const exit = { 'comp.typename': 'FadeOutComponent', 'fadeOut.startDelay': 1, 'fadeOut.duration': 1.5, 'fadeOut.afterFinishDuration': 0 }
  root.components = { count: 3, '0000': { 'comp.typename': 'ActionComponent', 'ac.actionCount': 2,
    '0000': { ...self, 'act.type': 13 }, '0001': { ...self, 'act.type': 14 } }, '0001': enter, '0002': exit }
  expect(run().starts).toEqual(starts)
  for (const [part, field, invalid] of [
    [enter, 'fadeIn.initialAlpha', [.5, '0', false, undefined]],
    [enter, 'fadeIn.startDelay', [-1, null, '0']], [enter, 'fadeIn.duration', [0, -1, undefined]],
    [exit, 'fadeOut.startDelay', [-1, null, '0']], [exit, 'fadeOut.duration', [0, -1, undefined]],
    [exit, 'fadeOut.afterFinishDuration', [-1, false, undefined]],
  ]) {
    const original = part[field]
    for (const value of invalid) {
      part[field] = value
      expect(run).toThrow(/fade/)
    }
    part[field] = original
  }
  expect(run().starts).toEqual(starts)
})

it('rejects any change of clock, identity, closure or leaf content, including a second observer', () => {
  for (const change of [
    ({ proof }) => { proof.rawPending = [''] },
    ({ starts }) => { starts.pop() },
    ({ starts }) => { starts[0].selected = 3 },
    ({ starts }) => { starts[0].candidates.reverse() },
    ({ starts }) => { starts[1].selected = 5 },
    ({ starts }) => { starts[0].delay = 0 },
    ({ command }) => { command['act.delayVariation'] = .01 },
    ({ command }) => { command['act.event'] = 2 },
    ({ command }) => { command['act.stopAfterNRepeats'] = -1 },
    ({ owner }) => { owner.components['0000']['0001']['act.entityName'] = 'flare' },
    ({ owner, command }) => {
      owner.components.count++
      owner.components['0001'] = { 'comp.typename': 'ParticleEffectComponent' }
      const table = owner.components['0000']
      table['ac.actionCount']++
      table['0002'] = { ...command, 'act.entityName': '*** Self ***' }
    },
    ({ owner }) => { owner['#hierarchy'][1].name = 'ABSENT' },
    ({ owner }) => { owner['#hierarchy'][1].name = 'Flare' },
    ({ owner }) => { owner['#hierarchy'][2].components['0000'].offset = 2 },
    ({ owner }) => { owner['#hierarchy'][0].id = 7 },
    ({ owner }) => { owner['#hierarchy'][1].components = { count: 1, '0000': { 'comp.typename': 'ScenarioComponent' } } },
    ({ data }) => { data[1]['reference.id'] = 15 },
    ({ data }) => { data[0].layers = [] },
    ({ data }) => { data[1]['reference.id'] = 99 },
    ({ data }) => { data.push({ ...data[2], '##name': 'NMaterial' }) },
    ({ root }) => { root['#hierarchy'].push(root['#hierarchy'][0]['#hierarchy'].pop()) },
    ({ scene }) => { scene['#sceneComponents'].count = 1 },
  ]) {
    const f = fixture()
    change(f)
    expect(f.run, String(change)).toThrow()
  }
})
