import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { loadConfig } from './testing/config.mjs'
import { checkCapabilities } from './testing/build.mjs'
import { p2, select } from './testing/e2e/suites.mjs'
import { proof } from './testing/scenarios/proof.mjs'
import { collector } from './testing/diagnostics/collector.mjs'
import { analyze } from './testing/diagnostics/analyze.mjs'
import { reportCommand } from './testing/diagnostics/report.mjs'
import { observations } from './testing/observations.cjs'
import { route } from './testing/scenarios/registry.cjs'

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'scenario-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function config(dir, input) {
  const path = join(dir, 'case.json')
  writeFileSync(path, JSON.stringify({ schemaVersion: 2, runRoot: 'out', internalBuild: 'internal', controlMode: 'ui', ...input }))
  return loadConfig(path).task
}

test('registered suites, route allowlist, isolated task shapes and old build rejection', t => {
  const dir = temporary(t)
  assert.equal(select().length, select('replay').length + select('p2').length)
  assert.throws(() => select('other'))
  assert.throws(() => select('replay', 'batch-success'))
  assert.throws(() => select('p2', 'startup'))
  const views = new Set()
  for (const name of select('p2')) {
    const task = config(dir, p2[name])
    views.add(route(task).view)
    assert.throws(() => checkCapabilities({}, task), /unsupported-internal-build/)
    for (const field of ['speed', 'replays', 'url', 'module']) {
      assert.throws(() => config(dir, { ...p2[name], [field]: 'bad' }), /invalid-config/)
    }
  }
  assert.deepEqual([...views].sort(), ['agent-armor', 'agent-version-diff', 'map-preview', 'replay'])
  assert.throws(() => config(dir, { ...p2['batch-success'], files: [p2['batch-success'].files[0], p2['batch-success'].files[0]] }))
  assert.throws(() => config(dir, { ...p2['compare-retry'], fault: { ...p2['compare-retry'].fault, side: 'other' } }))
  assert.throws(() => config(dir, { ...p2['batch-cancel'], controlMode: 'automatic' }))
  checkCapabilities({}, { schemaVersion: 1 })
})

test('Windows CI uses one internal package, precise owner paths and the registered P2 suite', () => {
  const root = resolve(import.meta.dirname, '../../.github')
  const workflow = readFileSync(join(root, 'workflows/ci-windows.yml'), 'utf8')
  assert.equal(workflow.match(/windows\/testing\/build\.mjs/g)?.length, 1)
  assert.match(workflow, /--suite all --software/)
  assert.match(workflow, /replay-e2e\/evidence\//)
  const paths = readFileSync(join(root, 'ci-owner-paths.yml'), 'utf8').split('\nwindows:')[1].split('\nandroid:')[0]
  for (const owner of ['AgentArmorView', 'MapPreview', 'AgentVersionDiff', 'scene/viewer/', 'scene/tankViewer/',
    'useLocalReplayAnalysis', 'version-compare/', 'testing/']) assert.ok(paths.includes(owner), owner)
})

function records(task) {
  const file = task.files[0]
  const owner = { subjectId: file.inputId, subjectKind: task.scenario, selectionId: 1,
    sessionEpoch: 1, attempt: 1, rendererEpoch: 1 }
  const rows = [
    ['clock.sync'], ['workspace.ready', { schemaVersion: 2, scenario: task.scenario, manual: false }],
    ['subject.started'], ['batch.started', { generation: 1, count: 1 }],
    ['input.started', { sha256: file.sha256, size: file.size, sourceId: 'r0', source: 'worker' }],
    ['worker.started', { generation: 1 }], ['worker.ready', { initMs: 8, held: false }],
    ['worker.terminated', { generation: 1, reason: 'done' }], ['input.terminal', { terminal: 'ready' }],
    ['batch.finalized', { phase: 'ready', failure: null, participation: 'accepted', committed: true }],
    ['batch.finished', { generation: 1, pending: 0 }], ['subject.terminal', { terminal: 'ready' }],
    ['task.finished'], ['cleanup.started'], ['cleanup.disposed'], ['cleanup.finished'],
  ]
  return rows.map(([event, payload = {}], i) => ({ event, payload, producerSeq: i + 1,
    producerMonoMs: i, utc: new Date().toISOString(), ...(i >= 2 && i <= 11 ? owner : {}) }))
}

function single(dir) {
  return config(dir, { scenario: 'batch-parse', files: [p2['batch-success'].files[0]], controlMode: 'automatic' })
}

test('missing, duplicated, cross-generation and wrong-side observations cannot prove success', t => {
  const task = single(temporary(t))
  function result(change) {
    const rows = records(task)
    change(rows)
    const ledger = proof(task)
    for (const row of rows) ledger.accept(row)
    return ledger.result(true).outcome
  }
  assert.equal(result(() => {}), 'completed')
  for (const change of [
    rows => rows.splice(7, 1), rows => rows.splice(11, 1), rows => rows.splice(12, 0, rows[11]),
    rows => { rows[8].sessionEpoch++ }, rows => { rows[4].payload.sha256 = '0'.repeat(64) },
    rows => { rows[4].side = 'to' }, rows => { rows[8].subjectId = 'other' },
    rows => { rows[6].payload.path = 'private' }, rows => rows.pop(),
    rows => { rows[9].payload.committed = false },
  ]) assert.equal(result(change), 'incomplete-evidence')
})

test('v2 archive recovery checks producer gaps, cleanup and workload evidence independently of run.finished', async t => {
  const dir = temporary(t)
  const task = single(dir), runId = randomUUID(), caseId = task.scenario
  const meta = { schemaVersion: 2, runId, caseId, task, build: {} }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(meta))
  const writer = collector(dir, { ...meta, telemetryMiB: 1 })
  const host = observations(task)
  const emit = (producer, event, payload, producerSeq = 1) => writer.append(producer,
    { event, payload, producerMonoMs: 0, producerSeq, utc: new Date().toISOString() })
  for (const row of records(task)) {
    writer.append('renderer', host.receive({ ...row, owner: row.subjectId ? row : null }))
  }
  emit('windows', 'process.sample', { processes: [], complete: false })
  emit('windows', 'sampler.finished', {}, 2)
  emit('host', 'host.closing', { pending: 0, lost: 0 })
  writer.local('host.gone', { reason: 'job-closed', exitCode: 0 })
  writer.local('run.finished', { outcome: 'completed', cleanup: true, code: 0 })
  writer.close()
  assert.equal(await reportCommand(['--input', dir]), 0)
  assert.equal(await reportCommand(['--input', dir, '--verify']), 0)
  await assert.rejects(reportCommand(['--compare', dir, dir, '--out', join(dir, 'out')]), /duplicate-run/)
  const path = join(dir, 'events.ndjson')
  const raw = readFileSync(path, 'utf8')
  for (const broken of [raw.slice(0, -2), raw.replace('input.terminal', 'input.missing'),
    raw.replace('host.closing', 'host.unknown'), raw.replace('"producerSeq":2,', '"producerSeq":6,')]) {
    writeFileSync(path, broken)
    assert.equal((await analyze(dir)).outcome, 'incomplete-evidence')
    await assert.rejects(reportCommand(['--input', dir, '--verify']), /summary-drift/)
  }
})
