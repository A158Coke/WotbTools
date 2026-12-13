import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { compareProbeMatrices } from '../../../testing/compare-probe-matrices.mjs'
import '../../../testing/probe-pair.test.mjs'

const root = resolve(import.meta.dirname, '../../../..')
const manifestPath = join(root, 'scripts/testing/probe-manifest.json')
const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'inherit' })
const onCI = process.env.GITHUB_ACTIONS === 'true'
const read = (p) => JSON.parse(readFileSync(p, 'utf8'))

function install(checkout, cacheMode = '--offline') {
  execFileSync('pnpm', ['install', '--frozen-lockfile', cacheMode], {
    cwd: join(checkout, 'frontend'), stdio: 'inherit',
  })
}

function run(checkout, role, out) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/testing/source-text-probes.mjs', '--manifest', manifestPath,
      '--checkout', checkout, '--role', role, '--out', out], { cwd: root, stdio: 'inherit' })
    child.once('error', reject)
    child.once('close', (code) => resolve(code))
  })
}

test('source-text probes use clean checkouts of the exact commits', { skip: !onCI }, async () => {
  const directory = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'wotb-ci-probes-'))
  const after = join(directory, 'after')
  const before = join(directory, 'before')
  const audit = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch'
  let beforeCreated = false
  git('worktree', 'add', '--detach', after, 'HEAD')
  try {
    install(after)
    if (!audit) {
      execFileSync(process.execPath, ['scripts/testing/probe-smoke.mjs'], {
        cwd: root, stdio: 'inherit', env: { ...process.env, WOTB_PROBE_CHECKOUT: after },
      })
      return
    }
    const manifest = read(manifestPath)
    assert.match(manifest.auditBase, /^[a-f0-9]{40}$/)
    git('fetch', '--no-tags', '--depth=1', 'origin', manifest.auditBase)
    git('worktree', 'add', '--detach', before, manifest.auditBase)
    beforeCreated = true
    // The historical lockfile can require packages absent from the current PR cache.
    install(before, '--prefer-offline')
    const directories = [join(directory, 'before-evidence'), join(directory, 'after-evidence')]
    const codes = await Promise.allSettled([run(before, 'before', directories[0]), run(after, 'after', directories[1])])
    const matrices = directories.map((folder) => read(join(folder, 'matrix.json')))
    for (const document of matrices) console.log(JSON.stringify(document))
    const comparison = compareProbeMatrices(...matrices)
    console.log(JSON.stringify(comparison, null, 2))
    assert.ok(codes.every((code) => code.status === 'fulfilled' && code.value === 0), '配对审计执行不完整')
    assert.equal(comparison.pairs.length, manifest.probes.length)
    assert.ok(comparison.summary.every(({ valid, declared, lost }) => valid === declared && lost.length === 0))
    for (const [kind, polarity] of [['semantic', 1], ['rename', -1]]) {
      const difference = comparison.summary.filter((row) => row.kind === kind).reduce(
        (sum, row) => sum + row.afterKilled - row.beforeKilled, 0)
      assert.ok(difference * polarity > 0, kind + ' 的固定样本效果未改善')
    }
  } finally {
    if (beforeCreated) git('worktree', 'remove', '--force', before)
    git('worktree', 'remove', '--force', after)
    // 审计原始报告保留于当前 Actions runner，结构化结果同时写入 job 日志。
    if (!audit) rmdirSync(directory)
  }
})
