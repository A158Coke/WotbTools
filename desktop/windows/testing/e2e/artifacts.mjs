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

export function failureContext(events) {
  const latest = name => events.findLast(row => row.event === name)
  const current = latest('subject.started') ?? latest('selection.requested')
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
    records: 'events.ndjson', report: 'report.html',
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
