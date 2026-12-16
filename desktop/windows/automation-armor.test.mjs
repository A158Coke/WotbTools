import test from 'node:test'
import assert from 'node:assert/strict'
import Ajv from 'ajv'
import armor from './testing/scenarios/armor-viewer.cjs'
import { cases } from './testing/e2e/armor-viewer.mjs'

const task = structuredClone({ ...cases['armor-config-switch'], staticMs: 5000 })
const validate = new Ajv({ useDefaults: true }).compile({ type: 'object', properties: armor.properties, required: armor.required })
assert.ok(validate(task))
const [top, stock, last] = task.targets

const stamp = { loadGen: 4, revision: 2 }
function evidence() {
  return [
    ['assets', task.assets],
    ['data', { tankId: 1, tier: 5, targetLoadGen: 2 }],
    ['model', { tankId: 1, kind: 'collision', loadGen: 4, vertices: 130 }],
    ['model', { tankId: 1, kind: 'visual', loadGen: 4, vertices: 190 }],
    ['config', { ...stamp, tankId: 1, config: 6, turretNode: 2, gunNode: 13, mode: 'model', upgrade: 'top' }],
    ['submitted', { ...stamp, visibleMeshes: 3 }],
    ['frame', { ...stamp, colors: 11, width: 1280, height: 720, fingerprint: 'a'.repeat(64) }],
    ['window', { ...stamp, pending: 0, elapsedMs: 5000 }],
  ].map(([key, payload], i) => ({ event: 'armor.' + key, payload: { ...payload }, producerMonoMs: i * 5000 }))
}

test('armor scope rejects ambiguous targets, unsupported mode and invalid indices', () => {
  assert.throws(() => armor.validate({ targets: [top, { ...top, id: 'again' }] }))
  for (const changes of [{ config: -1 }, { mode: 'penetration' }, { turretNode: 0 }, { arbitrary: true }]) {
    assert.equal(validate({ ...task, targets: [{ ...stock, ...changes }] }), false)
  }
})

test('both assembled models and a visible post-configuration submission are required for each selection', () => {
  assert.equal(armor.problem(task, top, evidence()), undefined)
  assert.equal(armor.problem(task, stock, evidence()), 'armor-identity')
  for (const i of evidence().keys()) assert.ok(armor.problem(task, top, evidence().filter((_, j) => i !== j)))
  for (const [i, patch] of [[0, { release: 'another' }], [1, { tankId: 257 }], [2, { vertices: 0 }],
    [3, { kind: 'collision' }], [3, { loadGen: 1 }], [4, { gunNode: 1 }], [5, { visibleMeshes: 0 }],
    [6, { colors: 1 }], [6, { revision: 1 }], [7, { pending: 1 }]]) {
    const rows = evidence()
    Object.assign(rows[i].payload, patch)
    assert.ok(armor.problem(task, top, rows))
  }
  const short = evidence()
  short.at(-1).producerMonoMs--
  assert.equal(armor.problem(task, top, short), 'armor-window')
})

test('in-place configuration shares the viewer but the last target must prove viewer disposal', () => {
  const rows = [
    { event: 'armor.released', payload: { scope: 'config', aborted: false }, producerMonoMs: 5 },
    { event: 'armor.settled', payload: { scope: 'config', pending: 0, disposed: true }, producerMonoMs: 8 },
  ]
  assert.equal(armor.cleanup(task, top, rows), undefined)
  assert.ok(armor.cleanup(task, last, rows))
  rows.forEach(row => { row.payload.scope = 'viewer' })
  assert.ok(armor.cleanup(task, last, rows))
  rows[0].payload.aborted = true
  assert.equal(armor.cleanup(task, last, rows), undefined)
  rows[1].payload.disposed = false
  assert.ok(armor.cleanup(task, last, rows))
})
