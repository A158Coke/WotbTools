import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { isolatedEnv } from '../isolation.mjs'
import { belongsTo } from './journal.mjs'

// No console text, stack, DOM dump, command line, HAR, native profile or trace in the shareable set.
export function diagnostics(page) {
  const messages = []
  function note(type, category) {
    messages.push({ utc: new Date().toISOString(), type, category })
    if (messages.length > 24) messages.shift()
  }
  page.on('pageerror', () => note('error', 'page'))
  page.on('crash', () => note('error', 'renderer'))
  page.on('console', message => {
    if (!['warning', 'error'].includes(message.type())) return
    const category = /webgl|shader/i.test(message.text()) ? 'webgl' : 'console'
    note(message.type(), category)
  })
  return messages
}

export async function capture(page, dir, name) {
  // Restrict pixels to trusted controls and generic loading/error cards. Never take a whole-window fallback.
  if (!page || page.isClosed()) return { unavailable: 'no-window' }
  const deadline = performance.now() + 3500
  for (const selector of [
    '[data-testid=scene3d-error] .scene-status-card', '[data-testid=scene3d-loading] .scene-status-progress',
    '[data-testid=replay3d-root] [data-test=pb-controls]', '.workspace-capabilities', '[data-testid=file-uploader-empty]',
    '[data-testid=analysis-failure]', '#armor-model-btn', '[data-testid=map-back]', '.vd-state button',
  ]) {
    const element = page.locator(selector)
    if (!(await element.isVisible().catch(() => false))) continue
    const timeout = Math.floor(deadline - performance.now())
    if (timeout <= 0) break
    try {
      const bytes = await element.screenshot({ timeout, mask: [page.locator('.scene-status-detail')] })
      if (bytes.length > 2 ** 20) return { unavailable: 'image-budget' }
      const file = name + '.png'
      writeFileSync(join(dir, file), bytes, { flag: 'wx' })
      return { file, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }
    } catch { /* Another allowed surface may still be ready. */ }
  }
  return { unavailable: 'no-safe-surface-or-deadline' }
}

export function failureContext(events, owner) {
  const latest = name => events.findLast(row => row.event === name)
  const current = owner ? events.findLast(row => row.event === 'selection.requested' && belongsTo(owner)(row))
    : latest('subject.started') ?? latest('selection.requested')
  const belongs = current ? belongsTo(current) : () => false
  const observed = name => events.findLast(row => row.event === name && belongs(row))
  return {
    lastEvent: events.at(-1)?.event ?? null, at: events.at(-1)?.utc ?? null,
    ...(current?.subjectId && { subjectId: current.subjectId, subjectKind: current.subjectKind,
      lastStage: events.findLast(r => r.producer === 'renderer' && r.sessionEpoch === current.sessionEpoch)?.event }),
    selectionId: current?.selectionId ?? null, sourceId: current?.sourceId ?? null, attempt: current?.attempt ?? null,
    sessionEpoch: current?.sessionEpoch ?? null, rendererEpoch: current?.rendererEpoch ?? null,
    expectedSha256: current?.payload.expectedReplaySha256 ?? null,
    observedSha256: observed('identity.verified')?.replaySha256 ?? null,
    lastLoadStage: observed('load.stage')?.payload.stage ?? null,
    elapsedReplaySec: observed('playback.progress')?.payload.elapsedReplaySec ?? null,
    fault: latest('fault.hit')?.payload.kind ?? null,
    records: null, report: null,
  }
}

const execute = promisify(execFile)

export async function listening(pid, dir) {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('Missing Electron PID')
  const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script = [
    "$ErrorActionPreference='Stop'",
    '$sockets=@(Get-NetTCPConnection -State Listen | Where-Object OwningProcess -eq ([int]$env:CLIENT_PID))',
    'ConvertTo-Json -InputObject @($sockets | Select-Object LocalAddress,LocalPort) -Compress',
  ].join('; ')
  // A cold PowerShell/CIM startup can outlast a UI assertion. Keep the Playwright
  // transport responsive and never treat a failed query as an empty socket list.
  try {
    const { stdout } = await execute(ps, ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...isolatedEnv(dir), CLIENT_PID: String(pid) }, windowsHide: true, encoding: 'utf8', timeout: 60000,
    })
    const sockets = JSON.parse(stdout)
    if (!Array.isArray(sockets)) throw new Error('Invalid listener result')
    return sockets
  } catch (error) {
    const code = error.killed || error.code === 'ETIMEDOUT' ? 'listener-timeout' : 'listener-query-failed'
    throw Object.assign(new Error(code), { code })
  }
}

