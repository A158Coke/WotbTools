import backend from '../../business-api.json' with { type: 'json' }
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { checks, conclude } from '../checks.mjs'
import { prepareMaven } from '../business-api.mjs'
import { run } from '../runner.mjs'

const expected = ['--batch-mode', '--no-transfer-progress', '-s', 'settings-ci.xml',
  '-Dmaven.repo.local=.m2repo', '-pl', 'wotb-web', '-am', 'verify']
const ci = resolve(import.meta.dirname, '../..')
const posix = { skip: process.platform === 'win32' }

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'business api '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content, { mode: 0o755 })
  }
  put('java/settings-ci.xml', '<settings/>')
  put('frontend/package.json', '{}')
  put('bin/javac', '')
  mkdirSync(join(root, 'scripts/ci/preflight'), { recursive: true })
  copyFileSync(join(ci, 'preflight/surefire.py'), join(root, 'scripts/ci/preflight/surefire.py'))
  const mock = (cmd, body) => put('bin/' + cmd, '#!' + process.execPath + '\n' + body)
  const before = process.env
  process.env = { PATH: join(root, 'bin') + ':' + before.PATH, HOME: root, MAVEN_SKIP_RC: '1' }
  t.after(() => { process.env = before })
  return { root, put, mock }
}

function suite(detail = '') {
  return '<testsuite name="Suite" tests="1" errors="' + Number(detail.includes('<error')) +
    '" failures="' + Number(detail.includes('<failure')) + '" skipped="' + Number(detail.includes('<skipped')) +
    '"><testcase classname="Suite" name="case">' + detail + '</testcase></testsuite>'
}

async function verify(t, { java = '25.0.1', maven = '3.9.9', code = 0, xml = suite(), message = 'BUILD FAILURE',
  invoker = '<build-job project="lombok-ban/pom.xml" result="success"/>',
  spotbugs = {}, before, fe = false, runtime = true, http = true, timeout, missing, abort, versionExit = 0 } = {}) {
  const { root, put, mock } = fixture(t)
  const out = join(root, 'logs')
  mkdirSync(out)
  if (!missing) mock('mvn', `
    const fs = require('node:fs')
    if (process.argv[2] === '--version') {
      console.log('Apache Maven ${maven} (test)')
      console.log('Java version: ${java}, vendor: test, runtime: ' + process.env.HOME)
      process.exit(${versionExit})
    }
    fs.writeFileSync('../argv.json', JSON.stringify([process.cwd(), ...process.argv.slice(2)]))
    console.log(${JSON.stringify(message)})
    const invoker = ${JSON.stringify(invoker)}
    if (invoker !== null) {
      fs.mkdirSync('target/invoker-reports', { recursive: true })
      fs.writeFileSync('target/invoker-reports/BUILD-lombok-ban.xml', invoker)
    }
    const bugs = { 'wotb-core': '<BugCollection/>', 'wotb-web': '<BugCollection/>', ...${JSON.stringify(spotbugs)} }
    if (${JSON.stringify(xml)}) for (const module of ['wotb-core', 'wotb-web']) {
      const reports = module + '/target/surefire-reports'
      fs.mkdirSync(reports, { recursive: true })
      if (bugs[module] !== null) fs.writeFileSync(module + '/target/spotbugsXml.xml', bugs[module])
      fs.writeFileSync(reports + '/TEST-Suite.xml', ${JSON.stringify(xml)})
    }
    ${timeout || abort ? 'setInterval(() => {}, 1000)' : 'process.exit(' + code + ')'}
  `)
  if (missing) process.env.PATH = join(root, 'bin')
  mock('pnpm', runtime ? "console.log(' ✓ src/api/contract-runtime.test.ts (2 tests)')" : '')
  before?.(put)
  const owners = ['business_api', ...fe ? ['frontend'] : []]
  const catalog = JSON.parse(readFileSync(join(ci, 'preflight/frontend.json')))
  const rows = checks({ mode: 'prepush', tests: [] }, { changes: [] }, owners, catalog, backend)
  const row = id => rows.find(c => c.checkId === id)
  const target = row('maven-verify')
  const report = { input: { baseSha: 'B', headSha: 'H' }, unsupportedOwners: [], checks: rows }
  for (const c of rows) {
    if (c.requiredByLocalProfile && !['maven-version', 'maven-verify', 'test', 'api-runtime'].includes(c.checkId))
      Object.assign(c, { status: 'passed', reasonCode: 'ok' })
  }
  if (!http) Object.assign(row('install'), { status: 'not_run', reasonCode: 'missing_tool' })
  if (timeout) target.timeoutMs = 50
  const controller = new AbortController()
  await run(report, root, out, controller.signal, () => {
    if (abort && target.reasonCode === 'running') controller.abort()
  })
  conclude(report)
  return { root, target, report, version: row('maven-version') }
}

