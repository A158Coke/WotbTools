import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { collectMaven, prepareMaven, recordVersion } from './business-api.mjs'
import { browser } from './checks.mjs'
import { git, problem } from './identity.mjs'
import { environment, execute } from './process.mjs'

export function skip(row, reasonCode, remediation) {
  Object.assign(row, { status: 'not_run', reasonCode, remediation })
}

export function readiness(row, tools, pin) {
  const id = row.checkId
  if (id === 'selection') return ['selection_unproven', 'Supply --tests frontend/path/to/file.test.js or run prepush']
  if (id === 'install' && tools.pnpm !== pin && tools.pnpm !== 'verify_at_run')
    return ['missing_tool', 'Put pinned pnpm ' + pin + ' on PATH (native pnpm.exe on Windows)']
  if (['python3', 'bash'].includes(row.executable) && !tools[row.executable])
    return ['missing_tool', 'Install ' + row.executable + ' on PATH']
  if (['wasm', 'hygiene'].includes(id) && !tools.python3)
    return ['missing_tool', 'Install python3 on PATH']
  if (row.executable === 'wsl.exe' && (!tools.wsl.python3 || !tools.wsl.bash))
    return ['missing_tool', 'Check WOTB_PREFLIGHT_WSL_DISTRO, Bash and python3 in WSL']
  if (id === 'test_frontend_image_identity' && !(tools.wsl || tools).yaml)
    return ['missing_tool', 'Install PyYAML for python3' + (tools.wsl ? ' in WSL' : '')]
  if (browser(id) && !tools.chrome) return ['missing_tool', 'Set CHROME_BIN to Chrome/Chromium']
  if (id === 'wasm' && !tools.localZip) return ['dependency_not_ready', 'Set WOTB_AGENT_ARTIFACT_FILE to the pinned ZIP']
}

function collect(row, root, out, env, report) {
  const g = (...args) => git(root, ...args)
  const save = (name, path) => {
    copyFileSync(path, join(out, name))
    row.artifactPaths.push(name)
  }
  if (['test', 'api-runtime'].includes(row.checkId) && row.status === 'passed') {
    const log = stripVTControlCharacters(readFileSync(join(out, row.logPath), 'utf8'))
    if (!/^\s*✓ src\/api\/contract-runtime\.test\.ts \([1-9]\d* tests?\)/m.test(log))
      skip(row, 'selection_unproven', 'Verify Vitest executed the complete contract-runtime.test.ts suite')
  }
  if (row.checkId === 'merge' && row.status === 'passed') {
    const sha = readFileSync(env.GITHUB_OUTPUT, 'utf8').trim().split('=')[1]
    env.MERGE_SHA = g('rev-parse', '--verify', sha + '^{commit}')
    report.mergeCandidateTreeOid = g('rev-parse', sha + '^{tree}')
    for (const check of report.checks) {
      if (check.inputKind === 'merge') {
        check.argv = check.argv.map(a => a === '@merge' ? env.MERGE_SHA : a)
        check.inputIdentity = report.mergeCandidateTreeOid
      }
      if (check.inputKind === 'both') check.inputIdentity = [report.input.headTreeOid, report.mergeCandidateTreeOid]
    }
  }
  if (row.status === 'passed' && row.checkId.startsWith('browser-armor-mobile-')) {
    const log = readFileSync(join(out, row.logPath), 'utf8')
    const summary = log.match(/summary shard=(\d+\/\d+) selected=(\d+) passed=(\d+) failed=0\b/)
    if (!summary || summary[1] !== row.argv.at(-1) || !Number(summary[2]) || summary[2] !== summary[3])
      skip(row, 'selection_unproven', 'Expected a nonempty successful summary for this shard')
  }
  if (row.checkId === 'duplicates') {
    const file = join(root, 'tmp/jscpd-ci/ci-candidates.json')
    if (existsSync(file)) save('duplicates.json', file)
    else if (row.status === 'passed') throw problem('missing_report', 'Duplicate report missing', 3)
  }
  if (['selected', 'related'].includes(row.checkId)) {
    const file = row.checkId + '.json'
    if (existsSync(join(root, file))) {
      save(file, join(root, file))
      const data = JSON.parse(readFileSync(join(out, file)))
      row.selectedTests = data.testResults.map(t => t.name.replace(root, ''))
      if (data.numPassedTests > 0 && row.selectedTests.length) return
    }
    if (row.status === 'passed' || /No test files found/i.test(readFileSync(join(out, row.logPath), 'utf8')))
      skip(row, 'selection_unproven', 'No executed tests. Supply applicable tests or use prepush.')
  }
}

