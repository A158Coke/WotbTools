import { expect } from '@playwright/test'

// Locked index.json entries and independent SHA-256 of each raw terrain.u16.bin (512² samples).
const rockfield = {
  id: 'rockfield', mapKey: 'karelia', mapId: 1, variantId: 1, requiredLayers: ['terrain', 'scenery'],
  terrainSha256: '263bb3605e2e7965cb3a3ca0058e75f2400bbc61a1ab60ff4626591300e7aa83',
}
const fort = {
  id: 'fort', mapKey: 'fort', mapId: 8, variantId: 8, requiredLayers: ['terrain', 'scenery'],
  terrainSha256: 'c27b79a5f2b665cfd4f30c43cbcc8080c32e33da9e6ebc363813c0d2d6c226fd',
}
const base = {
  scenario: 'map-viewer', quality: 'low', camera: 'top',
  assets: {
    datasetId: '11.22.0_2', release: '11.22.0_2-20261211-modelparts1',
    contentDigest: 'sha256:5cb5380d57284bdf6631e7a0201f8f0c008fa6b6c60fac135fbc62f49cd1bfd7',
    manifestSha256: '621c78c7c1400b4a9b3a4d5a014379350bd27aaea0d8510996cec54ad5d28c71',
  },
}
const fault = { selectionId: 1, attempt: 1, assetPath: '/v/11.22.0_2/map/karelia/scenery.glb' }
export const cases = {
  'map-switch': { ...base, targets: [rockfield, fort], fault: { ...fault, kind: 'headers-pending' } },
  'map-recovery': { ...base, targets: [rockfield], fault: { ...fault, kind: 'fail-once' } },
}

export async function perform({ page, events, receipt, task }) {
  async function open(target) {
    await page.getByTestId('map-search').fill(target.mapKey)
    const cursor = events.mark()
    await page.getByTestId('map-card-' + target.mapKey).click()
    await page.getByTestId('map-mode-3d').click()
    return cursor
  }
  receipt.phase = 'map-open'
  const first = await open(rockfield)
  const hit = await events.wait(first, 'fault.hit', r => r.subjectId === rockfield.id)
  const previous = r => r.sessionEpoch === hit.sessionEpoch
  const switching = task.fault.kind === 'headers-pending'
  receipt.phase = switching ? 'map-cancel' : 'map-failure'
  if (switching) {
    await expect(page.getByTestId('scene3d-loading')).toBeVisible()
    receipt.expectedFailure = true
  } else {
    const result = await events.wait(first, 'subject.terminal', previous)
    expect(result.payload).toMatchObject({ terminal: 'failed', reason: 'required-layer-missing' })
    await expect(page.getByTestId('map-3d-asset-degraded')).toBeVisible()
  }
  await page.getByTestId('map-back').click()
  if (switching) {
    const result = await events.wait(first, 'subject.terminal', previous)
    expect(result.payload.terminal).toBe('cancelled')
  }
  await events.wait(first, 'fault.released', previous)
  const request = await events.wait(first, 'request.end', r => r.payload.logicalRequestId === hit.payload.logicalRequestId)
  expect(request.payload.outcome).toBe(switching ? 'cancelled' : 'failed')

  const target = switching ? fort : rockfield
  receipt.phase = 'map-reopen'
  const second = await open(target)
  await events.wait(first, 'map.settled', previous)
  const ready = await events.wait(second, 'subject.terminal', r => r.subjectId === target.id)
  expect(ready.payload.terminal).toBe('ready')
  expect(ready.sessionEpoch).toBeGreaterThan(hit.sessionEpoch)
  const current = r => r.sessionEpoch === ready.sessionEpoch
  const terrain = await events.wait(second, 'map.terrain', current)
  expect(terrain.payload).toMatchObject({ mapKey: target.mapKey, mapId: target.mapId,
    terrainSha256: target.terrainSha256, size: 512, samples: 262144, declaredMeshes: switching ? 107 : 112 })
  await expect(page.getByTestId('map-3d-stage').locator('canvas').first()).toBeVisible()
  await expect(page.getByTestId('scene3d-loading')).toBeHidden()
  await page.getByTestId('map-back').click()
  await expect(page.getByTestId('map-3d-pane')).toHaveCount(0)
  await events.wait(second, 'map.settled', current)
  receipt.verified = true
}
