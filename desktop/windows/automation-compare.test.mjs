import { strict as assert } from 'node:assert'
import test from 'node:test'
import { createHash } from 'node:crypto'
import Ajv from 'ajv'
import { cases } from './testing/e2e/version-compare.mjs'
import spec from './testing/scenarios/version-compare.cjs'
import { compareFixture } from './testing/scenarios/compareFixture.cjs'

const task = cases['compare-details']
const [summary, tank, map, armor] = task.targets
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const sides = ['from', 'to']
const record = (name, payload, side = null) => ({ event: 'compare.' + name, payload: { comparisonEpoch: 2, ...payload }, side })
const identities = sides.map(s => record('identity', task[s], s))
const phases = [record('phase', { stage: 'runtime' }), record('phase', { stage: 'inputs' }),
  record('phase', { stage: 'compute', logicalFrom: 3, logicalTo: 3, distinctInputs: 5 })]
const summaryRows = [...phases, ...identities, record('summary', { releaseVerified: true, added: 45,
  removed: 44, changed: 42, mapChanged: 9001, stable: 43 })]

test('pack manifests pin the model, both logical consumers and independent old/new expectations', () => {
  for (const side of sides) {
    const identity = task[side]
    const base = '/v/' + identity.dataset + '/'
    const read = path => JSON.parse(compareFixture(base + path))
    const manifest = compareFixture(base + 'manifest.json')
    assert.equal(sha(manifest), identity.manifestSha256)
    assert.equal(read('version.json').content_digest, identity.contentDigest)
    for (const file of JSON.parse(manifest).files) {
      const bytes = compareFixture(base + file.path)
      assert.equal(bytes.length, file.bytes)
      assert.equal(sha(bytes), file.sha256)
    }
    const expected = side === 'from' ? 100 : 120
    const cache = read('data/tank_cache.json')
    assert.deepEqual(Object.keys(cache), ['42', '43', side === 'from' ? '44' : '45'])
    assert.equal(cache[42].hp, expected)
    assert.equal(cache[43].name, 'Stable')
    assert.equal(read('map/lab/destructibles.json').instances[0].collision.health, expected)
  }
  assert.equal(compareFixture('/v/lab-b/../lab-a/index.json'), null)
  assert.equal(compareFixture('/v/lab-c/index.json'), null)
})

test('require fixed sides and reject undeclared object selectors', () => {
  const valid = new Ajv().compile({ type: 'object', required: spec.required, properties: spec.properties })
  assert.ok(valid(task))
  assert.ok(!valid({ ...task, targets: [summary, { ...armor, configKey: 'latest' }] }))
  assert.ok(!valid({ ...task, targets: [{ ...summary, url: 'https://example.invalid' }] }))
  assert.throws(() => spec.validate({ ...task, targets: [tank] }))
  assert.throws(() => spec.validate({ ...task, to: task.from }))
})

test('release drift, missing sides, failed verification or an incorrect fixture difference cannot pass', () => {
  assert.ok(!spec.problem(task, summary, summaryRows))
  assert.ok(spec.problem(task, summary, [{ ...phases[0], side: 'from' }, ...summaryRows.slice(1)]))
  assert.ok(spec.problem(task, summary, [...identities, ...phases, summaryRows.at(-1)]))
  assert.ok(spec.problem(task, summary, [...summaryRows, summaryRows.at(-1)]))
  const dedup = structuredClone(summaryRows)
  dedup[2].payload.distinctInputs = 6
  assert.equal(spec.problem(task, summary, dedup), 'comparison-inputs')
  for (const i of summaryRows.keys()) assert.ok(spec.problem(task, summary, summaryRows.filter((_, j) => i !== j)))
  for (const side of sides) {
    for (const key of Object.keys(task[side])) {
      assert.ok(spec.problem({ ...task, [side]: { ...task[side], [key]: 'drift' } }, summary, summaryRows))
    }
  }
  for (const change of [{ releaseVerified: false }, { stable: 44 }, { added: 44 }, { removed: 45 }]) {
    const rows = structuredClone(summaryRows)
    Object.assign(rows.at(-1).payload, change)
    assert.ok(spec.problem(task, summary, rows))
  }
  assert.ok(spec.cleanup(task, summary, summaryRows))
  assert.ok(!spec.cleanup(task, summary, [...summaryRows, record('stopped', { pending: 0 })]))
})

test('require current requests, checked field order and actual UI presentation', () => {
  for (const target of [tank, map]) {
    const result = { kind: target.kind, resourceId: target.resourceId, before: 100, after: 120, visible: true, requestId: 3 }
    const check = change => spec.problem(task, target, [...identities, record('detail', { ...result, ...change })])
    assert.ok(!check({}))
    const latest = new Map([[summary.id, { terminal: 'ready', rows: summaryRows }]])
    const rows = [...identities, record('detail', result)]
    assert.ok(!spec.problem(task, target, rows, latest))
    const stale = rows.map(row => ({ ...row, payload: { ...row.payload, comparisonEpoch: 1 } }))
    assert.equal(spec.problem(task, target, stale, latest), 'comparison-stale')
    for (const change of [{ before: 120 }, { visible: false }, { requestId: 1 }, { resourceId: 2 }, { comparisonEpoch: 3 }]) {
      assert.ok(check(change))
    }
  }
})

test('both scissor regions must prove the same configuration and viewport, then release', () => {
  const frames = sides.map(side => record('frame', {
    requestId: 3, resourceId: 42, dataset: task[side].dataset, turret: 1, gun: 2, split: 50, triangles: 8,
    width: 600, height: 400, colors: 2, fingerprint: 'a'.repeat(64), cameraX: 0, cameraY: 0, cameraZ: -4,
  }, side))
  const rows = [...identities, ...frames]
  assert.ok(!spec.problem(task, armor, rows))
  assert.ok(spec.cleanup(task, armor, rows))
  assert.ok(!spec.cleanup(task, armor, [...rows, record('released', { resourceId: 42 })]))
  assert.ok(spec.problem(task, armor, [...identities, frames[0], frames[0]]))
  for (const change of [{ colors: 1 }, { split: 0 }, { triangles: 0 }, { cameraX: 1 }, { gun: 1 }]) {
    const changed = structuredClone(rows)
    Object.assign(changed.at(-1).payload, change)
    assert.ok(spec.problem(task, armor, changed))
  }
})
