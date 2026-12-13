import { problem } from './identity.mjs'

export const browser = id => /^(browser-|test-browser-|test-shader-)/.test(id)
const dir = 'scripts/ci/preflight/'
const hygiene = 'scripts/ci/check-repository-hygiene.sh'

export function checks(opts, input, owners, catalog, backend) {
  const quick = opts.mode === 'quick'
  const fe = owners.includes('frontend')
  const ba = owners.includes('business_api')
  const contract = fe || ba
  const extra = opts.check === 'armor-mobile'
  const rows = []
  function add(checkId, [cwd, executable, ...argv], dependencyIds = [], {
    owner = 'global', applies = true, fast = false, remote, inputKind = input.sourceKind,
  } = {}) {
    if (rows.some(r => r.checkId === checkId) || dependencyIds.some(id => !rows.some(r => r.checkId === id)))
      throw problem('invalid_catalog', checkId, 3)
    const required = applies && !remote && (!quick || fast)
    rows.push({ checkId, owner, applicable: applies, requiredByLocalProfile: required,
      inputKind, inputIdentity: input.workspaceHash || input.headTreeOid,
      cwd, executable, argv, dependencyIds, timeoutMs: checkId.startsWith('test-') ? 600000 : 1800000,
      status: applies ? 'not_run' : 'not_applicable',
      reasonCode: !applies ? 'outside_scope' : remote || (required ? 'planned' : 'profile_quick'),
      rawExitCode: null, durationMs: 0, logPath: null, artifactPaths: [],
      remediation: remote ? 'Confirm on latest PR head in CI' : '' })
  }
  add('plan-policy', ['.', 'bash', hygiene, '--plan-only'])
  add('hygiene', ['.', 'bash', hygiene])
  add('scanner', ['.', 'python3', 'scripts/ci/test-source-lines.py'])
  add('merge', ['.', 'bash', dir + 'merge.sh'])
  const scan = ['.', 'python3', 'scripts/ci/check-source-lines.py', '--base', input.baseSha, '--head']
  add('scan-head', [...scan, input.headSha], ['scanner'])
  add('scan-merge', [...scan, '@merge'], ['scanner', 'merge'], { inputKind: 'merge' })
  add('allowlists', ['.', 'bash', dir + 'allowlists.sh'], ['merge'], { inputKind: 'both' })
  // Run before frontend installation/build, so no local dist can enter the reactor.
  const java = { owner: 'business_api', applies: ba }
  add('maven-version', ['java', 'mvn', '--version'], [], java)
  rows.at(-1).timeoutMs = 30000
  add('maven-verify', backend['maven-verify'], ['maven-version'], java)
  if (ba) rows.at(-1).maven = { requirements: 'JDK 25, Maven [3.9.0,4.0.0-alpha), Testcontainers, Python 3', tools: 'not_probed' }
  add('install', ['frontend', 'pnpm', 'install', '--frozen-lockfile', '--offline', '--package-import-method=copy'],
    [], { fast: contract || extra || opts.tests.length > 0 })
  add('duplicate-tests', ['frontend', 'pnpm', 'run', 'test:jscpd'], ['install'])
  add('validator-tests', ['frontend', 'node', '--test', 'scripts/test-validate-jscpd-report.mjs'], ['install'])
  add('duplicates', ['frontend', 'bash', '../' + dir + 'duplicates.sh'], ['install'])
  add('wasm', ['.', 'bash', 'scripts/fetch-agent-wasm.sh'], [], { owner: 'frontend', applies: fe || extra, fast: extra })
  add('preflight-tests', ['.', 'node', '--test', 'scripts/ci/preflight/tests/*.test.mjs'], ['install'],
    { owner: 'frontend', applies: fe, fast: fe && input.changes.some(c => (c.path.includes('preflight') || c.path.startsWith('scripts/testing/'))) })

  if (quick) {
    const sources = input.changes.filter(c => c.status !== 'D' && /^frontend\/src\/.*\.(vue|[cm]?[jt]sx?)$/.test(c.path))
      .map(c => c.path.slice(9))
    const selected = [...new Set([...opts.tests.map(p => p.slice(9)), ...sources.filter(p => /\.(test|spec)\./.test(p))])]
    const related = sources.filter(p => !selected.includes(p))
    const targeted = (id, args, paths) => add(id, ['frontend', 'pnpm', 'exec', 'vitest', ...args,
      '--reporter=json', '--outputFile=../' + id + '.json', ...paths.map(p => './' + p)],
      ['install'], { owner: 'frontend', fast: true })
    if (selected.length) targeted('selected', ['run'], selected)
    if (related.length) targeted('related', ['related', '--run'], related)
    if (fe && !related.length && !selected.length)
      add('selection', ['frontend', null], [], { owner: 'frontend', fast: true })
  }
  for (const [id, command] of Object.entries(catalog)) {
    const armor = extra && id.startsWith('browser-armor-mobile-')
    const api = id.startsWith('api-')
    const deps = command[0] === 'frontend' ? ['install'] : []
    if (['verify-agent-wasm-dist', 'check-bundle-separation'].includes(id)) deps.push('build')
    if (id === 'build' || id.startsWith('browser-interaction-')) deps.push('wasm')
    add(id, command.map(v => v === '@base' ? input.baseSha : v), deps, {
      owner: api && !fe && contract ? 'business_api' : 'frontend', applies: api ? contract : fe || armor,
      fast: armor || ['lint-css', 'typecheck', 'check-typescript-baseline', 'api-lint', 'api-fixture'].includes(id),
    })
  }
  add('api-runtime', backend['api-runtime'], ['install'], { owner: 'business_api', applies: ba && !fe })
  if (ba) add('business-api-image-readiness', [null, null], [], { owner: 'business_api', remote: 'remote_required' })
  for (const owner of owners.filter(x => !['frontend', 'business_api'].includes(x)))
    add('owner-' + owner, [null, null], [], { owner, remote: 'outside_v1_owner' })
  for (const id of ['pr-identity', 'pr-files', 'upload-artifacts', 'required-gate', 'review',
    ...fe ? ['release-download', 'docker-build', 'image-payload', 'manual-device-if-needed'] : []])
    add(id, [null, null], [], { remote: 'remote_required' })
  return rows
}

export function conclude(report) {
  const byId = id => report.checks.find(c => c.checkId === id)
  if (byId('api-lint')?.applicable) {
    const runtime = byId('api-runtime').applicable ? 'api-runtime' : 'test'
    const ids = ['api-lint', 'api-check', 'api-fixture', runtime]
    const statuses = ids.map(id => byId(id).status)
    report.httpContract = { owner: byId('api-lint').owner, checkIds: ids,
      status: statuses.includes('failed') ? 'failed' : statuses.every(s => s === 'passed') ? 'passed' : 'not_run' }
  }
  const required = report.checks.filter(c => c.requiredByLocalProfile)
  const failed = required.some(c => c.status === 'failed')
  const missing = required.some(c => c.status !== 'passed')
  const plan = report.kind === 'plan'
  const error = report.error?.exit
  if (error) report.localProfileStatus = 'incomplete'
  else if (plan) report.localProfileStatus = 'planned'
  else if (failed) report.localProfileStatus = 'failed'
  else if (missing) report.localProfileStatus = 'incomplete'
  else report.localProfileStatus = required.length ? 'passed' : 'no_local_checks'
  report.exitCode = error === 130 || error === 3 ? error : failed ? 1 : error ||
    (!plan && (missing || report.unsupportedOwners.length) ? 2 : 0)
}
