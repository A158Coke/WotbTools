#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { digest, git, identify, isolate, problem, rules, unchanged } from './ci/preflight/identity.mjs'
import { libraries, routes } from './ci/preflight/routes.mjs'
import { checks, conclude } from './ci/preflight/checks.mjs'
import { capabilities, configureDeployment, packageVersion } from './ci/preflight/process.mjs'
import { readiness, run, skip } from './ci/preflight/runner.mjs'

const root = realpathSync(resolve(import.meta.dirname, '..'))
const usage = 'node scripts/pr-preflight.mjs (plan --mode quick|prepush | quick | prepush) --base REF [--owner business_api] [--event pull_request|workflow_dispatch] [--json] [quick only: --check armor-mobile --tests frontend/file.test.js ...]'
function options() {
  const { values, positionals, tokens } = parseArgs({ allowPositionals: true, tokens: true, options: {
    owner: { type: 'string' }, base: { type: 'string' }, mode: { type: 'string' }, event: { type: 'string', default: 'pull_request' },
    json: { type: 'boolean' }, check: { type: 'string' }, tests: { type: 'string', multiple: true, default: [] },
  } })
  const single = tokens.filter(t => t.kind === 'option' && t.name !== 'tests').map(t => t.name)
  const plan = positionals[0] === 'plan'
  const mode = plan ? values.mode : positionals[0]
  if (new Set(single).size !== single.length || positionals.length !== 1 || !values.base ||
      values.owner !== undefined && values.owner !== 'business_api' ||
      !['quick', 'prepush'].includes(mode) || !plan && values.mode ||
      !['pull_request', 'workflow_dispatch'].includes(values.event) ||
      values.check !== undefined && values.check !== 'armor-mobile' ||
      mode !== 'quick' && (values.check || values.tests.length) ||
      values.tests.some(p => !p.startsWith('frontend/') || p.includes('\\') || p.split('/').includes('..') ||
        !/\.(test|spec)\.[cm]?[jt]sx?$/.test(p) || !existsSync(join(root, p)) || !lstatSync(join(root, p)).isFile()))
    throw problem('usage', usage, 3)
  return { ...values, plan, mode }
}

function outputDirectory() {
  for (const p of ['tmp', 'tmp/pr-preflight']) {
    const path = join(root, p)
    if (!existsSync(path)) mkdirSync(path)
    if (realpathSync(path) !== realpathSync(root) + path.slice(root.length)) throw problem('unsafe_output', path)
  }
  git(root, 'check-ignore', '-q', '--', 'tmp/pr-preflight/report.json')
  return mkdtempSync(join(root, 'tmp/pr-preflight/run-'))
}

function summary(r) {
  const i = r.input
  return [r.kind + ' ' + r.mode + ' ' + r.localProfileStatus,
    i && JSON.stringify(i), 'Owners ' + JSON.stringify(r.owners), 'Environment ' + JSON.stringify(r.environment),
    ...r.checks.map(c => [c.checkId, c.status, c.reasonCode, c.cwd, c.executable, ...c.argv.map(a => JSON.stringify(a)),
      c.logPath && 'log=' + c.logPath, c.rawExitCode !== null && 'exit=' + c.rawExitCode,
      c.dependencyIds.length ? 'requires=' + c.dependencyIds : '', c.remediation].filter(Boolean).join(' ')),
    r.httpContract && 'HTTP ' + JSON.stringify(r.httpContract),
    ...r.checks.filter(c => c.maven).map(c => 'Maven ' + JSON.stringify(c.maven,
      (key, value) => key === 'suites' ? value.length : value)),
    r.error && r.error.reasonCode + ' ' + r.error.message, 'Coverage ' + r.coverage + '. Remote base freshness, review and latest PR Required Gate remain unverified.',
    r.directory, 'Exit ' + r.exitCode].filter(Boolean).join('\n')
}

const start = Date.now()
const report = { schemaVersion: 1, kind: process.argv[2] === 'plan' ? 'plan' : 'run',
  startedAt: new Date().toISOString(), localProfileStatus: 'running', remoteValidation: 'required/unverified',
  checks: [], unsupportedOwners: [], coverage: 'unknown', exitCode: null }
function persist() {
  report.durationMs = Date.now() - start
  if (!report.directory) return
  for (const [name, data] of [['summary.txt', summary(report)], ['report.json', JSON.stringify(report, null, 2)]]) {
    const path = join(report.directory, name)
    writeFileSync(path + '.tmp', data + '\n')
    renameSync(path + '.tmp', path)
  }
}