test('CI and planner pass identical Maven argv and preserve native results, including Invoker negative logs', posix, async t => {
  const { root, target, report } = await verify(t)
  const cwd = join(root, 'java')
  const received = () => JSON.parse(readFileSync(join(root, 'argv.json')))
  assert.deepEqual(received(), [cwd, ...expected])
  for (const f of ['preflight/leaf.py', 'business-api.json'])
    copyFileSync(join(ci, f), join(root, 'scripts/ci', f))
  writeFileSync(join(root, 'bin/mvn'), '#!/bin/sh\nprintf "%s\\n" "$PWD" "$@"\nexit 19\n')
  const result = spawnSync('python3', ['../scripts/ci/preflight/leaf.py', 'maven-verify', '-DskipTests'],
    { cwd, encoding: 'utf8', env: process.env })
  assert.equal(result.status, 19, result.stderr + result.stdout.slice(0, 180))
  assert.deepEqual(result.stdout.trim().split('\n'), [cwd, ...expected])
  assert.equal(target.rawExitCode, 0)
  assert.equal(report.exitCode, 0)
  assert.equal(report.httpContract.status, 'passed')
  assert.equal(target.maven.modules['wotb-core'].tests, 1)
  assert.equal(target.maven.lombokInvoker, 'success')
  for (const module of Object.values(target.maven.modules)) assert.equal(module.spotbugsXml, true)
  assert.ok(report.checks.some(c => c.checkId === 'business-api-image-readiness' && c.status === 'not_run'))
})

test('remote jobs and unsupported owners have distinct exit semantics', () => {
  const catalog = JSON.parse(readFileSync(join(ci, 'preflight/frontend.json')))
  for (const mode of ['quick', 'prepush']) {
    for (const [owners, unsupportedOwners, exitCode] of [
      [['business_api'], [], 0],
      [['business_api', 'ai_service'], ['ai_service'], 2],
      [['android'], ['android'], 2],
    ]) {
      const rows = checks({ mode, tests: [] }, { changes: [] }, owners, catalog, backend)
      const report = { checks: rows, unsupportedOwners, kind: 'plan' }
      conclude(report)
      assert.equal(report.exitCode, 0)
      assert.deepEqual(rows.filter(c => c.reasonCode === 'outside_v1_owner').map(c => c.owner), unsupportedOwners)
      for (const row of rows.filter(c => c.requiredByLocalProfile)) row.status = 'passed'
      report.kind = 'run'
      conclude(report)
      const noChecks = mode === 'quick' && owners.includes('android')
      assert.equal(report.localProfileStatus, noChecks ? 'no_local_checks' : 'passed')
      assert.equal(report.exitCode, exitCode, mode + ' ' + owners.join(','))
    }
  }
})

test('combined Jupiter and ArchUnit reports count every actual test case', posix, async t => {
  const xml = suite().replaceAll('name="Suite"', 'name="example.Suite"')
    .replace('</testsuite>', '<testcase classname="Suite" name="rule"/></testsuite>')
  const { target, report } = await verify(t, { xml })
  assert.equal(target.maven.modules['wotb-core'].tests, 2)
  assert.equal(report.exitCode, 0)
})

test('missing or incompatible toolchain leaves verify unexecuted', posix, async t => {
  for (const opts of [{ missing: true }, { versionExit: 1 }, { java: '24' }, { java: '26' },
    { maven: '3.8.9' }, { maven: '4.0.0-alpha-1' }]) await t.test(JSON.stringify(opts), async child => {
    const { version, target, report } = await verify(child, opts)
    assert.equal(version.reasonCode, 'missing_tool')
    assert.equal(target.rawExitCode, null)
    assert.equal(report.exitCode, 2)
    assert.equal(report.httpContract.status, 'passed')
  })
})

test('failure, incomplete evidence and interruption never turn green', posix, async t => {
  for (const [label, options, reason, raw] of [
    ...['compiler', 'architecture', 'SpotBugs', 'dependency resolution', 'image pull', 'container connection']
      .map(label => [label, { code: 17, xml: '', message: label + ' BUILD SUCCESS' }, 'check_failed', 17]),
    ['failure', { xml: suite('<failure/>') }, 'test_failure', 0],
    ['error', { xml: suite('<error/>') }, 'test_failure', 0],
    ['unexpected failure element', { xml: suite('<failure/>').replace('failures="1"', 'failures="0"') }, 'test_failure', 0],
    ...['Docker unavailable', '训练房夹具缺失', 'unknown'].map(message =>
      [message, { xml: suite('<skipped message="' + message + '"/>') }, 'coverage_unproven', 0]),
    ['foreign', { xml: suite().replace('<testcase',
      '<properties><property name="basedir" value="/old/run"/></properties><testcase') }, 'coverage_unproven', 0],
    ['truncated', { xml: suite().replace('tests="1"', 'tests="2"') }, 'coverage_unproven', 0],
    ['missing', { xml: '' }, 'coverage_unproven', 0],
    ['corrupt', { xml: '<testsuite' }, 'coverage_unproven', 0],
    ['stale', { before: put => put('java/wotb-web/target/surefire-reports/TEST-old.xml', suite()) }, 'stale_inputs', null],
    ['timeout', { timeout: true }, 'timeout', null],
    ['abort', { abort: true }, 'interrupted', null],
  ]) await t.test(label, async child => {
    const { target, report } = await verify(child, options)
    assert.equal(target.rawExitCode, raw)
    assert.equal(target.reasonCode, reason)
    assert.notEqual(report.exitCode, 0)
  })
})

