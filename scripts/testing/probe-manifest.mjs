const token = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const repoPath = (value) => typeof value === 'string'
  && /^[a-zA-Z0-9_@.#-]+(?:\/[a-zA-Z0-9_@.#-]+)+$/.test(value)
  && !value.split('/').some((part) => part === '..' || part === '.');

function requireThat(valid, message) {
  if (!valid) throw new Error(message);
}

export function validateManifest(manifest, migrations) {
  requireThat(manifest.schemaVersion === 1 && manifest.seed === 827
    && Array.isArray(manifest.probes) && manifest.probes.length, '探针清单格式不正确或为空');
  const byBehavior = new Map();
  const byProbe = new Map();
  const legacyClauses = new Set();
  for (const migration of migrations) {
    const { behaviorId, legacy, oracles, probeIds, disposition, validationStatus } = migration;
    requireThat(token.test(behaviorId) && !byBehavior.has(behaviorId), '行为 ID 重复或无效：' + behaviorId);
    requireThat(/^[a-f0-9]{7,40}$/.test(legacy.commit) && repoPath(legacy.testFile)
      && typeof legacy.caseId === 'string' && legacy.clauses.length && legacy.clauses.every((id) => token.test(id)),
    '原用例身份不完整：' + behaviorId);
    for (const clause of legacy.clauses) {
      const id = [legacy.commit, legacy.testFile, legacy.caseId, clause].join(':');
      requireThat(!legacyClauses.has(id), '重复认领原子句：' + id);
      legacyClauses.add(id);
    }
    requireThat(['R', 'K', 'D', 'PK'].includes(disposition)
      && ['PENDING', 'PARTIAL', 'DONE', 'BLOCKED'].includes(validationStatus), '处置状态无效：' + behaviorId);
    requireThat(disposition !== 'D', '删除须核验实际运行证据：' + behaviorId);
    if (validationStatus === 'DONE') {
      const evidence = migration.runtimeEvidence;
      requireThat(evidence && Number.isInteger(evidence.runId)
        && /^[a-f0-9]{40}$/.test(evidence.beforeCommit) && /^[a-f0-9]{40}$/.test(evidence.afterCommit)
        && evidence.conclusion === 'success', '结项须核验实际运行证据：' + behaviorId);
    }
    requireThat(Array.isArray(migration.fixtures) && migration.fixtures.every(repoPath), '夹具路径无效：' + behaviorId);
    for (const role of ['before', 'after']) {
      const entries = oracles[role] ?? [];
      const seen = new Set();
      for (const { runner, file, name, assertions, fixtures = [] } of entries) {
        const key = JSON.stringify([file, name]);
        const validRunner = runner === 'vitest' && file?.startsWith('frontend/src/') && /\.test\.[cm]?[jt]sx?$/.test(file)
          || runner === 'browser' && file?.startsWith('frontend/scripts/') && file.endsWith('.mjs');
        const witnesses = runner === 'browser' || Array.isArray(assertions) && assertions.length
          && new Set(assertions).size === assertions.length && assertions.every((anchor) => typeof anchor === 'string'
            && !anchor.includes('\r') && anchor.split('\n').at(-1).trimStart().startsWith('expect('));
        requireThat(witnesses && validRunner && repoPath(file) && typeof name === 'string' && name.trim()
          && Array.isArray(fixtures) && fixtures.every(repoPath) && !seen.has(key),
        '测试入口重复或无效：' + behaviorId + ' ' + role);
        seen.add(key);
      }
    }
    requireThat(probeIds.length && probeIds.every((id) => token.test(id)), '缺少探针 ID：' + behaviorId);
    for (const id of probeIds) {
      requireThat(!byProbe.has(id), '台账重复认领探针：' + id);
      byProbe.set(id, behaviorId);
    }
    byBehavior.set(behaviorId, migration);
  }

  const seen = new Set();
  for (const { id, behaviorId, domain, kind, fault, targets } of manifest.probes) {
    requireThat(byProbe.get(id) === behaviorId && !seen.has(id), '探针重复或缺少台账映射：' + id);
    requireThat(['scene', 'css', 'vue'].includes(domain) && ['semantic', 'rename'].includes(kind)
      && typeof fault === 'string' && fault.trim(), '探针分类或语义不完整：' + id);
    requireThat(targets && (targets.before || targets.after), '缺少探针落点：' + id);
    for (const role of ['before', 'after']) {
      const target = targets[role];
      if (!target) continue; // 审计保留缺失的一侧，执行时报 unpaired。
      requireThat(repoPath(target.file) && target.file.startsWith('frontend/src/')
        && /^[a-f0-9]{64}$/.test(target.sha256Lf) && typeof target.from === 'string' && target.from.length
        && typeof target.to === 'string' && target.to !== target.from
        && !target.from.includes('\r') && !target.to.includes('\r'), '落点锚定无效：' + id + ' ' + role);
    }
    seen.add(id);
  }
  requireThat(seen.size === byProbe.size, '台账中的探针缺少清单定义');
  return byBehavior;
}