export function checkpoint(value, checkpoint, utc) {
  const { datasetId, digest } = value ?? {}
  return typeof datasetId === 'string' && /^[\w.-]{1,128}$/.test(datasetId) &&
    typeof digest === 'string' && /^sha256:[a-f0-9]{64}$/.test(digest)
    ? { datasetId, digest, checkpoint, utc } : null
}

export function sameAssets(start, end) {
  return !!checkpoint(start) && start.datasetId === end?.datasetId && start.digest === end?.digest
}

export function freezeFailure(receipt, rows, signal) {
  const { owner, assertion, clock, expectedStall } = receipt
  const scoped = owner && { ...owner, runId: receipt.runId }
  const context = failureContext(rows, scoped)
  const belongs = scoped ? belongsTo(scoped) : () => false
  const progress = rows.findLast(r => belongs(r) && r.event === 'playback.progress')
  const host = rows.findLast(r => r.producer === 'host' && r.event === 'heartbeat')?.payload
  const renderer = rows.findLast(r => belongs(r) && r.event === 'heartbeat')?.payload
  const fault = rows.findLast(r => r.event === 'fault.hit' && belongs(r))
  const request = rows.findLast(r => belongs(r) && ['request.start', 'request.headers', 'request.bytes', 'request.end'].includes(r.event) &&
    (!fault || r.payload.logicalRequestId === fault.payload.logicalRequestId))
  const now = performance.now()
  const code = signal?.event === 'load.stage' && /^[A-Z][A-Z0-9_]{0,60}$/.test(signal.payload.code)
    ? signal.payload.code : undefined
  const assertionId = receipt.phase
  const active = assertion?.assertionId === assertionId ? assertion : null
  receipt.diagnosis = 'undetermined'
  if (expectedStall) receipt.diagnosis = 'controlled-stall'
  else if (code) receipt.diagnosis = 'product'
  else if (signal?.event === 'diagnostic.gap' || assertionId === 'load-stages') receipt.diagnosis = 'harness'
  else if (['listener-startup', 'asset-start', 'asset-end', 'asset-availability'].includes(assertionId)) receipt.diagnosis = 'environment'
  receipt.primaryFailure = {
    assertionId, code, signal: signal?.event, stage: signal?.payload.stageAtFailure, owner,
    at: new Date().toISOString(), cutoff: rows.at(-1)?.observedMonoMs,
    rendererCutoffSeq: rows.findLast(r => r.producer === 'renderer')?.producerSeq ?? 0,
    elapsedMs: active ? now - active.startedAt : null, expected: active?.expected,
    observed: signal?.event ?? (assertionId === 'clock-label' ? clock?.label?.status : context.lastLoadStage),
    lastValidProgress: clock?.lastValidProgress ?? receipt.selections?.at(-1)?.clock?.lastValidProgress,
  }
  return { ...context, failureSnapshot: {
    renderSequence: progress?.payload.renderSequence, playing: renderer?.playing ?? progress?.payload.playing,
    sceneActive: renderer?.sceneActive ?? progress?.payload.sceneActive, visibility: renderer?.visibility,
    focused: host?.focused, visible: host?.visible, minimized: host?.minimized,
    requestId: request?.payload.requestId, requestStage: request?.event, outcome: request?.payload.outcome,
    progressAgeMs: progress ? rows.at(-1).observedMonoMs - progress.observedMonoMs : null,
  } }
}

export function reportFailure(name, status, ui) {
  return { name, ok: false, runId: status?.runId, state: status?.state, primaryFailure: ui?.primaryFailure,
    category: ui?.category ?? 'environment-failure', phase: ui?.phase, diagnosis: ui?.diagnosis,
    reason: status?.reason ?? ui?.primaryFailure?.code ?? (status ? 'report-failed' : 'setup-failed'),
    records: null, unavailable: 'export-failed' }
}