const controller = new AbortController()
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => controller.abort())
async function main() {
  let temp
  try {
    let opts
    try { opts = options() } catch (e) { throw problem('usage', e.message, 3) }
    report.kind = opts.plan ? 'plan' : 'run'
    report.mode = opts.mode
    if (!opts.plan) report.directory = outputDirectory()
    persist()
    if (Number(process.versions.node.split('.')[0]) !== 24) throw problem('missing_tool', 'Use Node 24')
    const input = report.input = identify(root, opts)
    const dirty = opts.mode === 'prepush' && input.dirty
    if (dirty) report.blockers = ['dirty_worktree']
    if (dirty && !opts.plan) throw problem('dirty_worktree', 'Use quick or commit the intended changes first')
    // A dirty projected plan must not silently consume uncommitted routing/config changes.
    const read = p => {
      if (opts.mode === 'quick') return readFileSync(join(root, p), 'utf8')
      try { return git(root, 'show', input.headSha + ':' + p) }
      catch { throw problem(dirty ? 'dirty_worktree' : 'input_unavailable', 'Missing committed input ' + p) }
    }
    report.environment = capabilities(root)
    const lib = libraries(root)
    report.owners = routes(lib, read(rules[0]), input.changes, read('.github/workflows/ci-gate.yml'))
    if (opts.owner) (report.owners[opts.owner] ??= []).push({ reason: 'explicit' })
    const owners = Object.keys(report.owners)
    report.unsupportedOwners = owners.filter(o => !['frontend', 'business_api'].includes(o))
    report.coverage = report.unsupportedOwners.length ? 'mixed_or_unsupported' : opts.mode === 'quick' ? 'partial' : 'v1_local'
    report.ruleDigests = Object.fromEntries(rules.map(p => [p, digest(read(p))]))
    const pin = JSON.parse(read('frontend/package.json')).packageManager.match(/^pnpm@([^+]+)/)[1]
    report.environment.requiredPnpm = pin
    const catalog = JSON.parse(read('scripts/ci/preflight/frontend.json'))
    report.checks = checks(opts, input, owners, catalog, JSON.parse(read('scripts/ci/business-api.json')))
    configureDeployment(report.checks, report.environment, root, process.env.WOTB_PREFLIGHT_WSL_DISTRO)
    for (const row of report.checks.filter(c => c.requiredByLocalProfile)) {
      const issue = readiness(row, report.environment, pin)
      if (issue) skip(row, ...issue)
    }
    report.remoteRequired = report.checks.filter(c => ['outside_v1_owner', 'remote_required'].includes(c.reasonCode)).map(c => c.checkId)
    if (dirty) throw problem('dirty_worktree', 'Projected HEAD only. Commit intended changes before prepush.')
    if (opts.plan) {
      unchanged(root, opts, input)
      return
    }
    persist()
    temp = mkdtempSync(join(tmpdir(), 'wotb-preflight-'))
    const copy = join(temp, 'repo')
    isolate(root, copy, input)
    unchanged(root, opts, input)
    for (const p of rules) {
      const content = opts.mode === 'prepush' ? git(copy, 'show', 'HEAD:' + p) : readFileSync(join(copy, p), 'utf8')
      if (digest(content) !== report.ruleDigests[p]) throw problem('snapshot_changed', 'Rules changed: ' + p)
    }
    const install = report.checks.find(c => c.checkId === 'install')
    if (install.requiredByLocalProfile) {
      report.environment.pnpm = packageVersion(copy)
      const issue = readiness(install, report.environment, pin)
      if (issue) skip(install, ...issue)
    }
    await run(report, copy, report.directory, controller.signal, persist)
    unchanged(root, opts, input)
  } catch (e) {
    report.error = { reasonCode: e.reason || e.code || 'internal', message: e.message, exit: e.exit || (e.code === 'ENOENT' ? 2 : 3) }
  } finally {
    try { if (temp) rmSync(temp, { recursive: true, maxRetries: 3 }) }
    catch (e) { report.error = { reasonCode: 'cleanup', message: e.message, exit: 3 } }
    if (controller.signal.aborted) report.error = { reasonCode: 'interrupted', message: 'Interrupted', exit: 130 }
    if (report.error) for (const row of report.checks.filter(c => ['planned', 'running'].includes(c.reasonCode)))
      skip(row, report.error.reasonCode, report.error.message)
    conclude(report)
    report.finishedAt = new Date().toISOString()
    try { persist() } catch (e) { report.error = { reasonCode: 'report_write', message: e.message, exit: 3 }; conclude(report) }
    console.log(process.argv.includes('--json') ? JSON.stringify(report) : summary(report))
    process.exitCode = report.exitCode
  }
}
if (process.argv.includes('--help')) console.log(usage)
else await main()
