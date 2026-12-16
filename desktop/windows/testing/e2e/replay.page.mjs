import { expect } from '@playwright/test'
import { verifyClock } from './clock.mjs'
import { identity } from '../diagnostics/collector.mjs'
import { belongsTo, bounded, failureSignal } from './journal.mjs'

const oldTest = name => '[data-test="' + name + '"]'

export async function clickFor3D({ control, options, events, cursor, target, receipt, anchor }) {
  try {
    await control.click(options)
  } catch (error) {
    // In software mode the pointer can reach the app long before Playwright
    // acknowledges it. Never click again or extend the original deadline.
    if (error.name !== 'TimeoutError' || !options.timeout || !Number.isFinite(anchor)) throw error
    const rows = events.since(cursor)
    const requests = rows.filter(row => row.event === 'selection.requested')
    const [owner] = requests
    receipt.modeClick = { acknowledgment: 'timeout', anchor, timeoutMs: options.timeout, requests: requests.length }
    if (requests.length !== 1 || owner.runId !== receipt.runId || owner.inputId !== target.inputId ||
        owner.sourceId !== target.sourceId || owner.payload.expectedReplaySha256 !== target.sha256) throw error
    receipt.owner = identity(owner)
    const interrupted = failureSignal(rows, owner)
    if (interrupted) throw Object.assign(error, { signal: interrupted })
    const belongs = belongsTo(owner)
    const committed = rows.find(r => r.event === 'selection.committed' && belongs(r))
    const verified = rows.find(r => r.event === 'identity.verified' && belongs(r))
    if (!committed || !verified || committed.payload.sourceId !== target.sourceId ||
        verified.replaySha256 !== target.sha256 || verified.payload.expectedReplaySha256 !== target.sha256 ||
        verified.payload.observedReplaySha256 !== target.sha256 ||
        ![owner, committed, verified].every(r => r.producer === 'renderer' &&
          r.producerMonoMs > anchor && r.producerMonoMs <= anchor + options.timeout) ||
        !(owner.producerSeq < committed.producerSeq && committed.producerSeq < verified.producerSeq)) throw error
    Object.assign(receipt.modeClick, { requestedSeq: owner.producerSeq, committedSeq: committed.producerSeq,
      identitySeq: verified.producerSeq, verifiedAt: verified.producerMonoMs })
    return true
  }
  return false
}

