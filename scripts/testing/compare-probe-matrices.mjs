import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const scored = new Set(['killed', 'survived']);
const domains = ['scene', 'css', 'vue'];
const kinds = ['semantic', 'rename'];

export function compareProbeMatrices(before, after) {
  if (before.schemaVersion !== 1 || after.schemaVersion !== 1
      || !before.hashes?.manifest || before.hashes.manifest !== after.hashes?.manifest
      || before.seed !== after.seed || (before.domain ?? null) !== (after.domain ?? null)) throw new Error('探针矩阵须基于同一固定清单');
  if (JSON.stringify(before.hashes.runner) !== JSON.stringify(after.hashes.runner)) {
    throw new Error('探针矩阵须使用相同 runner 和台账映射');
  }
  const left = new Map(before.probes.map((probe) => [probe.id, probe]));
  const right = new Map(after.probes.map((probe) => [probe.id, probe]));
  if (left.size !== before.probes.length || right.size !== after.probes.length) {
    throw new Error('探针矩阵包含重复 ID');
  }
  const pairs = [];
  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const baseline = left.get(id);
    const successor = right.get(id);
    const { domain, kind } = baseline ?? successor;
    if (baseline && successor && (baseline.domain !== successor.domain || baseline.kind !== successor.kind)) {
      throw new Error('探针分类冲突：' + id);
    }
    pairs.push({ id, domain, kind,
      before: baseline?.before?.status ?? 'unpaired',
      after: successor?.after?.status ?? 'unpaired' });
  }
  const summary = domains.flatMap((domain) => kinds.map((kind) => {
    const declared = pairs.filter((probe) => probe.domain === domain && probe.kind === kind);
    const valid = declared.filter(({ before, after }) => scored.has(before) && scored.has(after));
    return {
      domain, kind, declared: declared.length, valid: valid.length,
      beforeKilled: valid.filter((probe) => probe.before === 'killed').length,
      afterKilled: valid.filter((probe) => probe.after === 'killed').length,
      lost: kind === 'semantic'
        ? valid.filter((probe) => probe.before === 'killed' && probe.after === 'survived').map(({ id }) => id)
        : [],
      excluded: declared.filter(({ before, after }) => !scored.has(before) || !scored.has(after)),
    };
  }));
  return { beforeCommit: before.checkoutCommit, afterCommit: after.checkoutCommit, summary, pairs };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [before, after] = process.argv.slice(2);
  if (!before || !after) throw new Error('用法：compare-probe-matrices.mjs <before.json> <after.json>');
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
  console.log(JSON.stringify(compareProbeMatrices(read(before), read(after)), null, 2));
}
