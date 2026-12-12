import backend from '../../business-api.json' with { type: 'json' }
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { checks, browser } from '../checks.mjs'
import { libraries, routes } from '../routes.mjs'
import { configureDeployment } from '../process.mjs'
import { readiness } from '../runner.mjs'

const root = resolve(import.meta.dirname, '../../../..')
const read = p => readFileSync(resolve(root, p), 'utf8')
const lib = libraries(root)
const gate = read('.github/workflows/ci-gate.yml')
const filters = read('.github/ci-owner-paths.yml')
const workflow = lib.yaml.parse(read('.github/workflows/ci-frontend.yml'))
const catalog = lib.yaml.parse(read('scripts/ci/preflight/frontend.json'))
const scripts = JSON.parse(read('frontend/package.json')).scripts
const plan = (owners, commands = catalog) => checks({ mode: 'prepush', tests: [] },
  { changes: [], baseSha: 'B', headSha: 'H' }, owners, commands, backend)
const route = path => Object.keys(routes(lib, filters, [{ path }], gate)).sort()

test('actual owner rules, dot paths, shared inputs, ordinary docs and unsupported combinations', () => {
  assert.deepEqual(route('docs/README.md'), [])
  assert.ok(route('HISTORY.md').includes('frontend'))
  assert.deepEqual(route('frontend/.hidden/file'), ['frontend'])
  assert.deepEqual(route('scripts/testing/probe-manifest.json'), ['frontend'])
  assert.deepEqual(route('docs/research/testing/2026-11-11-ledger-stats.md'), ['frontend'])
  assert.deepEqual(route('scripts/pr-preflight.mjs'), ['deployment', 'frontend'])
  assert.deepEqual(route('frontend/src/platform/nativeBridgeContract.js'), ['android', 'frontend'])
  assert.deepEqual(route('deploy/agent/source.json'), ['android', 'frontend', 'windows'])
  assert.ok(route('desktop/windows/hosted.cjs').includes('windows'))
  assert.ok(route('frontend/src/platform/windowsAuthProvider.ts').includes('windows'))
  const shared = route('common/fixtures/replays/example.wotbreplay')
  assert.deepEqual(shared, ['business_api', 'frontend'])
  const mixed = plan(shared)
  assert.equal(mixed.filter(r => r.checkId === 'api-check' && r.requiredByLocalProfile).length, 1)
  assert.ok(mixed.some(r => r.checkId === 'business-api-image-readiness' && r.reasonCode === 'remote_required'))
  assert.ok(plan([]).find(r => r.checkId === 'hygiene').requiredByLocalProfile)
  assert.equal(plan([]).find(r => r.checkId === 'build').status, 'not_applicable')
  for (const bad of ['', 'foo: [', filters + '\nunknown: [x]', filters.replace('frontend:', 'frontend: &alias'),
    filters.replace('frontend:', 'frontend: {}')]) assert.throws(() => routes(lib, bad, [], gate))
})

test('Business API inputs use CI rules and a single HTTP runtime owner', () => {
  const ba = 'business_api', ai = 'ai_service', fe = 'frontend'
  for (const [path, owners] of [
    ['java/wotb-web/README.md', [ba]], ['java/wotb-web/src/F.java', [ba]],
    ['java/wotb-core/src/F.java', [ai, ba]], ['java/wotb-ai/src/F.java', [ai, ba]],
    ['java/pom.xml', [ai, ba]], ['java/settings-ci.xml', [ai, ba, 'keycloak']],
    ['java/src/it/lombok-ban/verify.groovy', [ai, ba]], ['java/src/it/lombok-ban/invoker.properties', [ai, ba]],
    ['scripts/ci/business-api.json', [ba, 'deployment']], ['scripts/ci/preflight/leaf.py', [ba, 'deployment', fe]],
    ['scripts/ci/unrelated.sh', ['deployment']], ['contracts/http/openapi.yaml', [ai, ba, fe]],
    ['frontend/src/F.vue', [fe]], ['docs/README.md', []], ['docs/architecture/TECHNICAL_EVOLUTION.md', [fe]],
    ['docs/WotBTools_League_Rating_V6.md', [fe]], ['common/fixtures/replays/f', [ba, fe]],
    ['common/fixtures/tabular/f', [ba, fe]], ['common/fixtures/tournament/f', [ba, fe]],
    ['common/fixtures/replay-facts/f', [ai, ba]], ['common/tankopedia-tier1.json', [ai, ba, fe, 'python']],
    ['common/crew-skills.json', ['python']],
  ]) {
    assert.deepEqual(route(path), owners, path)
    const rows = plan(route(path))
    const active = id => rows.find(c => c.checkId === id).requiredByLocalProfile
    assert.equal(active('maven-verify'), owners.includes(ba), path)
    assert.equal(active('maven-version'), owners.includes(ba), path)
    assert.equal(active('api-runtime'), owners.includes(ba) && !owners.includes(fe), path)
    assert.equal(active('test'), owners.includes(fe), path)
    assert.equal(active('api-check'), owners.includes(fe) || owners.includes(ba), path)
    assert.deepEqual(rows, plan(route(path)))
  }
  const baSteps = lib.yaml.parse(read('.github/workflows/ci-business-api.yml')).jobs.http_contract.steps
  const commands = baSteps.slice(-4).map(s => s.run)
  const local = plan([ba]).filter(r => r.checkId.startsWith('api-'))
  assert.deepEqual(local.map(r => [r.executable, ...r.argv].join(' ')), [
    ...commands.slice(0, 3), 'pnpm exec vitest run src/api/contract-runtime.test.ts',
  ])
  assert.ok(local.every(r => r.requiredByLocalProfile && r.cwd === 'frontend'))
  const quick = checks({ mode: 'quick', tests: [] }, { changes: [] }, [ba], catalog, backend)
  for (const row of quick.filter(c => c.checkId.startsWith('maven-')))
    assert.equal(row.reasonCode, 'profile_quick')
})

