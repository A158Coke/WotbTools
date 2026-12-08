import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import '../../../testing/probe-pair.test.mjs'

const root = resolve(import.meta.dirname, '../../../..')
const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'inherit' })

test('fixed source-text probes on a clean checkout of the exact CI SHA', { skip: process.env.GITHUB_ACTIONS !== 'true' }, () => {
  const directory = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'wotb-ci-probes-'))
  const checkout = join(directory, 'checkout')
  git('worktree', 'add', '--detach', checkout, 'HEAD')
  try {
    execFileSync('pnpm', ['install', '--frozen-lockfile', '--offline'], {
      cwd: join(checkout, 'frontend'), stdio: 'inherit',
    })
    execFileSync(process.execPath, ['scripts/testing/probe-smoke.mjs'], {
      cwd: root, stdio: 'inherit', env: { ...process.env, WOTB_PROBE_CHECKOUT: checkout },
    })
  } finally {
    git('worktree', 'remove', '--force', checkout)
    rmdirSync(directory)
  }
})
