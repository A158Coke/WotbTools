import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { classifyProbeRun } from './probe-result.mjs';
import { migrations } from './ledger-data.mjs';
import { validateManifest } from './probe-manifest.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const runnerRoot = path.resolve(directory, '../..');
const reporter = path.join(directory, 'probe-vitest-reporter.mjs');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fileHash = (file) => digest(fs.readFileSync(file));
const git = (checkout, ...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value, options) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', options);

function checkoutChanges(checkout) {
  const status = execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'], {
    cwd: checkout, encoding: 'utf8',
  });
  return status.split('\0').filter(Boolean).filter((entry) => {
    if (!entry.startsWith(' M ')) return true;
    const file = entry.slice(3);
    // 一些历史 CSV 的 tree blob 已经是 CRLF，text 过滤会把未变更字节报为 modified。
    // 只在磁盘字节完全等同 HEAD blob 时消除误报，暂存或真正的内容变化仍阻断。
    return git(checkout, 'hash-object', '--no-filters', '--', file) !== git(checkout, 'rev-parse', 'HEAD:' + file);
  });
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function expectedOracle(checkout, oracle) {
  const source = fs.readFileSync(path.join(checkout, oracle.file), 'utf8').replaceAll('\r\n', '\n');
  const assertionLines = [];
  for (const anchor of oracle.assertions) {
    const start = source.indexOf(anchor);
    if (start < 0 || source.indexOf(anchor, start + 1) >= 0) return null;
    assertionLines.push(source.slice(0, start + anchor.length).split('\n').length);
  }
  // 显式断言标签用于 Vitest mock 提升会移动运行时行号的测试。
  const assertionTags = oracle.assertions.flatMap((line) => line.match(/\[827:[a-z0-9-]+\]/g) ?? []);
  return { ...oracle, assertionLines, assertionTags };
}

function runOracle(checkout, oracle, source, output, baseline) {
  const frontend = path.join(checkout, 'frontend');
  const reportPath = path.join(output, oracle.runner + '.json');
  fs.mkdirSync(output);
  const expected = oracle.runner === 'browser' ? oracle : expectedOracle(checkout, oracle);
  if (!expected) return { status: 'not-executed', reason: 'assertion-anchor-mismatch', expected: [oracle] };
  // Vitest 选测使用空格连接 suite/test。报告核对保留完整的层级与文件名。
  const args = oracle.runner === 'browser' ? [path.join(checkout, oracle.file)] : [reporter, oracle.file.slice('frontend/'.length),
    '^' + escapeRegex(oracle.name.split(' > ').join(' ')) + '$'];
  const child = spawnSync(process.execPath, args, {
    cwd: frontend, encoding: 'utf8', timeout: 300_000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, WOTB_PROBE_REPORT: reportPath, WOTB_PROBE_CHECKOUT: checkout, WOTB_PROBE_SCENARIO: oracle.name },
  });
  fs.writeFileSync(path.join(output, oracle.runner + '.log'), (child.stdout ?? '') + (child.stderr ?? ''));
  let report;
  try { report = readJson(reportPath); } catch { /* 分类时显式记录缺报告。 */ }
  return {
    ...classifyProbeRun(child, report, [expected], source, baseline),
    observations: report?.observations,
    reportSha256: fs.existsSync(reportPath) ? fileHash(reportPath) : null,
  };
}

function applyProbe(source, target) {
  const normalized = source.replaceAll('\r\n', '\n');
  if (digest(normalized) !== target.sha256Lf) return null;
  const start = normalized.indexOf(target.from);
  if (start === -1 || normalized.indexOf(target.from, start + 1) !== -1) return null;
  return normalized.slice(0, start) + target.to + normalized.slice(start + target.from.length);
}

function parseMutation(checkout, source, text) {
  if (!/\.[cm]?[jt]sx?$/.test(source)) return [];
  const requireFromFrontend = createRequire(path.join(checkout, 'frontend/package.json'));
  const ts = requireFromFrontend('typescript');
  const parsed = ts.createSourceFile(source, text, ts.ScriptTarget.Latest);
  return parsed.parseDiagnostics.map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'));
}

function input(checkout, relative) {
  const absolute = path.join(checkout, relative);
  const real = fs.realpathSync(absolute);
  if (real !== absolute && path.relative(checkout, real).startsWith('..')) {
    throw new Error('输入位于 checkout 外部：' + relative);
  }
  if (!fs.statSync(real).isFile()) throw new Error('输入不是文件：' + relative);
  git(checkout, 'ls-files', '--error-unmatch', '--', relative);
  return absolute;
}

