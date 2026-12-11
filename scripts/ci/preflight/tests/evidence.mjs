// Opt-in real-tool diagnostics. Only mutate a disposable clone. These focused runs
// exercise failure reporting and are deliberately separate from full profile reports.
import backend from '../../business-api.json' with { type: 'json' }
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { checks, conclude } from '../checks.mjs'
import { git, identify, isolate } from '../identity.mjs'
import { run } from '../runner.mjs'

const root = resolve(import.meta.dirname, '../../../..')
const input = identify(root, { mode: 'prepush', base: 'HEAD' })
if (input.dirty) throw new Error('Run diagnostics from a clean commit')
const parent = mkdtempSync(join(tmpdir(), 'preflight-evidence-'))
const copy = join(parent, 'repo')
const output = join(root, 'tmp/pr-preflight')
mkdirSync(output, { recursive: true })
const out = mkdtempSync(join(output, 'diagnostic-'))
const catalog = JSON.parse(readFileSync(join(root, 'scripts/ci/preflight/frontend.json')))
const rows = checks({ mode: 'prepush', tests: [] }, input, ['frontend'], catalog, backend)
const signal = new AbortController()
process.on('SIGINT', () => signal.abort())
console.log(out)

async function probe(name, id, expected, extra = []) {
  const row = structuredClone(rows.find(c => c.checkId === id))
  row.dependencyIds = [] // install once in the same private checkout
  row.checkId = id === 'api-check' ? id : name
  if (extra.length) row.argv = [...row.argv.slice(0, 2), ...extra]
  const fixtureHead = git(copy, 'rev-parse', 'HEAD')
  row.inputIdentity = git(copy, 'rev-parse', 'HEAD^{tree}')
  const fixtureDiff = git(copy, 'diff', 'HEAD')
  const report = { fixtureHead, fixtureDiff, kind: 'diagnostic', mode: 'fixture', input, unsupportedOwners: [], checks: [row] }
  await run(report, copy, out, signal.signal, () => {})
  conclude(report)
  writeFileSync(join(out, name + '.json'), JSON.stringify(report, null, 2))
  console.log(name, row.status, row.rawExitCode, row.durationMs + 'ms')
  assert.equal(row.status, expected)
  assert.equal(report.exitCode, expected === 'passed' ? 0 : 1)
  return readFileSync(join(out, row.logPath), 'utf8')
}

try {
  isolate(root, copy, input)
  await probe('install', 'install', 'passed')
  const generated = 'frontend/src/api/generated/http-contract.ts'
  appendFileSync(join(copy, generated), '\n// deliberate fixture drift\n')
  git(copy, 'add', generated)
  git(copy, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture drift')
  await probe('generation', 'api-check', 'failed')
  assert.match(readFileSync(join(out, 'generated.patch'), 'utf8'), /deliberate fixture drift/)
  assert.equal(git(copy, 'status', '--porcelain'), '')
  git(copy, 'checkout', '--detach', input.headSha)
  const css = join(copy, 'frontend/src/preflight-probe.css')
  writeFileSync(css, '.probe { font-size: var(--font-size-caption); }\n')
  git(copy, 'add', '-N', 'frontend/src/preflight-probe.css')
  await probe('style-positive', 'lint-css', 'passed')
  writeFileSync(css, '.probe { font-size: 13px; line-height: 16px; }\n')
  const lint = await probe('style-negative', 'lint-css', 'failed')
  assert.match(lint, /preflight-probe.css/)
  assert.match(lint, /scale-unlimited\/declaration-strict-value/)
  const scenario = ['armor-390x844-portrait-coarse']
  const armor = 'browser-armor-mobile-1'
  assert.match(await probe('portrait-positive', armor, 'passed', scenario), /selected=1 passed=1 failed=0/)
  appendFileSync(join(copy, 'frontend/src/components/agent-armor-view-layout.css'),
    '\nhtml::after { content: "x"; position: absolute; left: 200vw; top: 0; pointer-events: none; }\n')
  const negative = await probe('portrait-negative', armor, 'failed', scenario)
  assert.match(negative, /page-level horizontal overflow/)
  assert.match(negative, /selected=1 passed=0 failed=1/)
  assert.match(await probe('empty', armor, 'failed', ['nonexistent-preflight-scenario']), /no scenario matches/)
} finally {
  rmSync(parent, { recursive: true, force: true, maxRetries: 3 })
}
