import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { test } from 'node:test'
import '../../../testing/probe-pair.test.mjs'

const root = resolve(import.meta.dirname, '../../../..')

test('fixed source-text probes on the exact CI checkout', { skip: process.env.GITHUB_ACTIONS !== 'true' }, () => {
  execFileSync(process.execPath, ['scripts/testing/probe-smoke.mjs'], { cwd: root, stdio: 'inherit' })
})