// Independent expectations from the original workflow. Never execute workflow text.
function verify(w, commands) {
  const local = plan(['frontend'], commands)
  const seen = [], leaves = []
  assert.deepEqual(Object.keys(w.jobs), ['frontend', 'browser-gates', 'browser-fast', 'browser-medium'])
  assert.equal(w.jobs['browser-gates'].strategy['fail-fast'], false)
  for (const [name, job] of Object.entries(w.jobs)) {
    assert.equal(job['timeout-minutes'], 30)
    assert.equal(job.if, undefined)
    assert.equal(job['continue-on-error'], undefined)
    assert.equal(job.steps[0].with.ref, '${{ inputs.head_sha }}')
    const setup = []
    for (const step of job.steps) {
      assert.equal(step['continue-on-error'], undefined)
      if (step.uses) {
        assert.equal(step.if, undefined)
        setup.push(step.uses.split('@')[0])
        if (step.uses.startsWith('actions/setup-node')) assert.equal(step.with['node-version'], '24')
        continue
      }
      const cwd = step['working-directory'] || '.'
      const run = step.run.trim()
      const fast = ['browser-fast', 'browser-medium'].includes(name) && run.includes('leaf.py')
      assert.equal(step.if, fast ? "${{ !cancelled() && steps.wasm.outcome == 'success' }}" : undefined)
      if (run === 'pnpm install --frozen-lockfile') { assert.equal(cwd, 'frontend'); setup.push('install'); continue }
      if (run === 'bash scripts/fetch-agent-wasm.sh') { assert.equal(cwd, '.'); setup.push('wasm'); continue }
      if (run === 'node --test scripts/ci/preflight/tests/*.test.mjs') { setup.push('self'); continue }
      if (step.name === 'Production Docker build and payload baseline' && run.includes('docker build')) {
        setup.push('docker'); continue
      }
      const prefix = 'python3 ' + (cwd === '.' ? '' : '../') + 'scripts/ci/preflight/leaf.py '
      const lines = run.split('\n')
      const last = lines.pop()
      assert.ok(last.startsWith(prefix), 'Unmapped CI step ' + run)
      const ref = last.slice(prefix.length)
      const baseline = ref === 'check-typescript-baseline'
      assert.deepEqual(lines, baseline ? ['git fetch --no-tags --depth=1 origin "$BASE_SHA"'] : [])
      assert.deepEqual(step.env, baseline ? { BASE_SHA: '${{ inputs.base_sha }}' } : undefined)
      const ids = ref === '${{ matrix.gate.check }}' ? job.strategy.matrix.gate.map(g => g.check) : [ref]
      for (const id of ids) {
        const row = local.find(r => r.checkId === id)
        assert.ok(row?.requiredByLocalProfile, id)
        assert.equal(row.cwd, cwd)
        assert.equal(row.timeoutMs, (step['timeout-minutes'] || job['timeout-minutes']) * 60000)
        if (row.executable === 'pnpm') assert.ok(scripts[row.argv[row.argv[0] === 'run' ? 1 : 0]])
        seen.push(id)
        leaves.push([name, cwd, row.executable, ...row.argv].join(' '))
      }
    }
    assert.deepEqual(setup, ['actions/checkout', 'pnpm/action-setup', 'actions/setup-node', 'install',
      ...name === 'frontend' ? ['self', 'wasm', 'docker'] : ['wasm']])
  }
  assert.deepEqual(seen.sort(), Object.keys(commands).sort())
  assert.deepEqual(leaves, read('scripts/ci/preflight/tests/original-commands.txt').trim().split(/\r?\n/))
  assert.equal(local.filter(r => browser(r.checkId)).length, 27)
}

