import test from 'node:test'
import assert from 'node:assert/strict'
import Ajv from 'ajv'
import map from './testing/scenarios/map-viewer.cjs'
import { cases } from './testing/e2e/map-viewer.mjs'

const task = { ...cases['map-switch'], staticMs: 5000 }
const [target] = task.targets
const sceneEpoch = 3
const empty = { active: 0, waiting: 0, draining: 0 }
function proof() {
  return [
    ['map.assets', task.assets],
    ['map.catalog', { mapId: 1, mapKey: 'karelia', variantId: 1, mode: '3d' }],
    ['map.terrain', { sceneEpoch, mapId: 1, mapKey: 'karelia', samples: 262144, size: 512,
      terrainSha256: target.terrainSha256, declaredMeshes: 112 }],
    ['map.scenery', { sceneEpoch, mounted: true, meshes: 120, groundLayers: 'skipped' }],
    ['map.frame', { sceneEpoch, camera: 'top', mapKey: 'karelia', variantId: 1, quality: 'low', effectiveQuality: 'low',
      terrainVertices: 1234, triangles: 1000 }],
    ['map.visual', { sceneEpoch, colors: 100, width: 1280, height: 720, fingerprint: 'c'.repeat(64) }],
    ['map.window', { sceneEpoch, elapsedMs: 5000, ...empty, paused: false }],
    ['map.released', { ...empty, aborted: true }],
    ['map.settled', { ...empty, aborted: true, disposed: true }],
  ].map(([event, payload], i) => ({ event, payload: { ...payload }, producerMonoMs: i * 5000 }))
}

test('map task rejects unsupported layers, quality conflicts and duplicate map selections', () => {
  const valid = new Ajv().compile({ type: 'object', properties: map.properties, required: map.required })
  assert.equal(valid(task), true)
  assert.equal(valid({ ...task, targets: [{ ...target, requiredLayers: ['scenery'] }] }), false)
  assert.equal(valid({ ...task, targets: [{ ...target, variantId: '1' }] }), false)
  assert.throws(() => map.validate({ ...task, targets: [target, { ...target, id: 'alias' }] }), /ambiguous/)
  const layers = [{ ...target, requiredLayers: ['terrain', 'groundLayers'] }]
  assert.throws(() => map.validate({ ...task, targets: layers }), /disabled/)
  map.validate({ ...task, targets: layers, quality: 'high' })
})

test('map proof requires current dataset, variant, assembled layers, rendered area and a real static window', () => {
  assert.equal(map.problem(task, target, proof()), undefined)
  for (const [i, patch] of [
    [0, { release: 'moved' }], [1, { variantId: 9 }], [2, { samples: 0 }], [2, { terrainSha256: '0'.repeat(64) }],
    [3, { mounted: false }], [3, { meshes: 0 }], [4, { sceneEpoch: 2 }], [4, { effectiveQuality: 'mid' }],
    [4, { terrainVertices: 0 }], [4, { variantId: 9 }], [5, { colors: 1 }], [6, { draining: 1 }], [6, { paused: true }],
  ]) {
    const rows = proof()
    Object.assign(rows[i].payload, patch)
    assert.ok(map.problem(task, target, rows), JSON.stringify(patch))
  }
  const rows = proof()
  rows[6].producerMonoMs--
  assert.equal(map.problem(task, target, rows), 'map-window')
  assert.equal(map.problem(task, { ...target, variantId: 23 }, proof()), 'map-catalog')
  for (let i = 0; i < 7; i++) assert.ok(map.problem(task, target, proof().filter((_, j) => i !== j)))
})

test('map cleanup distinguishes released consumers from disposed scenes and drained decoders', () => {
  assert.equal(map.cleanup(task, target, proof()), undefined)
  assert.ok(map.cleanup(task, target, proof().slice(0, -1)))
  for (const patch of [{ active: 1 }, { disposed: false }, { aborted: false }]) {
    const rows = proof()
    Object.assign(rows.at(-1).payload, patch)
    assert.ok(map.cleanup(task, target, rows))
  }
})
