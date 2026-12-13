import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { sampleRenderedStage, soakCanvasCheck } from './capture-policy.mjs'
import vm from 'node:vm'
import { captureSoak as capture } from './soak.mjs'

function captureSoak(options) {
  const { page } = options
  const window = new EventTarget()
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => options.initialFocus !== false })
  const observed = {
    probe: fn => fn === sampleRenderedStage ? page.probe(fn) : vm.runInNewContext('(' + fn + ')()', { window, document }),
    async callWith(fn, due) {
      const state = await page.callWith(fn, due)
      if (due && options.interrupt) options.interrupt(window, document)
      return { ...state, uninterrupted: window.__soakForeground?.valid() }
    },
  }
  return capture({ ...options, page: observed }).finally(() => assert.equal(window.__soakForeground, undefined))
}

test('后台观测保留真实焦点，前台长测拒绝同一无焦点窗口', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'wotb-soak-mode-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const seek = async () => ({ pageMs: 100, timeOrigin: 0, replayTime: 66 })
  let sampleMs
  // 页面精确相隔一秒，测试驱动在另一个时钟上立即收包。
  const page = {
    callWith: async (_, deadline) => {
      const pageMs = Math.max(100, deadline)
      sampleMs = pageMs
      return { pageMs, timeOrigin: 0, utc: new Date(pageMs).toISOString(), replayTime: 66 + (pageMs - 100) / 1000,
        foreground: false, lost: false, buffer: [959, 573], followed: 'test-vehicle' }
    },
    probe: async fn => {
      assert.equal(fn, sampleRenderedStage)
      return { width: 959, height: 573, pageMs: sampleMs, hash: sampleMs.toString(16).padStart(64, '0'), colors: 8 }
    },
  }
  const observe = (presentation, result) => captureSoak({
    page, seek, presentation, result, seconds: 1, tolerance: 0.5, file: join(directory, presentation + '.jsonl'),
  })
  await assert.rejects(captureSoak({ page, seek: assert.fail, initialFocus: false, result: {},
    file: join(directory, 'initial.jsonl') }), { stopReason: 'invalid-identity' })
  await assert.rejects(observe('foreground', {}), { stopReason: 'invalid-identity' })
  for (const interrupt of [
    window => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')) },
    (_, document) => document.dispatchEvent(new Event('visibilitychange')),
  ]) {
    const result = {}
    const focused = { ...page, callWith: async (...args) => ({ ...await page.callWith(...args), foreground: true }) }
    await assert.rejects(captureSoak({ page: focused, seek, interrupt, seconds: 1, tolerance: 0.5,
      file: join(directory, 'interrupted.jsonl'), result }), { stopReason: 'invalid-identity' })
    assert.equal(result.foregroundCheck.passed, false)
  }
  const result = {}
  await observe('offscreen', result)
  assert.equal(result.presentation, 'offscreen')
  assert.equal(result.stopReason, 'completed')
  assert.equal(result.canvasCheck, soakCanvasCheck)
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
    let sampleMs
    const page = {
      callWith: async (_, due) => {
        const pageMs = Math.max(1000, due)
        sampleMs = pageMs
        const state = { utc: new Date(20 + pageMs).toISOString(), pageMs, timeOrigin: 20,
          replayTime: 66 + (frozen ? 0 : (pageMs - 1000) / 1000), foreground: true, buffer: [960, 575], followed: 'vehicle' }
        if (due) await new Promise(resolve => setTimeout(resolve, 90))
        return state
      },
      probe: async () => ({ width: 960, height: 575, pageMs: sampleMs, hash: sampleMs.toString(16).padStart(64, '0'), colors: 3 }),
    }
    const result = {}
    const run = captureSoak({ page, seek, result, seconds: 1, tolerance: 0.05, file: join(directory, String(frozen) + '.jsonl') })
    if (frozen) await assert.rejects(run, { stopReason: 'renderer-frozen' })
    else { await run; assert.equal(result.elapsedMs, 1000) }
  }
})

test('每次 seek 重新核验画面，即使时钟、焦点和非单色画布一直正常', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wotb-soak-pixels-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const scenario of ['moving', 'frozen', 'seek-only', 'frozen-tail']) {
    let pageMs = 0, anchorMs = 0, loop = 0
    const seek = async () => {
      anchorMs = pageMs
      loop++
      return { pageMs, timeOrigin: 0, replayTime: 66 }
    }
    const page = {
      callWith: async (_, due) => {
        pageMs = Math.max(pageMs, due)
        return { pageMs, timeOrigin: 0, utc: new Date(pageMs).toISOString(),
          replayTime: 66 + (pageMs - anchorMs) / 1000, foreground: true, buffer: [959, 573], followed: 'vehicle' }
      },
      probe: async () => {
        let image = (pageMs - anchorMs) % 60000
        if (scenario === 'frozen' || (scenario === 'seek-only' && loop > 1)) image = 42
        if (scenario === 'frozen-tail') image = Math.min(image, 40000)
        return { width: 959, height: 573, pageMs, hash: image.toString(16).padStart(64, '0'), colors: 8 }
      },
    }
    const file = join(dir, scenario + '.jsonl')
    const result = {}
    const run = captureSoak({ page, seek, result, seconds: 120, tolerance: 2.5, file })
    if (scenario === 'moving') {
      await run
      assert.equal(result.loopsCompleted, 2)
      assert.equal(result.canvasCheck, soakCanvasCheck)
      const frames = readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse).filter(e => e.type === 'canvas')
      for (const n of [1, 2]) {
        const hashes = frames.filter(e => e.loop === n).map(e => e.hash)
        assert.equal(hashes.length, 13)
        assert.equal(hashes[0], hashes.at(-1))
        assert.equal(new Set(hashes).size, 12)
      }
    } else {
      await assert.rejects(run, { stopReason: 'renderer-frozen' })
      assert.equal(result.canvasCheck, undefined)
      if (scenario === 'seek-only') assert.equal(result.loopsCompleted, 1)
    }
  }
})
