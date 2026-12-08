import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runPairedProbes } from './paired-probes.mjs';

const root = resolve(import.meta.dirname, '../..');
const checkout = resolve(process.env.WOTB_PROBE_CHECKOUT || root);
const artifactDir = resolve(process.env.WOTB_PROBE_ARTIFACTS || join(root, 'tmp/source-text-probes'));
mkdirSync(artifactDir, { recursive: true });
const output = join(mkdtempSync(join(artifactDir, 'pilot-')), 'run');
const manifestPath = join(import.meta.dirname, 'probe-manifest.json');
const { smokeProbes } = JSON.parse(readFileSync(manifestPath, 'utf8'));
const complete = runPairedProbes({ checkout, role: 'after', manifestPath, output, ids: smokeProbes,
});
const matrix = readFileSync(join(output, 'matrix.json'), 'utf8');
if (process.env.GITHUB_ACTIONS === 'true') console.log(matrix.trim());
assert.ok(complete, '配对探针执行不完整：' + output);
const { probes } = JSON.parse(matrix);
for (const probe of probes) {
  assert.equal(probe.after.status, probe.kind === 'rename' ? 'survived' : 'killed', probe.id + ' After');
}