test('successful Maven and Surefire still require the Invoker and both SpotBugs reports', posix, async t => {
  for (const [label, options, path] of [
    ['missing Invoker', { invoker: null }, 'BUILD-lombok-ban.xml'],
    ['broken Invoker', { invoker: '<build-job' }, 'BUILD-lombok-ban.xml'],
    ['wrong Invoker project', { invoker: '<build-job project="other" result="success"/>' }, 'BUILD-lombok-ban.xml'],
    ['failed Invoker', { invoker: '<build-job project="lombok-ban/pom.xml" result="failure"/>' }, 'BUILD-lombok-ban.xml'],
    ['missing core', { spotbugs: { 'wotb-core': null } }, 'wotb-core/target/spotbugsXml.xml'],
    ['missing web', { spotbugs: { 'wotb-web': null } }, 'wotb-web/target/spotbugsXml.xml'],
    ['broken SpotBugs', { spotbugs: { 'wotb-core': '<BugCollection' } }, 'wotb-core/target/spotbugsXml.xml'],
    ['wrong SpotBugs root', { spotbugs: { 'wotb-web': '<testsuite/>' } }, 'wotb-web/target/spotbugsXml.xml'],
  ]) await t.test(label, async child => {
    const { target, report } = await verify(child, options)
    assert.equal(target.rawExitCode, 0)
    assert.equal(target.status, 'not_run')
    assert.equal(target.reasonCode, 'coverage_unproven')
    assert.ok(target.maven.gaps.some(gap => gap.includes(path)))
    assert.equal(report.localProfileStatus, 'incomplete')
    assert.equal(report.exitCode, 2)
    assert.equal(report.httpContract.status, 'passed')
  })
})

test('refuses to reuse a log from another run', posix, async t => {
  await assert.rejects(verify(t, { before: put => put('logs/maven-verify.log', 'BUILD SUCCESS') }),
    { code: 'EEXIST' })
})

test('Maven and shared runtime results are independent', posix, async t => {
  for (const [opts, status, http] of [
    [{ fe: true }, 'passed', 'passed'],
    [{ fe: true, runtime: false }, 'passed', 'not_run'],
    [{ fe: true, code: 1 }, 'failed', 'passed'],
    [{ fe: true, http: false }, 'passed', 'not_run'],
  ]) await t.test(JSON.stringify(opts), async child => {
    const { target, report } = await verify(child, opts)
    assert.equal(target.status, status)
    assert.equal(report.httpContract.status, http)
    assert.equal(report.exitCode === 0, http === 'passed' && status === 'passed')
    assert.deepEqual(report.httpContract.checkIds, ['api-lint', 'api-check', 'api-fixture', 'test'])
  })
})

test('coverage overrides identify the source without leaking option values', t => {
  const { root, put } = fixture(t)
  const env = { HOME: root }
  const prepare = opts => prepareMaven(root, env, { MAVEN_SKIP_RC: '1', ...opts })
  for (const key of ['MAVEN_ARGS', 'MAVEN_OPTS', 'JAVA_TOOL_OPTIONS', 'JDK_JAVA_OPTIONS', '_JAVA_OPTIONS']) {
    for (const value of ['-fn', '--fail-never', '-DskipTests', '-Dtest=One', '-Dgroups=unit',
      '-Dmaven.test.failure.ignore=true', '-Dspotbugs.threshold=Low', '-Denforcer.skip=true',
      '-Dinvoker.skip', '-pl wotb-ai', 'install', '-Dtoken=secret']) {
      const result = prepare({ [key]: value })
      assert.equal(result.reason, 'maven_override')
      assert.ok(result.fix.endsWith(key))
      assert.ok(!JSON.stringify(result).includes('secret'))
    }
  }
  assert.equal(prepare({ MAVEN_OPTS: '-Xmx2g -Dhttps.proxyPort=1080' }).env.MAVEN_OPTS, '-Xmx2g -Dhttps.proxyPort=1080')
  put('seed/path/artifact.jar', 'seed')
  const seeded = prepare({ WOTB_PREFLIGHT_MAVEN_CACHE: join(root, 'seed') })
  assert.equal(seeded.cache, 'copied')
  put('java/.m2repo/path/artifact.jar', 'changed')
  assert.equal(readFileSync(join(root, 'seed/path/artifact.jar'), 'utf8'), 'seed')
  put('java/.mvn/jvm.config', '-Dspotbugs.skip=true')
  put('.mvn/maven.config', '--fail-never')
  assert.match(prepare().fix, /maven.config.*jvm.config/)
})
