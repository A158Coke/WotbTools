import { expect } from '@playwright/test'

// Frozen /tank/{1,257}.json config indices and authored model nodes, independent of the viewer.
const top = { id: 't34-top', tankId: 1, config: 6, turretNode: 2, gunNode: 13 }
const stock = { id: 't34-stock', tankId: 1, config: 0, turretNode: 1, gunNode: 1 }
const next = { id: 'su85', tankId: 257, config: 1, turretNode: 1, gunNode: 3 }
const base = {
  scenario: 'armor-viewer',
  assets: {
    datasetId: '11.22.0_2', release: '11.22.0_2-20261211-modelparts1',
    contentDigest: 'sha256:5cb5380d57284bdf6631e7a0201f8f0c008fa6b6c60fac135fbc62f49cd1bfd7',
    manifestSha256: '621c78c7c1400b4a9b3a4d5a014379350bd27aaea0d8510996cec54ad5d28c71',
  },
}

export const cases = {
  'armor-config-switch': { ...base, targets: [top, stock, next] },
  'armor-loading-switch': {
    ...base, targets: [top, next],
    fault: { kind: 'headers-pending', selectionId: 1, attempt: 1, assetPath: '/v/11.22.0_2/glb/1/model.glb' },
  },
}

export async function perform({ page, events, receipt, task }) {
  async function verify(mark, target) {
    const owned = row => row.subjectId === target.id
    const terminal = await events.wait(mark, 'subject.terminal', owned)
    expect(terminal.payload.terminal).toBe('ready')
    const config = await events.wait(mark, 'armor.config', owned)
    expect(config.payload).toMatchObject({
      tankId: target.tankId, config: target.config, turretNode: target.turretNode, gunNode: target.gunNode,
    })
    await expect(page.locator('#armor-model-btn')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('scene3d-loading')).toBeHidden()
    await expect(page.locator('#canvas-container canvas').first()).toBeVisible()
    return config.payload
  }

  const card = page.getByTestId('armor-loadout-target')
  let hit
  receipt.phase = 'armor-initial'
  if (task.fault) {
    hit = await events.wait(0, 'fault.hit', row => row.subjectId === top.id)
    await expect(page.getByTestId('scene3d-loading')).toBeVisible()
  } else {
    const original = await verify(0, top)
    receipt.phase = 'armor-config'
    await card.click()
    const mark = events.mark()
    await page.locator('#armor-loadout-panel-target').getByTestId('tank-preset-stock').click()
    const applied = await verify(mark, stock)
    expect(applied.loadGen).toBe(original.loadGen)
    expect(applied.revision).toBeGreaterThan(original.revision)
  }

  receipt.phase = 'armor-switch'
  if (await card.getAttribute('aria-expanded') !== 'true') await card.click()
  const select = page.locator('#target-select')
  await expect(select).toBeVisible()
  await expect(select).toBeEnabled()
  // The progress card covers the button's center during a held request. Use its normal keyboard activation.
  if (task.fault) await select.press('Enter')
  else await select.click()
  const picker = page.locator('#tank-picker')
  await picker.getByTestId('tank-search').fill('SU-85')
  const mark = events.mark()
  await picker.locator('[data-tank-id="257"]').click()
  if (task.fault) {
    const cancelled = await events.wait(mark, 'subject.terminal', row => row.subjectId === top.id)
    expect(cancelled.payload.terminal).toBe('cancelled')
    await events.wait(mark, 'fault.released', row => row.sessionEpoch === hit.sessionEpoch)
    await events.wait(mark, 'request.end', row => row.payload.logicalRequestId === hit.payload.logicalRequestId &&
      row.payload.outcome === 'cancelled')
    await events.wait(mark, 'armor.settled', row => row.subjectId === top.id)
    receipt.expectedFailure = true
  }
  const owner = await events.wait(mark, 'subject.started', row => row.subjectId === next.id)
  const path = `/v/${task.assets.datasetId}/tank/${next.tankId}.json`
  const request = await events.wait(mark, 'request.start', row => row.payload.safeRelativePath === path)
  expect(request).toMatchObject({ subjectId: next.id, selectionId: owner.selectionId,
    attempt: owner.attempt, sessionEpoch: owner.sessionEpoch })
  expect(request.payload.logicalRequestId).toMatch(new RegExp('^' + owner.sessionEpoch + '-[0-9]+$'))
  await verify(mark, next)
  await expect(card).toHaveAttribute('title', /SU-85/)
  receipt.verified = true
}