export function replayPage({ page, receipt, events, files, software }) {
  const byId = name => page.getByTestId(name)
  const stage = byId('replay3d-stage')
  const picker = byId('replay-battle-picker')
  const toggle = byId('replay3d-root').locator(oldTest('pb-play'))
  const clock = byId('replay3d-root').locator(oldTest('pb-time'))
  const inputs = new Map()
  let actionId = 0

  function begin(assertionId, timeout, expected) {
    const observationCursor = events.mark()
    const startedAt = performance.now()
    receipt.phase = assertionId
    receipt.assertion = { assertionId, actionId, actionCursor: receipt.cursor, observationCursor,
      startedAt, deadline: startedAt + timeout, expected }
    return receipt.assertion
  }

  function before(phase) {
    events.guard(null)
    delete receipt.assertion
    const cursor = events.mark()
    receipt.phase = phase
    receipt.actionId = ++actionId
    receipt.cursor = cursor
    return cursor
  }

  async function ingest(chooser = false) {
    const mark = before('import')
    const paths = files.map(file => file.path)
    if (chooser) {
      const [dialog] = await Promise.all([page.waitForEvent('filechooser'), byId('select-replay-files').click()])
      expect(dialog.isMultiple()).toBe(true)
      await dialog.setFiles(paths)
    } else await byId('select-files-input').setInputFiles(paths)

    const batch = await events.wait(mark, 'import.finished')
    expect(batch.payload.authenticated).toBe(false)
    expect(batch.payload.inputs).toHaveLength(files.length)
    for (const file of files) {
      const matches = batch.payload.inputs.filter(r => r.sha256 === file.sha256 && r.inputId === file.inputId)
      expect(matches).toHaveLength(1)
      expect(matches[0].parseStatus).toBe('ready')
      inputs.set(file.id, { ...matches[0], mapKey: file.id === 'case3' ? 'rift' : 'plant' })
    }
    await byId('collection-trigger').click()
    await expect(page.locator('[data-testid=collection-row][data-status=ready]')).toHaveCount(files.length)
    await byId('collection-panel').locator('.dialog-close').click()
    await expect(byId('collection-panel')).toBeHidden()
    await page.locator('[data-testid=ws-tab][data-cap=replay]').click()
    await expect(picker).toBeVisible()
  }

  // SwiftShader may be busy loading the scene before Playwright receives
  // the click acknowledgement. Share one deadline per action, never click twice.
  function actionBudget() {
    const deadline = software ? performance.now() + 60_000 : null
    return () => deadline === null ? {} : { timeout: Math.max(1, Math.ceil(deadline - performance.now())) }
  }

  async function pick(id) {
    const { sourceId } = inputs.get(id)
    await picker.click()
    const option = page.locator(`[data-testid=battle-picker-option][data-value="${sourceId}"]`)
    if (receipt.name === 'select-after-ready' && id === 'case5') {
      receipt.switchAt = await bounded(performance.now() + 15000, () => page.evaluate(() => performance.now()))
    }
    const cursor = before('select')
    const budget = actionBudget()
    await option.click(budget())
    receipt.phase = 'select-value'
    await expect(picker).toHaveAttribute('data-selected-value', sourceId, budget())
    receipt.phase = 'select-confirmed'
    return cursor
  }

  async function started(id) {
    // Clearing the batch preserves the viewer mode. When already in 3D the
    // picker click itself starts the load, so capture its cursor, not a later click.
    let cursor = await pick(id)
    const mode = byId('viewer-mode-3d')
    const budget = actionBudget()
    const { checked, at } = await mode.evaluate(el => ({
      checked: el.getAttribute('aria-checked'), at: performance.now(),
    }))
    expect(['true', 'false']).toContain(checked)
    if (checked === 'false') {
      cursor = before('open-3d')
      const target = inputs.get(id)
      const options = budget()
      begin('open-3d', options.timeout ?? 15000, { inputId: target.inputId, sourceId: target.sourceId })
      const confirmed = await clickFor3D({ control: mode, options, events, cursor, target, receipt, anchor: at })
      if (confirmed) {
        const view = await selection(id, cursor)
        begin('mode-confirmed', 15000, { checked: true })
        await expect(mode).toHaveAttribute('aria-checked', 'true')
        return view
      }
    }
    receipt.phase = 'wait-3d-start'
    const start = page.locator(oldTest('replay3d-start'))
    const requested = () => events.since(cursor).some(r =>
      r.event === 'selection.requested' && r.inputId === inputs.get(id).inputId)
    await expect.poll(async () => requested() || await start.isVisible(), budget()).toBe(true)
    if (!requested()) {
      receipt.phase = 'click-3d-start'
      await start.click(budget())
    }
    receipt.phase = 'selection-identity'
    return selection(id, cursor)
  }

  async function selection(id, cursor) {
    const target = inputs.get(id)
    begin('selection-identity', 90000, { inputId: target.inputId })
    const owner = await events.wait(cursor, 'selection.requested', row => row.inputId === target.inputId)
    expect(owner.sourceId).toBe(target.sourceId)
    expect(owner.payload.expectedReplaySha256).toBe(target.sha256)
    delete receipt.clock
    receipt.owner = { ...identity(owner), replaySha256: target.sha256 }
    events.guard(owner, cursor)
    const belongs = belongsTo(owner)
    begin('selection-committed', 90000)
    const committed = await events.wait(cursor, 'selection.committed', belongs)
    expect(committed.payload.sourceId).toBe(target.sourceId)
    begin('identity-verified', 90000, { sha256: target.sha256 })
    const actual = await events.wait(cursor, 'identity.verified', belongs)
    expect(actual.replaySha256).toBe(target.sha256)
    expect(actual.payload.observedReplaySha256).toBe(target.sha256)
    expect(actual.payload.expectedReplaySha256).toBe(target.sha256)
    begin('selected-value', 15000, { sourceId: target.sourceId })
    await expect(picker).toHaveAttribute('data-selected-value', target.sourceId)
    receipt.selections ??= []
    receipt.selections.push({ ...receipt.owner, actionId, actionCursor: cursor, identitySeq: actual.producerSeq })
    return { owner, cursor, belongs, target }
  }

  async function playing(view) {
    const { cursor, belongs, target, owner } = view
    begin('new-first-frame', 160000)
    const first = await events.wait(cursor, 'frame.firstSubmitted', belongs, 160000)
    expect(first.replaySha256).toBe(target.sha256)
    // A rebuilt scene can draw correctly even if its load events still point to the previous attempt.
    begin('load-stages', 0)
    const stages = events.since(cursor)
      .filter(r => r.event === 'load.stage' && belongs(r) && r.producerSeq < first.producerSeq)
      .map(r => r.payload.stage)
    const assets = stages.indexOf('map-assets')
    const drawing = stages.indexOf('first-frame')
    expect(assets).toBeGreaterThanOrEqual(0)
    expect(drawing).toBeGreaterThan(assets)
    expect(stages.slice(drawing + 1).some(s => s === 'ready' || s === 'degraded')).toBe(true)
    begin('frame-observed', 90000)
    await events.wait(cursor, 'frame.observed', r => belongs(r) && r.payload.valid && r.payload.renderSequence >= first.payload.renderSequence)
    begin('first-frame-ui', 15000)
    await expect(stage).toHaveAttribute('data-first-frame-ready', 'true')
    begin('loading-hidden', 15000)
    await expect(byId('scene3d-loading')).toBeHidden()
    begin('error-hidden', 15000)
    await expect(byId('scene3d-error')).toBeHidden()
    begin('transport-enabled', 15000)
    await expect(toggle).toBeEnabled()
    begin('clock-visible', 15000)
    await expect(clock).toBeVisible()
    await verifyClock({ page, events, receipt, begin }, view)
    begin('selected-value', 15000, { sourceId: target.sourceId })
    await expect(picker).toHaveAttribute('data-selected-value', target.sourceId)
    begin('scene-environment', 90000, { mapKey: target.mapKey })
    const environment = await events.wait(cursor, 'scene.environment', belongs)
    expect(environment.payload.mapKey).toBe(receipt.assertion.expected.mapKey)
    if (software) expect(environment.payload.renderer).toMatch(/SwiftShader/i)
    // An empty fallback grid can still produce a changing canvas. Require a real
    // scene transfer and decode for the selected public map, except during its deliberate 503.
    if (receipt.name !== 'degraded-retry' || owner.attempt !== 1) {
      begin('asset-availability', 10000)
      const asset = await events.wait(0, 'asset.version', row => !!row.payload.digest, 10000)
      const path = '/map/' + environment.payload.mapKey + '/scenery.glb'
      begin('scene-transfer', 10000, { path })
      const transfer = await events.wait(cursor, 'request.end', row => belongs(row) &&
        row.payload.safeRelativePath === path && row.payload.outcome === 'completed' && row.payload.loadedBytes > 0, 10000)
      receipt.dataset = asset.payload.datasetId
      begin('scene-decode', 10000, { logicalRequestId: transfer.payload.logicalRequestId })
      await events.wait(cursor, 'parse.finished', row => belongs(row) &&
        row.payload.logicalRequestId === transfer.payload.logicalRequestId && row.payload.status === 'complete', 10000)
    }
    if (events.since(cursor).some(row => row.event === 'scene.degraded' && belongs(row))) {
      await expect(byId('scene3d-asset-degraded')).toBeVisible()
    }
    receipt.verified = {
      inputId: owner.inputId, sourceId: owner.sourceId, selectionId: owner.selectionId, attempt: owner.attempt,
      sessionEpoch: owner.sessionEpoch, rendererEpoch: owner.rendererEpoch, sha256: first.replaySha256,
      firstFrameSeq: first.producerSeq, quality: environment.payload.quality, hardware: environment.payload.hardware,
    }
    Object.assign(receipt.selections.at(-1), { firstFrameSeq: first.producerSeq, clock: receipt.clock })
    events.guard(null)
    delete receipt.assertion
    delete receipt.clock
    return environment.payload
  }

  async function pauseAndResume(view) {
    const beforeLabel = await toggle.getAttribute('aria-label')
    expect(beforeLabel).toBeTruthy()
    const mark = before('pause')
    const pauseBudget = actionBudget()
    await toggle.click(pauseBudget())
    receipt.phase = 'pause-label'
    await expect(toggle).not.toHaveAttribute('aria-label', beforeLabel, pauseBudget())
    receipt.phase = 'pause-clock'
    const paused = await events.wait(mark, 'heartbeat', r => view.belongs(r) && r.payload.playing === false)
    await events.wait(mark, 'heartbeat', r => view.belongs(r) && r.producerSeq > paused.producerSeq &&
      !r.payload.playing && r.payload.rawTimeSec === paused.payload.rawTimeSec)
    const resume = before('resume')
    const resumeBudget = actionBudget()
    await toggle.click(resumeBudget())
    receipt.phase = 'resume-label'
    await expect(toggle).toHaveAttribute('aria-label', beforeLabel, resumeBudget())
    receipt.phase = 'resume-clock'
    await events.wait(resume, 'playback.progress', r => view.belongs(r) && r.payload.playing &&
      r.payload.rawTimeSec > paused.payload.rawTimeSec)
  }

  async function clear(view) {
    await byId('collection-trigger').click()
    await byId('collection-clear').click()
    const cursor = before('clear')
    await byId('collection-clear-confirm').click()
    await events.wait(cursor, 'selection.cancelled', view.belongs)
    await expect(byId('file-uploader-empty')).toBeVisible()
    await expect(byId('scene3d-loading')).toBeHidden()
  }

  async function quality(value) {
    await byId('replay3d-settings-entry').click()
    const option = byId('replay3d-settings-quality').locator(`[data-value="${value}"]`)
    await option.click()
    await expect(option).toHaveAttribute('aria-checked', 'true')
    const cursor = before('save-quality')
    await byId('replay3d-settings-save').click()
    await expect(stage).toHaveAttribute('data-quality', value, { timeout: 160000 })
    await expect(byId('settings-status')).toBeHidden()
    return cursor
  }
  return { begin, ingest, pick, started, selection, playing, pauseAndResume, clear, quality, before, byId }
}
