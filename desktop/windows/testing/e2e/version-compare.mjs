import { expect } from '@playwright/test'

// Independent snapshot pins. Never derive these from the worker response.
const summary = { id: 'summary', kind: 'summary' }
const pair = {
  scenario: 'version-compare', fixture: 'compare-v1',
  from: {
    dataset: 'lab-a', release: 'lab-a-1',
    manifestSha256: 'e867a643f1ea6cc102943bf590ba86500e01eea9b43eeaa9ef6128149c60ddb6',
    contentDigest: 'sha256:57824517e80e747d59994a1ad4192a6bb7dfa052150ebd2cd11f8222dc048afc',
  },
  to: {
    dataset: 'lab-b', release: 'lab-b-1',
    manifestSha256: '13f284f47fada32a4da7fde1271da99a641ae346859f24db3a6aefe54114a957',
    contentDigest: 'sha256:7bbc9e889ec7fd283c14565b60b4060d3620d55e44ebb95212474b1dfbdcd38a',
  },
}
export const cases = {
  'compare-details': {
    ...pair, targets: [summary, { id: 'tank', kind: 'tank', resourceId: 42 },
      { id: 'map', kind: 'map', resourceId: 9001 }, { id: 'armor', kind: 'armor', resourceId: 42, configKey: '1/2' }],
  },
  'compare-retry': {
    ...pair, targets: [summary], fault: { kind: 'fail-once', assetPath: '/v/lab-b/manifest.json',
      selectionId: 1, attempt: 1, side: 'to' },
  },
}

export async function perform({ page, events, task, receipt }) {
  const terminal = (cursor, id, state = 'ready') => events.wait(cursor, 'subject.terminal',
    row => row.subjectId === id && row.payload.terminal === state)
  let cursor = 0
  if (task.fault) {
    await events.wait(0, 'fault.hit', row => row.side === 'to')
    await terminal(0, 'summary', 'failed')
    await expect(page.locator('.vd-state .vd-error')).toContainText('404')
    await expect(page.locator('.vd-changes')).toHaveCount(0)
    cursor = events.mark()
    await page.locator('.vd-state button').click()
  }
  const ready = await terminal(cursor, 'summary')
  expect(ready.attempt).toBe(task.fault ? 2 : 1)
  await expect(page.locator('.vd-changes')).toBeVisible()
  for (const side of ['from', 'to']) {
    await expect(page.locator('#vd-' + side + '-value')).toContainText(task[side].dataset)
    const observed = await events.wait(cursor, 'compare.identity', r => r.subjectId === 'summary' && r.side === side)
    expect(observed.payload).toMatchObject(task[side])
  }
  for (const target of task.targets.slice(1)) {
    cursor = events.mark()
    const section = page.locator('#vd-section-' + (target.kind === 'armor' ? 'armor' : target.kind + 's'))
    await section.locator(':scope > summary').click()
    if (target.kind === 'map') {
      await section.locator('.vd-map-row').filter({ hasText: 'Lab Square' }).click()
      await expect(page.locator('.vd-map tbody')).toContainText(/collision.health.*100.*120/s)
      await terminal(cursor, target.id)
      await page.locator('.dialog-close').click()
    } else {
      const card = section.locator('[data-tank-id="42"]')
      await card.locator('.vd-card-summary').click()
      if (target.kind === 'tank') await expect(card.locator('.vd-card-content')).toContainText(/100.*120/s)
      else {
        await card.locator('.vd-armor-canvas').scrollIntoViewIfNeeded()
        await expect(card.locator('.vd-armor-compare-meta')).toBeVisible()
        for (const side of ['from', 'to']) await events.wait(cursor, 'compare.frame', row => row.side === side)
      }
      await terminal(cursor, target.id)
      await card.locator('.vd-card-summary').click()
      if (target.kind === 'armor') await events.wait(cursor, 'compare.released')
    }
  }
  receipt.verified = true
}
