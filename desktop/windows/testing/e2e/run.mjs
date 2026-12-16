import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { supervise } from '../supervisor.mjs'
import { readJson } from '../config.mjs'
import { reportCommand } from '../diagnostics/report.mjs'
import { listening, sameAssets, reportFailure } from './artifacts.mjs'
import { atomicJson } from '../isolation.mjs'
import { ownsElectron } from './journal.mjs'
import { p2, select } from './suites.mjs'

const testing = resolve(import.meta.dirname, '..')
const repo = resolve(testing, '../../..')
const example = readJson(join(testing, 'example.json'))
const replays = [
  { ...example.replays[2], path: join(repo, 'common/fixtures/replays/random-battle-example.wotbreplay') },
  { ...example.replays[4], path: join(repo, 'common/assets/onboarding/replay-2.wotbreplay') },
]
const faults = {
  'select-while-loading': 'headers-pending',
  'cancel-and-reopen': 'body-stalled',
  'failure-and-retry': 'body-stalled',
  'degraded-retry': 'fail-once',
  'timeout-evidence': 'headers-pending',
}

async function runCase(name, build, root, software) {
  const configFile = join(root, randomUUID() + '.json')
  const config = p2[name] ? {
    schemaVersion: 2, controlMode: 'ui', runRoot: join(root, 'runs'), internalBuild: build,
    timeouts: { startupMs: 120000, loadHardMs: 200000, hostHeartbeatMs: 60000, shutdownMs: 30000 },
    ...p2[name],
  } : {
    schemaVersion: 1, scenario: 'manual', replays, order: replays.map(r => r.id),
    runRoot: join(root, 'runs'), internalBuild: build, mode: 'background', quality: 'low',
    timeouts: { startupMs: 120000, loadHardMs: 200000, hostHeartbeatMs: 60000, shutdownMs: 30000 },
    fault: faults[name] ? { kind: faults[name], assetPath: '/map/rift/scenery.glb' } : undefined,
  }
  writeFileSync(configFile, JSON.stringify(config), { flag: 'wx' })
  let status, ui, share
  try {
    status = await supervise(configFile, ({ runId, dir }) => {
      status = { runId, dir }
      console.log(name, runId)
    }, { name, software })
    const file = path => join(status.dir, path)
    share = join(root, 'evidence', name, status.runId)
    mkdirSync(share, { recursive: true })
    ui = existsSync(file('control/ui-result.json')) ? readJson(file('control/ui-result.json'), 16384) : null
    const contract = existsSync(file('startup-contract.json')) ? readJson(file('startup-contract.json')) : null
    const samples = readFileSync(file('process-samples.ndjson'), 'utf8').trim().split('\n').filter(Boolean).map(row => JSON.parse(row))
    const contained = contract && samples.some(({ payload }) => ownsElectron(payload, contract))
    const reportCode = await reportCommand(['--input', status.dir])
    const report = readJson(file('summary.json'), 16 * 1048576)
    const crash = existsSync(file('worker-exit.json')) ? readJson(file('worker-exit.json')) : null
    const expectedCrash = name === 'worker-exit' && status.state === 'crashed' && crash?.intentional &&
      crash.runId === status.runId && crash.workerPid === contract?.workerPid && Number.isInteger(report.workerExitCode) && report.workerExitCode !== 0
    // Check from the supervisor after the Job is closed, including worker crashes.
    // A slow CIM query cannot consume the client's shutdown deadline.
    if (contract) {
      try {
        contract.listenersClosed = (await listening(contract.electronPid, status.dir)).length === 0
        if (!contract.listenersClosed) contract.listenerError = 'listener-still-open'
      } catch (error) {
        contract.listenersClosed = false
        contract.listenerError = error.code ?? 'listener-query-failed'
      }
      atomicJson(file('startup-contract.json'), contract)
    }
    const comparable = name === 'select-while-loading' || name === 'select-after-ready'
    const consistent = !comparable || (!report.assetDrift && sameAssets(ui?.assetCheck?.start, ui?.assetCheck?.end) &&
      sameAssets(ui?.assetCheck?.start, report.assets) && ui?.selections?.length === 2 &&
      ui.selections[1].clock?.label?.status === 'aligned' && !!report.scenes.at(-1)?.scene?.renderer)
    const expectedStall = name === 'timeout-evidence' && status.state === 'stalled' &&
      status.reason === 'ui-timeout' && report.workerExitCode === 0 && report.cleanup && ui?.expectedStall &&
      report.pending.some(r => r.requestId === ui.requestId && r.phase === 'headers') && existsSync(file('failure.json'))
    const completed = p2[name] ? ui?.verified && report.validation === 'passed' &&
      (ui.expectedFailure ? report.outcome === 'failed' && status.reason === 'subject-failed' :
        status.runExitCode === 0 && ['completed', 'completed-degraded'].includes(report.outcome))
      : ui?.outcome === 'passed' && (status.runExitCode === 0 || expectedStall) &&
      (name === 'startup' || expectedStall || (ui?.verified && ui.dataset && ui.dataset === report.assets?.datasetId))
    const records = p2[name] ? 'summary.json' : 'interaction.ndjson'
    const projected = existsSync(file(records)) && existsSync(file('report.html'))
    const ok = !!(projected && contained && contract.listenersClosed && consistent && !reportCode && (expectedCrash || completed))
    const result = { name, runId: status.runId, ok, contained: !!contained, state: status.state,
      reason: status.reason ?? contract?.listenerError ?? (ok ? null : report.gaps?.[0]?.reason ?? 'unverified-interaction'),
      listenerError: contract?.listenerError,
      category: status.state === 'incomplete-evidence' ? status.state : ui?.category ?? (ok ? null : 'incomplete-evidence'),
      phase: ui?.primaryFailure?.assertionId ?? (contract?.listenerError ? 'listener-exit' : ui?.phase), verified: ui?.verified,
      primaryFailure: report.primaryFailure?.assertionId === 'supervisor' ? report.primaryFailure : ui?.primaryFailure,
      diagnosis: report.diagnosis ?? ui?.diagnosis, faultStatus: report.faultStatus,
      evidenceCoverage: report.evidenceCoverage, assetCheck: ui?.assetCheck ?? { end: 'not-applicable' },
      modeClick: ui?.modeClick, selections: ui?.selections, switchAt: ui?.switchAt, cleanup: report.cleanup, runExitCode: status.runExitCode,
      sampling: report.sampling,
      topology: {
        jobSnapshots: samples.filter(s => s.payload.topologySource === 'job-snapshot').length,
        queried: samples.filter(s => s.payload.topologySource === 'cim').length,
        reused: samples.filter(s => s.payload.topologySource === 'verified-members').length,
        incomplete: samples.filter(s => !s.payload.complete).length,
      },
      renderer: report.scenes?.at(-1)?.scene?.renderer ?? report.renderer ?? null, dataset: ui?.dataset, softwareRequested: software }
    // Only these projections and tightly cropped public-fixture controls can leave the private run.
    for (const item of ['startup-contract.json', 'startup.png', 'failure.png', 'interaction.ndjson', 'report.html', 'summary.json',
      'per-input.csv', 'per-target.csv', 'comparison-cases.csv']) {
      if (existsSync(file(item))) copyFileSync(file(item), join(share, item))
    }
    if (existsSync(file('failure.json'))) {
      atomicJson(join(share, 'failure.json'), { ...readJson(file('failure.json')),
        records: projected ? records : null, report: projected ? 'report.html' : null,
        unavailable: projected ? undefined : 'projection-missing',
        faultStatus: report.faultStatus, afterFailure: report.afterFailure, evidenceCoverage: report.evidenceCoverage })
    }
    atomicJson(join(share, 'result.json'), result)
    console.log(JSON.stringify({ ...result, selections: undefined }))
    return ok
  } catch {
    share ??= join(root, 'evidence', name, status?.runId ?? randomUUID())
    mkdirSync(share, { recursive: true })
    if (status && !ui) {
      try { ui = readJson(join(status.dir, 'control/ui-result.json'), 16384) } catch { /* worker or receipt unavailable */ }
    }
    const result = reportFailure(name, status, ui)
    atomicJson(join(share, 'result.json'), result)
    console.error(JSON.stringify(result))
    return false
  } finally { unlinkSync(configFile) }
}

const { values } = parseArgs({ options: {
  build: { type: 'string' }, out: { type: 'string' }, case: { type: 'string' }, suite: { type: 'string' }, software: { type: 'boolean' },
} })
const cases = select(values.suite, values.case)
if (!values.build || !values.out) {
  throw new Error('Expected --build <internal> --out <output> [--suite replay|p2|all] [--case <name>] [--software]')
}
const root = resolve(values.out)
mkdirSync(root, { recursive: true })
for (const name of cases) {
  try {
    if (await runCase(name, resolve(values.build), root, !!values.software)) continue
  } catch (error) {
    const share = join(root, 'evidence', name, randomUUID())
    mkdirSync(share, { recursive: true })
    const result = { name, ok: false, category: 'environment-failure', reason: error.code ?? 'setup-or-report' }
    atomicJson(join(share, 'result.json'), result)
    console.error(JSON.stringify(result))
  }
  process.exitCode = 1
  break
}