test('CI consumes every local frontend leaf with original argv, cwd and shards', () => verify(workflow, catalog))
test('optional Windows deployment checks use the same leaves and require tools inside WSL', () => {
  const rows = plan(['frontend'])
  const original = structuredClone(rows)
  const tools = { platform: 'win32', yaml: 'native' }
  const unexpected = () => assert.fail('unexpected WSL probe')
  configureDeployment(rows, tools, root, '', unexpected)
  configureDeployment(rows, { platform: 'linux' }, root, 'Ubuntu', unexpected)
  assert.deepEqual(rows, original)
  configureDeployment(rows, tools, root, 'Ubuntu', (_, args) => args.includes('-c') ? null : 'available')
  const changed = rows.filter(r => r.executable === 'wsl.exe')
  assert.deepEqual(changed.map(r => r.checkId), ['test_frontend_builder', 'test_frontend_image_identity'])
  for (const row of changed) {
    assert.deepEqual(row.argv.slice(0, 5), ['--distribution', 'Ubuntu', '--cd', '@checkout', '--exec'])
    assert.deepEqual(row.argv.slice(-2), catalog[row.checkId].slice(1))
  }
  assert.equal(readiness(changed[0], tools), undefined)
  assert.equal(readiness(changed[1], tools)[0], 'missing_tool')
  tools.wsl.python3 = null
  assert.equal(readiness(changed[0], tools)[0], 'missing_tool')
})

test('unmapped steps, missing shards, changed parameters, cwd and relaxed failures are rejected', () => {
  for (const mutate of [
    w => w.jobs.frontend.steps.push({ run: 'new gate' }),
    w => w.jobs['browser-gates'].strategy.matrix.gate.pop(),
    w => w.jobs['browser-gates'].strategy.matrix.gate.push({ check: 'unknown' }),
    w => { w.jobs.frontend.steps[1]['working-directory'] = 'frontend' },
    w => { w.jobs.frontend.steps[1]['continue-on-error'] = true },
    w => { w.jobs.frontend.steps[1].if = 'false' },
    (_, c) => { c['browser-armor-mobile-2'][5] = '1/4' },
  ]) {
    const w = structuredClone(workflow), c = structuredClone(catalog)
    mutate(w, c)
    assert.throws(() => verify(w, c))
  }
})

test('global CI and docs-only prepush retain history, fork-point, double scans and independent tests', () => {
  const rows = plan([])
  const command = (id, replacements = {}) => {
    const row = rows.find(c => c.checkId === id)
    assert.equal(row.requiredByLocalProfile, true)
    return [row.executable, ...row.argv.map(a => replacements[a] || a)].join(' ')
  }
  const jobs = lib.yaml.parse(gate).jobs
  assert.ok(jobs.pr_identity.steps.some(s => s.run === command('plan-policy')))
  const quality = jobs.source_quality.steps.filter(s => s.run).map(s => s.run.trim())
  assert.deepEqual(quality, ['test "$(git rev-parse HEAD)" = "$HEAD_SHA"', command('hygiene'),
    command('install').split(' --offline')[0], command('duplicate-tests') + '\n' + command('validator-tests'), command('duplicates')])
  const zero = lib.yaml.parse(read('.github/actions/zero-debt/action.yml')).runs.steps
  const step = id => zero.find(s => s.id === id)
  assert.equal(step('scanner_self_test').run, command('scanner'))
  assert.equal(step('merge_candidate').run, command('merge'))
  assert.equal(step('scan_candidate').run, command('scan-head', { B: '"$BASE_SHA"', H: '"$HEAD_SHA"' }))
  assert.equal(step('scan_merge').run, command('scan-merge', { B: '"$BASE_SHA"', '@merge': '"$MERGE_SHA"' }))
  assert.equal(zero.at(-1).run, command('allowlists'))
  assert.equal(zero.filter(s => s.run).length, 6)
  assert.deepEqual(rows.find(c => c.checkId === 'scan-head').dependencyIds, ['scanner'])
  assert.deepEqual(rows.find(c => c.checkId === 'scan-merge').dependencyIds, ['scanner', 'merge'])
})

test('quick adds all armor shards, explicit and related tests without enabling generators', () => {
  const rows = checks({ mode: 'quick', check: 'armor-mobile', tests: ['frontend/src/a.test.js'] },
    { changes: [{ path: 'frontend/src/中文 file.vue', status: 'M' }] }, ['frontend'], catalog, backend)
  const active = rows.filter(c => c.requiredByLocalProfile)
  assert.deepEqual(active.filter(c => browser(c.checkId)).map(c => c.argv.at(-1)), ['1/4', '2/4', '3/4', '4/4'])
  assert.equal(active.find(c => c.checkId === 'selected').argv.at(-1), './src/a.test.js')
  assert.equal(active.find(c => c.checkId === 'related').argv.at(-1), './src/中文 file.vue')
  assert.equal(rows.find(c => c.checkId === 'api-check').reasonCode, 'profile_quick')
})