function runRole(checkout, probe, migration, role, output) {
  const target = probe.targets[role];
  const oracles = migration.oracles[role];
  if (!target || !oracles?.length) return { status: 'not-executed', reason: 'unpaired' };
  if (!fs.existsSync(path.join(checkout, target.file))
      || oracles.some((oracle) => !fs.existsSync(path.join(checkout, oracle.file)))) {
    return { status: 'not-executed', reason: 'missing-source-or-oracle' };
  }
  const source = input(checkout, target.file);
  const original = fs.readFileSync(source);
  const files = [...new Set([...oracles.flatMap(({ file, fixtures = [] }) => [file, ...fixtures]), ...migration.fixtures])];
  const inputs = {
    sourceSha256: digest(original),
    oracleAndFixtureSha256: Object.fromEntries(files.map((file) => [file, fileHash(input(checkout, file))])),
  };
  const mutated = applyProbe(original.toString('utf8'), target);
  if (mutated === null) return { status: 'not-executed', reason: 'source-hash-or-anchor-mismatch', inputs };
  const parseIssues = parseMutation(checkout, source, mutated);
  if (parseIssues.length) return { status: 'invalid-mutation', reason: 'parse-error', parseIssues, inputs };
  const run = (stage, baseline) => oracles.map((oracle, index) => runOracle(
    checkout, oracle, target.file, path.join(output, stage + '-' + (index + 1)), baseline,
  ));
  fs.mkdirSync(output);
  const baseline = run('baseline', true);
  writeJson(path.join(output, 'baseline.json'), baseline);
  if (baseline.some(({ status }) => status !== 'passed')) {
    return {
      status: baseline.some(({ status }) => status === 'baseline-red') ? 'baseline-red' : 'not-executed',
      inputs, baseline,
    };
  }
  if (fileHash(source) !== inputs.sourceSha256) throw new Error('变异前源码已更改：' + target.file);
  let mutation;
  try {
    const newline = original.includes(Buffer.from('\r\n')) ? '\r\n' : '\n';
    fs.writeFileSync(source, mutated.replaceAll('\n', newline));
    mutation = run('mutation', false);
    writeJson(path.join(output, 'mutation.json'), mutation);
  } finally {
    fs.writeFileSync(source, original);
    if (fileHash(source) !== inputs.sourceSha256) throw new Error('源码恢复校验失败：' + target.file);
  }
  const restored = run('restored', true);
  writeJson(path.join(output, 'restored.json'), restored);
  let status = 'inconclusive';
  if (restored.every((result) => result.status === 'passed')
      && mutation.every((result) => ['killed', 'survived'].includes(result.status))) {
    status = mutation.some((result) => result.status === 'killed') ? 'killed' : 'survived';
  }
  return { status, inputs, baseline, mutation, restored };
}

export function runPairedProbes({ checkout, role, manifestPath, output, domain, ids }) {
  checkout = fs.realpathSync(checkout);
  const manifest = readJson(manifestPath);
  const migrationById = validateManifest(manifest, migrations);
  const selected = manifest.probes.filter((probe) => (!domain || probe.domain === domain) && (!ids || ids.includes(probe.id)));
  if (ids?.some((id) => !selected.some((probe) => probe.id === id))) throw new Error('指定探针未找到');
  if (!selected.length) throw new Error('指定域没有探针：' + domain);
  const lock = path.join(git(checkout, 'rev-parse', '--absolute-git-dir'), 'wotb-probes.lock');
  fs.mkdirSync(lock);
  try {
    const initialStatus = checkoutChanges(checkout);
    if (initialStatus.length) {
      throw new Error('配对探针要求使用干净的独立 checkout：' + initialStatus.join('\n'));
    }
    fs.mkdirSync(output);
    const results = {
      schemaVersion: 1, checkoutCommit: git(checkout, 'rev-parse', 'HEAD'), role, domain: domain ?? null, seed: manifest.seed,
      hashes: {
        manifest: fileHash(manifestPath),
        lockfile: fileHash(input(checkout, 'frontend/pnpm-lock.yaml')),
        inventory: fileHash(input(checkout, 'scripts/testing/source-text-inventory.json')),
        runner: Object.fromEntries(['source-text-probes.mjs', 'paired-probes.mjs', 'probe-result.mjs',
          'probe-vitest-reporter.mjs', 'probe-manifest.mjs', 'ledger-data.mjs']
          .map((file) => [file, fileHash(path.join(runnerRoot, 'scripts/testing', file))])),
      },
      node: process.version, platform: process.platform, probes: [],
    };
    for (const probe of selected) {
      const result = { id: probe.id, behaviorId: probe.behaviorId, domain: probe.domain, kind: probe.kind };
      const migration = migrationById.get(probe.behaviorId);
      const roles = role === 'both' ? ['before', 'after'] : [role];
      for (const side of roles) {
        result[side] = runRole(checkout, probe, migration, side, path.join(output, probe.id + '-' + side));
        console.error(probe.id + ' ' + side + ' ' + result[side].status);
      }
      results.probes.push(result);
      writeJson(path.join(output, 'matrix.json'), results);
    }
    if (checkoutChanges(checkout).length) {
      throw new Error('探针运行后 checkout 发生变动');
    }
    return results.probes.every((probe) => ['before', 'after'].every((side) => !probe[side]
      || ['killed', 'survived'].includes(probe[side].status)));
  } finally {
    fs.rmdirSync(lock);
  }
}
