import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { classifyProbeRun } from './probe-result.mjs';
import { validateManifest } from './probe-manifest.mjs';
import { migrations } from './ledger-data.mjs';
import { compareProbeMatrices } from './compare-probe-matrices.mjs';

const expected = [{ file: 'frontend/src/example.test.ts', name: 'suite > target', assertionLines: [1] }];
const source = 'frontend/src/example.ts';
const good = { status: 0, signal: null };
const failed = { status: 1, signal: null };
const report = (tests, reason = 'passed', infrastructureErrors = []) => ({
  schemaVersion: 1, tests, reason, infrastructureErrors,
});
const result = (process, document, baseline = false) =>
  classifyProbeRun(process, document, expected, source, baseline).status;
const pass = { ...expected[0], state: 'passed' };
const fail = (error = {}) => ({
  ...expected[0], state: 'failed',
  errors: [{ name: 'AssertionError', stack: 'Error\n    at /repo/frontend/src/example.test.ts:1:1', ...error }],
});

test('requires the exact executed file and full name, even if Vitest exits zero', () => {
  assert.equal(result(good, report([pass]), true), 'passed');
  assert.equal(result(good, report([pass])), 'survived');
  assert.equal(result(good, null, true), 'not-executed');
  assert.equal(result(good, report([]), true), 'not-executed');
  assert.equal(result(good, report([{ ...pass, state: 'skipped' }]), true), 'not-executed');
  assert.equal(result(good, report([{ ...pass, name: 'suite > renamed' }]), true), 'not-executed');
  assert.equal(result(good, report([pass, pass]), true), 'not-executed');
});

test('a timeout, cancellation, collection or hook failure never counts as a kill', () => {
  const red = report([fail()], 'failed');
  assert.equal(result({ ...failed, error: { code: 'ETIMEDOUT' } }, red), 'inconclusive');
  assert.equal(result({ ...failed, signal: 'SIGTERM' }, red), 'inconclusive');
  assert.equal(result(failed, report([fail()], 'failed', [{ message: 'fixture failed' }])), 'inconclusive');
  assert.equal(result(failed, report([fail({ hookFailure: true })], 'failed')), 'inconclusive');
  assert.equal(result(failed, report([pass], 'failed')), 'inconclusive');
  assert.equal(result(failed, red, true), 'baseline-red');
  assert.equal(result(failed, red), 'killed');
});

test('requires the registered assertion location inside the selected test', () => {
  const fixture = fail({ stack: 'Error\n    at setup (/repo/frontend/src/fixture.ts:1:1)' });
  const unrelated = fail({ stack: 'Error\n    at /repo/frontend/src/example.test.ts:2:1' });
  for (const test of [fixture, unrelated]) {
    assert.equal(result(failed, report([test], 'failed')), 'inconclusive');
  }
  assert.equal(result(failed, report([fail()], 'failed')), 'killed');
});

test('checks explicit assertion labels even when mock hoisting moves stack lines', () => {
  const tagged = [{ ...expected[0], assertionTags: ['[827:oracle]'] }];
  const withTag = (stack, message) => classifyProbeRun(failed, report([fail({ stack, message })], 'failed'), tagged, source, false).status;
  const testFrame = '    at /repo/frontend/src/example.test.ts:8:1';
  assert.equal(withTag(testFrame, '[827:oracle]: expected ...'), 'killed');
  assert.equal(withTag(testFrame, '[827:fixture]: expected ...'), 'inconclusive');
  assert.equal(withTag('    at /repo/common/fixture.ts:8:1\n' + testFrame, '[827:oracle]: expected ...'), 'inconclusive');
});

test('attributes a runtime error only when the changed source is its first frame', () => {
  const runtime = (stack) => report([fail({ name: 'ReferenceError', stack })], 'failed');
  assert.equal(result(failed, runtime('Error\n    at fixture (/repo/frontend/src/example.test.ts:1:1)')), 'inconclusive');
  assert.equal(result(failed, runtime('Error\n    at render (/repo/frontend/src/example.ts:1:1)')), 'killed');
});

const manifest = JSON.parse(readFileSync(new URL('./probe-manifest.json', import.meta.url), 'utf8'));

