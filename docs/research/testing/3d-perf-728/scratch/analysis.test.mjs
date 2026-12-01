import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { rafMetrics } from './analyze.mjs'
import { groupCaptures } from './summarize.mjs'

test('回调 FPS、最慢 1% 和 nearest-rank 从原始间隔重算，保留末尾长帧', () => {
  const stamps = [100]
  for (const dt of [...Array(198).fill(10), 100, 300]) stamps.push(stamps.at(-1) + dt)
  const metrics = rafMetrics(stamps, 2400)
  assert.equal(metrics.n, 200)
  assert.equal(metrics.p99, 10)
  assert.equal(metrics.max, 300)
  assert.equal(metrics.callbackFps, 200000 / 2380)
  assert.equal(metrics.onePercentLow, 5)
  assert.deepEqual(metrics.longFrames.find(row => row.threshold === 100), { threshold: 100, count: 1, perMinute: 25 })
  assert.equal(rafMetrics(stamps).longFrames[0].perMinute, null)
  assert.throws(() => rafMetrics(stamps, 2000), /壁钟/)
  assert.throws(() => rafMetrics([0, 2, 2]), /递增/)
  assert.throws(() => rafMetrics([0, NaN]), /时间戳/)
})

test('脚本入口接受无 profiler 的评分轮，保留损坏、失败、历史和身份不完整的轮次', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wotb-1145-analysis-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = join(dir, 'out')
  mkdirSync(out)
  const run = { name: 'smoke', scenario: 'follow-mid', rate: 1, captureMode: 'score', frameStat: null,
    raf: { ts: [0, 15, 221], lt: [], wallDurationMs: 221 } }
  const put = (name, data) => writeFileSync(join(out, name), JSON.stringify(data))
  put('smoke-score.json', { ...run, schemaVersion: 2, runId: 'first', stopReason: 'completed', runtime: 'edge', repetition: 1 })
  put('smoke-legacy.json', run)
  put('smoke-timeout.json', { ...run, stopReason: 'deadline', error: 'watchdog: canvas | timeout' })
  put('smoke-cover.json', [{ t: 1 }])
  writeFileSync(join(out, 'smoke-broken.json'), '{')
  put('other.json', run)
  const cli = name => execFileSync(process.execPath, [join(import.meta.dirname, name), 'smoke'], { cwd: dir, encoding: 'utf8' })
  cli('analyze.mjs')
  const md = readFileSync(join(dir, 'summary-table.md'), 'utf8')
  assert.match(md, /smoke-score\.json.*completed.*206\.0/)
  assert.match(md, /smoke-timeout\.json.*deadline/)
  assert.match(md, /smoke-broken\.json.*instrumentation-failure/)
  assert.doesNotMatch(md, /other\.json|smoke-cover\.json|NaN|undefined/)
  const groups = cli('summarize.mjs')
  assert.match(groups, /smoke-score\.json.*invalid-identity/)
  assert.match(groups, /smoke-legacy\.json.*legacy/)
  assert.match(groups, /smoke-timeout\.json.*deadline/)
  assert.doesNotMatch(groups, /配对摘要/)
})

test('四组共享相同工作负载，只按实际不变量及实验轮次配对', () => {
  const digest = 'a'.repeat(64)
  const identity = {
    protocolSha256: digest, collectorSha256: digest, patchSha256: digest, replaySha256: digest, wasmSha256: digest,
    assetManifestSha256: digest, cameraPathSha256: digest, sourceSha: 'a'.repeat(40), wasmCommit: 'b'.repeat(40),
    workerHashes: [digest], dataset: 'fixed', renderer: 'test GPU', scenario: 'follow-mid',
    replayStart: 66, replayEnd: 126, playbackSpeed: '1x', captureMode: 'score', camera: 'follow', quality: 'mid',
    vehicleEid: '123', armorHighlight: 0, dynres: 0, hooks: [], cpuMetrics: false,
    seconds: 60, rate: 1, viewport: { window: [800, 600], stage: [600, 400], buffer: [600, 400], deviceDpr: 1, foreground: true },
    environment: { osBuild: 'test', cpu: 'test', ram: 16, gpuInventory: 'test', driverVersion: 'test', powerMode: 'AC',
      refreshRate: 60, cacheCondition: 'clean profile', adapter: 'test', adapterEvidenceSource: 'test', fov: 60,
      contactShadows: true, logDepth: true, replayToleranceSeconds: 0.5 },
  }
  const capture = (runtime, changes = {}) => ({
    file: runtime + '.json', outcome: 'completed',
    run: { schemaVersion: 2, runtime, runId: 'block1-' + runtime, repetition: 1, actualArtifactSha256: digest,
      mainContext: { observedRenderer: 'test GPU', contextLost: false },
      captureMode: 'score', scenario: 'follow-mid', rate: 1, raf: { wallDurationMs: 60000 }, pairingIdentity: identity, ...changes },
  })
  const captures = ['edge', 'chrome', 'tauri', 'electron'].map(runtime => capture(runtime))
  captures[2].run.actualArtifactSha256 = 'b'.repeat(64)
  captures[2].run.pairingIdentity = Object.fromEntries(Object.entries(identity).reverse())
  captures.push(capture('edge', { repetition: 2 }))
  captures.push(capture('electron', { pairingIdentity: { ...identity, replaySha256: 'c'.repeat(64) } }))
  captures.push(capture('tauri', { pairingIdentity: { ...identity, workerHashes: [] } }))
  captures.push(capture('edge', { captureMode: 'diagnostic' }))
  for (const mainContext of [undefined, { observedRenderer: null, contextLost: false },
    { observedRenderer: 'other GPU', contextLost: false }, { observedRenderer: 'test GPU', contextLost: true }]) {
    captures.push(capture('tauri', { mainContext, gpuRuntime: { renderer: 'test GPU' } }))
  }
  const { groups, unpaired } = groupCaptures(captures)
  assert.deepEqual([...groups.values()].map(blocks => [...blocks.values()].map(rows => rows.length)), [[4, 1], [1]])
  assert.equal(unpaired.length, 6)
  assert.ok(unpaired.every(c => c.outcome === 'invalid-identity'))
  assert.ok(unpaired.slice(2).every(c => c.detail.includes('live replay canvas')))
})
