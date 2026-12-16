import { _electron as electron, expect } from '@playwright/test'
import { createRequire } from 'node:module'
import { join, dirname } from 'node:path'
import { once } from 'node:events'
import { realpathSync } from 'node:fs'
import { readJson } from '../config.mjs'
import scenarios from '../scenarios/registry.cjs'
import { atomicJson, isolatedEnv } from '../isolation.mjs'
import { journal, ownsElectron, bounded } from './journal.mjs'
import { capture, diagnostics, freezeFailure, listening, checkpoint, sameAssets } from './artifacts.mjs'

const require = createRequire(import.meta.url)
const sameDirectory = (actual, expected) => realpathSync.native(actual) === realpathSync.native(expected)

async function startup(app, page, dir, events, setup, receipt) {
  const { build } = readJson(join(dir, 'manifest.json'))
  const { internalBuild } = setup.interaction
  receipt.phase = 'workspace-url'
  const { schemaVersion } = setup.task
  const { view } = scenarios.route(setup.task)
  await expect(page).toHaveURL(url => url.protocol === 'wotbtools:' && url.host === 'app' && url.searchParams.get('view') === view)
  receipt.phase = 'runtime-identity'
  const runtime = await app.evaluate(({ app, BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().startsWith('wotbtools://app/'))
    const preferences = window?.webContents.getLastWebPreferences()
    return {
      app: app.getAppPath(), profile: app.getPath('userData'), session: app.getPath('sessionData'),
      electron: process.versions.electron, chromium: process.versions.chrome, node: process.versions.node,
      sandbox: preferences?.sandbox, contextIsolation: preferences?.contextIsolation,
      webSecurity: preferences?.webSecurity, nodeIntegration: preferences?.nodeIntegration,
      version: app.getVersion(), pid: process.pid, noSandbox: app.commandLine.hasSwitch('no-sandbox'),
      gpuCompositingDisabled: app.commandLine.hasSwitch('disable-gpu-compositing'),
      creationMs: app.getAppMetrics().find(p => p.pid === process.pid)?.creationTime,
    }
  })
  // On Windows Playwright can return a launcher process. Only the app's own PID
  // matched to the private host handshake and the Job sampler identifies Electron.
  await events.wait(0, 'producer.connected', row => row.payload.producer === 'host' && row.payload.pid === runtime.pid)
  expect(runtime.electron).toBe(build.electronVersion)
  expect(sameDirectory(runtime.app, join(internalBuild, 'client'))).toBe(true)
  expect(sameDirectory(runtime.profile, join(dir, 'profile'))).toBe(true)
  expect(sameDirectory(runtime.session, runtime.profile)).toBe(true)
  expect(runtime).toMatchObject({ sandbox: true, contextIsolation: true, webSecurity: true, nodeIntegration: false })
  expect(runtime.noSandbox).toBe(false)
  if (setup.interaction.software) expect(runtime.gpuCompositingDisabled).toBe(true)
  receipt.phase = 'listener-startup'
  const listeners = await listening(runtime.pid, dir)
  expect(listeners.length).toBeGreaterThan(0)
  expect(listeners.every(item => ['127.0.0.1', '::1'].includes(item.LocalAddress))).toBe(true)
  receipt.phase = 'frontend-entry'
  await expect(page.locator('script[type=module][src]')).toHaveAttribute('src', '/' + build.frontendEntryFile)
  if (view === 'replay') {
    receipt.phase = 'file-input'
    await expect(page.getByTestId('select-files-input')).toHaveAttribute('type', 'file')
  }
  receipt.phase = 'workspace-ready'
  const ready = await events.wait(0, 'workspace.ready', row => row.payload.manual)
  if (schemaVersion === 1) expect(ready.payload.authenticated).toBe(false)
  else expect(ready.payload.scenario).toBe(setup.task.scenario)
  receipt.phase = 'startup-image'
  const image = await capture(page, dir, 'startup')
  if (view === 'replay') expect(image.sha256).toBeTruthy()
  const contract = {
    schemaVersion, runId: setup.runId, launchMode: '_electron.launch', electronPid: runtime.pid,
    creationMs: runtime.creationMs, workerPid: process.pid, gpuCompositingDisabled: runtime.gpuCompositingDisabled,
    playwright: require('@playwright/test/package.json').version, node: runtime.node, chromium: runtime.chromium,
    electron: runtime.electron, version: runtime.version, source: build.source, packageSha256: build.packageSha256,
    hostSha256: build.hostSha256, frontendSha256: build.frontendSha256, runtimeHash: build.runtimeHash,
    sandbox: runtime.sandbox, contextIsolation: runtime.contextIsolation, webSecurity: runtime.webSecurity,
    nodeIntegration: runtime.nodeIntegration, profileVerified: true, localDocument: true, authenticated: false,
    mainInspectorConnected: true, loopbackOnly: true, listenerCount: listeners.length, image,
  }
  // A fast startup must not finish the test before the cold CIM sampler has identified the client.
  receipt.phase = 'job-sample'
  const os = journal(dir, setup.runId, 'process-samples.ndjson', schemaVersion)
  await os.wait(0, 'process.sample', row => ownsElectron(row.payload, contract), 60000)
  atomicJson(join(dir, 'startup-contract.json'), contract)
}