// Only called inside the disposable clone, never in the caller's worktree.
export function restoreGenerated(root, out, row) {
  // Stage new outputs too. Git writes the patch bytes directly and restore removes
  // staged additions without touching ignored dependencies needed by later checks.
  git(root, 'add', '-A', '--', '.')
  if (git(root, 'diff', '--cached', '--name-only', '-z', 'HEAD')) {
    git(root, 'diff', '--cached', '--binary', '--no-ext-diff', '--no-textconv',
      '--output=' + join(out, 'generated.patch'), 'HEAD')
    row.artifactPaths.push('generated.patch')
    row.status = 'failed'
    row.reasonCode = 'generated_diff'
    row.remediation = 'Regenerate and review generated.patch'
    git(root, 'restore', '--source=HEAD', '--staged', '--worktree', '--', '.')
  }
  if (git(root, 'status', '--porcelain')) throw problem('snapshot_changed', 'Unexpected files after generation')
}

export async function run(report, root, out, signal, persist) {
  const started = Date.now()
  const env = { ...environment(), BASE_SHA: report.input.baseSha, HEAD_SHA: report.input.headSha,
    GITHUB_OUTPUT: join(out, 'merge-output') }
  const zip = process.env.WOTB_AGENT_ARTIFACT_FILE
  const wasmEnv = zip ? { ...env, WOTB_AGENT_ARTIFACT_FILE: resolve(zip) } : env
  const verify = report.checks.find(c => c.checkId === 'maven-verify')
  let mavenEnv
  for (const row of report.checks) {
    if (!row.requiredByLocalProfile) continue
    const remaining = 6 * 3600000 - (Date.now() - started)
    const blocked = row.dependencyIds.filter(id => !report.checks.some(c => c.checkId === id && c.status === 'passed'))
    if (signal.aborted) skip(row, 'interrupted', 'Rerun')
    else if (remaining <= 0) skip(row, 'timeout', 'Total six-hour limit reached')
    else if (blocked.length && row.checkId === 'maven-verify') {
      const version = report.checks.find(c => c.checkId === 'maven-version')
      skip(row, version.reasonCode, version.remediation)
    } else if (blocked.length) skip(row, 'dependency_failed', 'Resolve ' + blocked.join(', '))
    else if (row.reasonCode === 'planned') {
      if (row.checkId === 'maven-version') {
        const prepared = prepareMaven(root, env)
        if (prepared.reason) {
          skip(row, prepared.reason, prepared.fix)
          persist()
          continue
        }
        mavenEnv = prepared.env
        verify.maven.cache = prepared.cache
      }
      const start = Date.now()
      row.startedAt = new Date(start).toISOString()
      row.logPath = row.checkId + '.log'
      row.reasonCode = 'running'
      if (row.executable === 'wsl.exe') row.argv = row.argv.map(a => a === '@checkout' ? root : a)
      persist()
      const childEnv = row.checkId.startsWith('maven-') ? mavenEnv : row.checkId === 'wasm' ? wasmEnv : env
      const result = await execute([row.executable, ...row.argv], join(root, row.cwd), childEnv,
        join(out, row.logPath), Math.min(remaining, row.timeoutMs), signal)
      Object.assign(row, result, { finishedAt: new Date().toISOString(), durationMs: Date.now() - start })
      if (result.rawExitCode === 0) row.status = 'passed'
      else if (result.reasonCode === 'missing_tool' || signal.aborted)
        skip(row, result.reasonCode, 'Check PATH and rerun')
      else {
        row.status = 'failed'
        row.remediation = 'Inspect ' + row.logPath + ' and rerun ' + row.checkId
        if (row.checkId === 'install') skip(row, 'dependency_not_ready', 'Prepare the pinned store with pnpm install --frozen-lockfile')
        if (browser(row.checkId) && /Chrome spawn failed|before publishing DevToolsActivePort|did not publish DevToolsActivePort/.test(readFileSync(join(out, row.logPath), 'utf8')))
          skip(row, 'dependency_not_ready', 'Check Chrome startup and graphics support')
      }
      if (row.checkId === 'maven-version' && !signal.aborted && result.rawExitCode !== null)
        recordVersion(row, verify, out)
      if (row.checkId === 'maven-verify' && !signal.aborted && result.rawExitCode !== null)
        await collectMaven(row, root, out, env, signal)
      if (row.checkId === 'install' && row.status === 'passed' && report.mode === 'prepush' &&
          git(root, 'status', '--porcelain'))
        throw problem('snapshot_changed', 'Dependency installation changed tracked inputs. Check the pinned pnpm distribution.')
      if (row.checkId === 'api-check') restoreGenerated(root, out, row)
      collect(row, root, out, env, report)
    }
    persist()
  }
}
