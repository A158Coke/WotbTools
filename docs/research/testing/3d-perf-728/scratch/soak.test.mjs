import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { sampleRenderedStage } from './capture-policy.mjs'
import { captureSoak } from './soak.mjs'

test('后台观测保留真实焦点，前台长测拒绝同一无焦点窗口', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'wotb-soak-mode-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const seek = async () => ({ pageMs: 100, timeOrigin: 0, replayTime: 66 })
  // 页面精确相隔一秒，测试驱动在另一个时钟上立即收包。
  const page = {
    callWith: async (_, deadline) => {
      const pageMs = Math.max(100, deadline)
      return { pageMs, timeOrigin: 0, utc: new Date(pageMs).toISOString(), replayTime: 66 + (pageMs - 100) / 1000,
        foreground: false, lost: false, buffer: [959, 573], followed: 'test-vehicle' }
    },
    probe: async fn => { assert.equal(fn, sampleRenderedStage); return { colors: 8 } },
  }
  const observe = (presentation, result) => captureSoak({
    page, seek, presentation, result, seconds: 1, tolerance: 0.5, file: join(directory, presentation + '.jsonl'),
  })
  await assert.rejects(observe('foreground', {}), { stopReason: 'invalid-identity' })
  const result = {}
  await observe('offscreen', result)
  assert.equal(result.presentation, 'offscreen')
  assert.equal(result.stopReason, 'completed')
  const event = readFileSync(join(directory, 'offscreen.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    .find(row => row.type === 'sample')
  assert.equal(event.foreground, false)
  assert.deepEqual(event.buffer, [959, 573])
  assert.equal(result.elapsedMs, 1000)
})

test('调试往返延迟不改变回放进度，真实停帧仍会中止', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'wotb-soak-clock-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const seek = async () => ({ pageMs: 1000, timeOrigin: 20, replayTime: 66 })
  for (const frozen of [false, true]) {
    const page = {
      callWith: async (_, due) => {
        const pageMs = Math.max(1000, due)
        const state = { utc: new Date(20 + pageMs).toISOString(), pageMs, timeOrigin: 20,
          replayTime: 66 + (frozen ? 0 : (pageMs - 1000) / 1000), foreground: true, buffer: [960, 575], followed: 'vehicle' }
        if (due) await new Promise(resolve => setTimeout(resolve, 90))
        return state
      },
      probe: async () => ({ colors: 3 }),
    }
    const result = {}
    const run = captureSoak({ page, seek, result, seconds: 1, tolerance: 0.05, file: join(directory, String(frozen) + '.jsonl') })
    if (frozen) await assert.rejects(run, { stopReason: 'renderer-frozen' })
    else { await run; assert.equal(result.elapsedMs, 1000) }
  }
})