async function confirmExit(app) {
  const child = app.process()
  if (child.exitCode === null && child.signalCode === null) {
    await once(child, 'exit', { signal: AbortSignal.timeout(20000) })
  }
}

export async function withElectron(perform) {
  const taskFile = process.env.WOTB_E2E_TASK
  const dir = dirname(taskFile)
  const setup = readJson(taskFile)
  const { internalBuild, name, software } = setup.interaction
  const events = journal(dir, setup.runId, 'events.ndjson', setup.task.schemaVersion)
  const receipt = { schemaVersion: setup.task.schemaVersion, runId: setup.runId, name, outcome: 'failed', phase: 'startup' }
  receipt.idleMs = setup.task.timeouts.progressIdleMs
  const compare = ['select-while-loading', 'select-after-ready'].includes(name)
  receipt.assetCheck = { end: compare ? 'unavailable' : 'not-applicable' }
  let app, page, failure, logs = []
  try {
    // Keep SwiftShader for the 3D canvas, without also scheduling the entire
    // window compositor on its above-normal-priority process during parsing.
    const softwareArgs = ['--use-angle=swiftshader', '--disable-gpu-compositing']
    app = await electron.launch({
      executablePath: join(internalBuild, 'runtime/electron.exe'),
      args: [join(internalBuild, 'client'), '--task', taskFile, ...(software ? softwareArgs : [])],
      cwd: internalBuild, env: isolatedEnv(dir), chromiumSandbox: true,
      artifactsDir: join(dir, 'pw-artifacts'), timeout: 60000,
    })
    receipt.phase = 'first-window'
    page = await app.firstWindow({ timeout: 30000 })
    logs = diagnostics(page)
    page.setDefaultTimeout(15000)
    await startup(app, page, dir, events, setup, receipt)
    receipt.phase = 'interaction'
    if (name === 'worker-exit') {
      atomicJson(join(dir, 'worker-exit.json'), { runId: setup.runId, intentional: true, workerPid: process.pid })
      process.exit(86)
    }
    const files = readJson(join(dir, 'input-map.private.json'))
    if (compare) {
      receipt.phase = 'asset-start'
      const event = await events.wait(0, 'asset.version', () => true, 10000)
      receipt.assetCheck.start = checkpoint(event.payload, 'start', event.utc)
      expect(receipt.assetCheck.start).toBeTruthy()
    }
    await perform({ page, events, receipt, files, dir, software, task: setup.task })
    if (compare) {
      receipt.phase = 'asset-end'
      delete receipt.assertion
      const version = await bounded(performance.now() + 8000, () => page.evaluate(async () => {
        const response = await fetch('/agent-assets/version.json', { cache: 'no-store', signal: AbortSignal.timeout(6000) })
        if (!response.ok) return null
        const { dataset_id, content_digest } = await response.json()
        return { datasetId: dataset_id, digest: content_digest }
      }))
      receipt.assetCheck.end = checkpoint(version, 'end', new Date().toISOString())
      expect(sameAssets(receipt.assetCheck.start, receipt.assetCheck.end)).toBe(true)
    }
    receipt.outcome = 'passed'
  } catch (error) {
    events.guard(null)
    const records = events.snapshot(error.signal)
    failure = freezeFailure(receipt, records, error.signal)
    receipt.category = receipt.diagnosis === 'undetermined' ? 'undetermined' : receipt.diagnosis + '-failure'
    const interrupted = records.some(r => r.event === 'diagnostic.gap' ||
      (r.producer === 'supervisor' && r.event === 'run.stopping' && r.payload.outcome === 'incomplete-evidence'))
    if (receipt.phase === 'load-stages' || interrupted) receipt.category = 'incomplete-evidence'
    else if (page && await bounded(performance.now() + 1000,
      () => page.getByTestId('scene3d-unsupported').isVisible()).catch(() => false)) receipt.category = 'unsupported'

    receipt.failureType = error.name === 'TimeoutError' ? 'timeout' : 'assertion'
    if (['listener-timeout', 'listener-query-failed'].includes(error.code)) receipt.failureType = error.code
    throw error
  } finally {
    if (receipt.outcome !== 'passed' || receipt.expectedStall) {
      const context = failure ?? freezeFailure(receipt, events.snapshot())
      const detail = { ...receipt, ...context, logs: logs.slice(), image: await bounded(performance.now() + 4000,
        () => capture(page, dir, 'failure')).catch(() => ({ unavailable: 'capture-deadline' })) }
      if (receipt.expectedStall) detail.category = 'controlled-stall'
      try { atomicJson(join(dir, 'failure.json'), detail) } catch {
        receipt.outcome = 'failed'
        receipt.evidenceError = 'failure-write'
      }
    }
    atomicJson(join(dir, 'control/ui-result.json'), receipt)
    if (app) await confirmExit(app)
  }
}