test('reuses the stable ledger mapping and rejects missing or duplicate probes', () => {
  assert.equal(validateManifest(manifest, migrations).size, migrations.length);
  assert.throws(() => validateManifest({ ...manifest, probes: manifest.probes.slice(1) }, migrations), /缺少清单定义/);
  assert.throws(() => validateManifest({ ...manifest, probes: [...manifest.probes, manifest.probes[0]] }, migrations), /重复/);
  const incomplete = [{ ...migrations[0], disposition: 'D' }, ...migrations.slice(1)];
  assert.throws(() => validateManifest(manifest, incomplete), /须核验实际运行证据/);
});

test('rejects declared closure and deletion even with plausible hashes and rename-only evidence', () => {
  const [entry] = migrations;
  const rename = manifest.probes.find(({ kind }) => kind === 'rename');
  const definition = { ...manifest, probes: [{ ...rename, targets: { after: rename.targets.after } }] };
  const evidence = {
    matrixSha256: '0'.repeat(64), checkoutCommit: '0'.repeat(40),
    baseline: 'passed', mutation: 'killed', restored: 'passed',
  };
  const claimed = { ...entry, probeIds: [rename.id], evidence };
  assert.throws(() => validateManifest(definition, [{ ...claimed, validationStatus: 'DONE' }]), /须核验实际运行证据/);
  assert.throws(() => validateManifest(definition, [{ ...claimed, disposition: 'D' }]), /须核验实际运行证据/);
});

test('a successful historical run cannot close an unaudited probe', () => {
  const [entry] = migrations;
  const probe = { ...manifest.probes[0], id: 'probe-added-after-audit' };
  const definition = { ...manifest, probes: [probe] };
  const candidate = { ...entry, probeIds: [probe.id] };
  const runtimeEvidence = {
    runId: 48116253283,
    beforeCommit: '50103803f87005358c7e0c5a3b611cb434182cb6',
    afterCommit: '4c91c707fae52105f7c6af655c2dbdb4a9168321',
    conclusion: 'success',
  };
  assert.equal(validateManifest(definition, [candidate]).size, 1);
  assert.throws(
    () => validateManifest(definition, [{ ...candidate, validationStatus: 'DONE', runtimeEvidence }]),
    /结项须核验实际运行证据/,
  );
});

test('the checked-in ledger report is current and read-only', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('./ledger-stats.mjs', import.meta.url)), '--check']);
});

test('paired comparison retains invalid and missing outcomes and reports lost protection', () => {
  const matrix = { schemaVersion: 1, seed: 827, hashes: { manifest: 'frozen', runner: {} } };
  const scene = { domain: 'scene', kind: 'semantic' };
  const before = { ...matrix, probes: [
    { ...scene, id: 'lost', before: { status: 'killed' } },
    { ...scene, id: 'timeout', before: { status: 'passed' } },
    { ...scene, id: 'only-before', before: { status: 'killed' } },
  ] };
  const after = { ...matrix, probes: [
    { ...scene, id: 'lost', after: { status: 'survived' } },
    { ...scene, id: 'timeout', after: { status: 'inconclusive' } },
  ] };
  const [sceneResult] = compareProbeMatrices(before, after).summary;
  assert.equal(sceneResult.declared, 3);
  assert.equal(sceneResult.valid, 1);
  assert.deepEqual(sceneResult.lost, ['lost']);
  assert.equal(sceneResult.excluded[1].after, 'unpaired');
  assert.throws(() => compareProbeMatrices(before, { ...after, hashes: { manifest: 'drifted' } }), /同一固定清单/);
});

test('accepts only executed browser assertions without fixture or startup errors', () => {
  const browserOracle = [{ runner: 'browser', file: 'frontend/scripts/browser-gate.mjs', name: 'scenario' }];
  const red = { ...browserOracle[0], state: 'failed', errors: [{ name: 'BrowserAssertion', message: 'bad geometry' }] };
  const apply = (result) => classifyProbeRun(failed, result, browserOracle, source, false).status;
  assert.equal(apply(report([red], 'failed')), 'killed');
  assert.equal(apply(report([red], 'failed', [{ message: 'fixture not ready' }])), 'inconclusive');
  assert.equal(apply(report([{ ...red, name: 'different scenario' }], 'failed')), 'not-executed');
});
