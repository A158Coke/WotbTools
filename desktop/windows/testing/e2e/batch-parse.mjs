import { expect } from '@playwright/test'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { hash } from '../config.mjs'

const asset = (inputId, file, size, sha256) => ({ inputId, path: resolve(import.meta.dirname, '../../../../common', file), size, sha256 })
const first = asset('example', 'fixtures/replays/random-battle-example.wotbreplay', 1632348,
  '917d99b36273805a13dbd9e7199f2e9388a39b398390c16e654b33859a661477')
const second = asset('onboarding', 'assets/onboarding/replay-2.wotbreplay', 1772807,
  '35dceae9278e9e9ffae41525b8ee66ecfec484cefd54a52f3b61ee7d73d58b14')
const path = resolve(import.meta.dirname, 'invalid.wotbreplay')
const bytes = readFileSync(path)
const bad = { inputId: 'damaged', path, size: bytes.length, sha256: hash(bytes) }
const scenario = 'batch-parse'
export const cases = {
  'batch-success': { scenario, files: [second, first] },
  'batch-mixed': { scenario, files: [first, bad] },
  'batch-invalid': { scenario, files: [bad] },
  'batch-cancel': { scenario, files: [first], holdWorker: true },
}

export async function perform({ page, events, receipt, files, task }) {
  const byId = name => page.getByTestId(name)
  async function ingest() {
    const mark = events.mark()
    const [dialog] = await Promise.all([page.waitForEvent('filechooser'), byId('select-replay-files').click()])
    await dialog.setFiles(files.map(file => file.path))
    return mark
  }
  receipt.phase = 'import'
  let mark = await ingest()
  if (task.holdWorker) {
    await events.wait(mark, 'worker.ready', r => r.payload.held)
    await byId('processing-cancel').click()
    await events.wait(mark, 'subject.terminal', r => r.payload.terminal === 'cancelled')
    await expect(byId('select-replay-files')).toBeVisible()
    await expect(byId('processing-cancel')).toHaveCount(0)
    mark = await ingest()
  }
  receipt.phase = 'batch-results'
  const failed = files.filter(f => f.inputId === bad.inputId).length
  for (const file of files) {
    const owned = row => row.subjectId === file.inputId
    const end = await events.wait(mark, 'subject.terminal', owned)
    expect(end.payload.terminal).toBe(file.inputId === bad.inputId ? 'failed' : 'ready')
    expect(end.attempt).toBe(task.holdWorker ? 2 : 1)
    expect(end.replaySha256).toBe(file.sha256)
    const result = await events.wait(mark, 'batch.finalized', owned)
    expect(result.payload.phase).toBe(failed === files.length ? 'failed' : 'ready')
    expect(result.payload.participation).toBe(file.inputId === bad.inputId ? 'excluded' : 'accepted')
  }
  if (failed === files.length) await expect(byId('analysis-failure')).toBeVisible()
  else if (failed) await expect(byId('workspace-partial-failure')).toBeVisible()
  else await expect(byId('collection-trigger')).toBeVisible()
  receipt.expectedFailure = failed > 0
  receipt.verified = true
}
