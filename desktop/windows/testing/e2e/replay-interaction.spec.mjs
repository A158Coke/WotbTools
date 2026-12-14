import { test, expect } from '@playwright/test'
import { readJson } from '../config.mjs'
import { withElectron } from './electron.fixture.mjs'
import { replayPage } from './replay.page.mjs'

const { interaction } = readJson(process.env.WOTB_E2E_TASK)

async function actions(context) {
  const { page, receipt, events } = context
  const { name } = interaction
  const ui = replayPage(context)
  if (name === 'startup') {
    receipt.phase = 'ready'
    await expect(ui.byId('select-files-input')).toBeAttached()
    expect(events.since(0).some(r => r.event === 'import.started')).toBe(false)
    return
  }

  await ui.ingest(name === 'import-and-play')
  if (name === 'import-and-play') {
    const view = await ui.started('case5')
    await ui.playing(view)
    await ui.pauseAndResume(view)
    return
  }
  const first = await ui.started('case3')
  if (name === 'quality-apply') {
    const initial = await ui.playing(first)
    expect(initial.effectiveQuality).toBe('low')
    const cursor = await ui.quality('mid')
    const rebuilt = await ui.selection('case3', cursor)
    expect(rebuilt.owner.sessionEpoch).toBeGreaterThan(first.owner.sessionEpoch)
    expect(rebuilt.owner.attempt).toBeGreaterThan(first.owner.attempt)
    const actual = await ui.playing(rebuilt)
    expect(actual.effectiveQuality).toBe('mid')
    expect(actual.sceneEpoch).toBeGreaterThan(initial.sceneEpoch)
    expect(actual.pixelRatio).toBe(Math.min(actual.maxDpr, actual.dpr))
    return
  }

  receipt.phase = 'wait-fault'
  const hit = await events.wait(first.cursor, 'fault.hit', first.belongs)
  expect(hit.payload.safeRelativePath).toBe('/map/rift/scenery.glb')
  const matchesRequest = row => first.belongs(row) && row.payload.logicalRequestId === hit.payload.logicalRequestId
  if (name === 'degraded-retry') {
    await events.wait(first.cursor, 'request.end', r => matchesRequest(r) && r.payload.httpStatus === 503)
    await ui.playing(first)
    const warning = ui.byId('scene3d-asset-degraded')
    await warning.locator('summary').click()
    const cursor = ui.before('retry-assets')
    await ui.byId('scene3d-retry-assets').click()
    const next = await retryAttempt(ui, first, cursor)
    await events.wait(cursor, 'request.end', r => next.belongs(r) && r.payload.safeRelativePath === hit.payload.safeRelativePath &&
      r.payload.outcome === 'completed')
    await ui.playing(next)
    return
  }
  await expect(ui.byId('scene3d-loading')).toBeVisible()
  if (name === 'select-while-loading') {
    const cursor = await ui.pick('case5')
    await events.wait(cursor, 'selection.cancelled', first.belongs)
    await events.wait(cursor, 'fault.released', matchesRequest)
    const next = await ui.selection('case5', cursor)
    expect(next.owner.selectionId).toBeGreaterThan(first.owner.selectionId)
    await ui.playing(next)
    const after = events.since(cursor)
    expect(after.some(row => first.belongs(row) && ['frame.firstSubmitted', 'playback.progress'].includes(row.event))).toBe(false)
    await expect(ui.byId('scene3d-error')).toBeHidden()
    return
  }
  if (name === 'cancel-and-reopen') {
    await ui.clear(first)
    await events.wait(first.cursor, 'fault.released', matchesRequest)
    await ui.ingest()
    const next = await ui.started('case5')
    await ui.playing(next)
    return
  }
  if (name === 'failure-and-retry') {
    // A failed optional texture can legitimately degrade. Hold a real in-flight scene body
    // until the product watchdog itself exposes the blocking error and retry action.
    receipt.phase = 'error'
    const failure = await events.wait(first.cursor, 'load.stage',
      row => first.belongs(row) && row.payload.stage === 'failed', 180000)
    expect(failure.payload.code).toBe('LOAD_TIMEOUT')
    await expect(ui.byId('scene3d-error')).toBeVisible()
    await expect(ui.byId('scene3d-retry')).toBeEnabled()
    await events.wait(first.cursor, 'fault.released', matchesRequest)
    const cursor = ui.before('retry')
    await ui.byId('scene3d-retry').click()
    const next = await retryAttempt(ui, first, cursor)
    await ui.playing(next)
    expect(events.since(first.cursor).filter(r => r.event === 'fault.hit')).toHaveLength(1)
    return
  }
  expect(name).toBe('timeout-evidence')
  receipt.phase = 'headers'
  const timeout = await events.wait(first.cursor, 'request.end', r => matchesRequest(r) && r.payload.reason === 'native-timeout')
  expect(timeout.payload.headersAt).toBeNull()
  const pending = await events.wait(first.cursor, 'request.start', r => matchesRequest(r) && r.payload.transport === 'system')
  expect(pending.payload.headersAt).toBeNull()
  expect(events.since(first.cursor).some(r => first.belongs(r) && r.event === 'frame.firstSubmitted')).toBe(false)
  await expect(page.getByTestId('scene3d-loading')).toBeVisible()
  receipt.expectedStall = true
  receipt.failureType = 'headers-timeout'
  receipt.requestId = pending.payload.requestId
}

async function retryAttempt(ui, first, cursor) {
  const next = await ui.selection('case3', cursor)
  expect(next.owner.selectionId).toBe(first.owner.selectionId)
  expect(next.owner.attempt).toBeGreaterThan(first.owner.attempt)
  expect(next.owner.sessionEpoch).toBeGreaterThan(first.owner.sessionEpoch)
  return next
}

test(interaction.name, async () => { await withElectron(actions) })
