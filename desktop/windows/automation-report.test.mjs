import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { interactionEvidence } from './testing/diagnostics/interaction.mjs'
import { collector } from './testing/diagnostics/collector.mjs'
import { windowStats, frameStats, systemValues } from './testing/diagnostics/statistics.mjs'
import { analyze } from './testing/diagnostics/analyze.mjs'
import { csv, compare, reportCommand } from './testing/diagnostics/report.mjs'
import { Selection } from './testing/evidence.mjs'
import { readJson, schedule } from './testing/config.mjs'

const task = {
  scenario: 'full-playback', speed: 1, quality: 'ultra', mode: 'background', sampleMs: 2000, rounds: 1,
  viewport: { width: 1280, height: 720, dpr: 1 }, order: ['replay-001'], replays: [{ inputId: 'replay-001', sha256: 'a'.repeat(64) }],
}
const [target] = schedule(task)
const owner = { inputId: target.inputId, selectionId: 1, attempt: 1, sourceId: 'r2',
  rendererEpoch: 1, sessionEpoch: 8, replaySha256: target.expectedReplaySha256 }
const identity = { expectedReplaySha256: owner.replaySha256, observedReplaySha256: owner.replaySha256 }
const state = sec => ({ rawTimeSec: sec + 3, startRawSec: 3, endRawSec: 19, elapsedReplaySec: sec,
  speed: 1, renderSequence: sec + 1, quality: 'ultra', camera: 'top', textures: 33 })

test('旧会话、暂停和无尾帧不能证明完成，摘要不一致不能被后续成功覆盖', () => {
  const proof = new Selection(target, owner, task)
  const accept = (event, payload, who = owner) => proof.accept({ ...who, event, payload })
  accept('identity.verified', identity, { ...owner, sessionEpoch: 7 })
  assert.equal(proof.problem(), 'identity-missing')
  accept('identity.verified', identity)
  accept('frame.firstSubmitted', { renderSequence: 1 })
  accept('frame.observed', { valid: true, renderSequence: 1 })
  accept('playback.started', state(0))
  accept('playback.progress', state(4))
  accept('playback.progress', state(15))
  accept('playback.paused', {})
  accept('playback.ended', { ...state(16), reason: 'natural', tailSubmitted: false })
  assert.equal(proof.problem(), 'natural-end-missing')
  accept('playback.ended', { ...state(16), reason: 'natural', tailSubmitted: true })
  assert.equal(proof.problem(), null)
  accept('playback.progress', state(16), { ...owner, replaySha256: '0'.repeat(64) })
  assert.equal(proof.problem(), 'wrong-replay')
})

test('稳定窗口按有效采样桶计数，零、缺口、短窗、长帧与不完整拓扑分别处理', () => {
  const sparse = [5, 5.1, 5.2, 14, 15].map(elapsed => ({ elapsed, value: 12 }))
  assert.equal(windowStats(sparse, 2, 3).coverage, 0.4)
  assert.equal(windowStats(sparse, 2, 3).p50, null)
  const frames = frameStats(Array.from({ length: 10 }, (_, i) => [i, i * 1000, i + 5, i === 0 ? null : i === 9 ? 100 : 20]))
  assert.equal(frames.stable.p95, 100)
  assert.equal(frames.longFrames[1].denominator, 9)
  assert.equal(frames.longFrames[1].count, 1)
  const values = systemValues({ processes: [{ role: 'gpu-process', gpu: [{ dedicatedBytes: 0, sharedBytes: 8 }] }],
    knownSubtotal: { privateCommitBytes: 42 }, treeTotal: null })
  assert.equal(values.gpuDedicatedBytes, 0)
  assert.equal(values.privateCommitBytes, null)
  assert.equal(systemValues({ processes: [] }).gpuSharedBytes, null)
})

function fixture(t, manual = false, assetEvent) {
  const dir = mkdtempSync(join(tmpdir(), 'replay-lab-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const manifest = { runId: crypto.randomUUID(), caseId: manual ? 'import-and-play' : task.scenario, schemaVersion: 1,
    task: manual ? { ...task, scenario: 'manual', quickObserveReplaySeconds: 15 } : task,
    environment: {}, build: { source: 'b'.repeat(40), wasmCommit: 'c'.repeat(40),
      packageSha256: 'f'.repeat(64), electronVersion: '45.6.1' } }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  const stream = collector(dir, { ...manifest, telemetryMiB: 1 })
  const sequence = { renderer: 0, host: 0, windows: 0 }
  function send(producer, event, payload, producerMonoMs = 0) {
    stream.append(producer, { owner, event, payload, producerSeq: ++sequence[producer], producerMonoMs, utc: new Date().toISOString() })
  }
  const emit = (...args) => send('renderer', ...args)
  stream.local('run.started')
  for (const producer of ['renderer', 'windows']) stream.local('clock.mapping', { producer, offsetMs: 0, uncertaintyMs: 1 })
  send('host', 'host.environment', { electron: '45.6.1', isolated: true, sandbox: true })
  emit('asset.version', { datasetId: 'sample', digest: 'a'.repeat(64) })
  emit('selection.requested', {})
  emit('selection.committed', {}, 10)
  emit('identity.verified', identity, 20)
  emit('load.span', { stage: '<script>untrusted</script>', status: 'ok', token: 'PRIVATE_TOKEN' })
  emit('frame.firstSubmitted', { renderSequence: 1, lastRenderAt: 100 }, 102)
  if (assetEvent) emit(assetEvent, { count: 1, issues: [{ key: 'decals', status: 'failed' }] }, 103)
  emit('scene.environment', { renderer: 'Test GPU', hardware: true, quality: 'ultra', camera: 'top' })
  emit('frame.observed', { renderSequence: 1, valid: true, capturedAt: 100, probeMs: 3 }, 110)
  const position = manual ? 3 : 0
  emit('playback.started', state(position), 1000)
  for (let t = position + 1; t <= (manual ? 6 : 16); t++) {
    const at = 1000 + t * 1000
    emit('render.samples', { samples: [[t + 1, at, t, 1000]] }, at)
    emit('frame.observed', { renderSequence: t + 1, valid: true, capturedAt: at, probeMs: 2 }, at)
    emit('playback.progress', state(t), at)
    if (t % 2 === 1) send('windows', 'process.sample', {
      processes: [{ pid: 123, creationTime: '1', privateCommitBytes: 100 * t, workingSetBytes: 50 }],
      complete: true, treeTotal: { privateCommitBytes: 100 * t, workingSetBytes: 50 },
    }, at)
  }
  if (manual) stream.local('interaction.finished', { outcome: 'passed' })
  else {
    emit('playback.ended', { ...state(16), reason: 'natural', tailSubmitted: true }, 17000)
    emit('selection.finished', { ...state(16), durationSec: 16 }, 17001)
  }
  stream.local('run.stopping')
  if (manual) stream.local('worker.gone', { exitCode: 0 })
  stream.local('run.finished', { outcome: 'completed', cleanup: true, code: 0 })
  stream.close()
  return dir
}

test('故障未命中仍失败，报告保留停止时的采样超时且不改变旧记录', async t => {
  const dir = fixture(t)
  assert.equal(Object.hasOwn(await analyze(dir), 'sampling'), false)
  const file = join(dir, 'events.ndjson')
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const done = rows.find(row => row.event === 'run.finished')
  Object.assign(done.payload, { outcome: 'failed', code: 2, reason: 'fault-not-hit',
    sampling: { stopReason: 'sampler-unresponsive', sampleAgeAtStopMs: 15001,
      hostAgeAtStopMs: 900, maxTickGapMs: 470, extra: 'private' } })
  writeFileSync(file, rows.map(row => JSON.stringify(row) + '\n').join(''))
  const os = join(dir, 'process-samples.ndjson')
  const samples = readFileSync(os, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  samples[0].payload.durationMs = 12.5
  samples[1].payload.durationMs = 3
  writeFileSync(os, samples.map(row => JSON.stringify(row) + '\n').join(''))
  const result = await analyze(dir)
  assert.equal(result.outcome, 'failed')
  assert.equal(result.reason, 'fault-not-hit')
  assert.deepEqual(result.sampling, {
    stopReason: 'sampler-unresponsive', sampleAgeAtStopMs: 15001, maxSampleMs: 12.5,
    hostAgeAtStopMs: 900, maxTickGapMs: 470, samplerPriority: null,
  })
})

test('可选资源警告在离线报告中保留，只有实际降级才标记场次降级', async t => {
  for (const [event, outcome, label] of [
    ['scene.assetWarning', 'completed', '可选资源警告'],
    ['scene.degraded', 'completed-degraded', '降级'],
  ]) {
    const dir = fixture(t, true, event)
    assert.equal(await reportCommand(['--input', dir]), 0)
    const scene = readJson(join(dir, 'summary.json')).scenes[0]
    assert.equal(scene.outcome, outcome)
    assert.deepEqual(scene.issues, [{ key: 'decals', status: 'failed' }])
    assert.ok(readFileSync(join(dir, 'report.html'), 'utf8').includes(label + '　decals failed'))
  }
})

test('手动操作允许从当前时刻短播，同场迟到的错误摘要、时钟倒退和证据缺失均不能通过', async t => {
  const dir = fixture(t, true)
  const file = join(dir, 'events.ndjson')
  const raw = readFileSync(file, 'utf8')
  const baseline = await analyze(dir)
  assert.equal(baseline.outcome, 'completed')
  assert.equal(baseline.scenes[0].invalid, 'manual-interaction')
  assert.equal(baseline.scenes[0].comparable, false)
  for (const [reason, corrupt] of [
    ['wrong-replay', row => { row.replaySha256 = 'b'.repeat(64) }],
    ['clock-discontinuity', row => { row.payload.rawTimeSec = 1 }],
    ['progress-unproven', (_, rows) => {
      for (const item of rows.filter(r => r.event === 'playback.progress')) item.payload.renderSequence = 4
    }],
  ]) {
    const rows = raw.trim().split('\n').map(line => JSON.parse(line))
    corrupt(rows.findLast(row => row.event === 'playback.progress'), rows)
    writeFileSync(file, rows.map(row => JSON.stringify(row) + '\n').join(''))
    const result = await analyze(dir)
    assert.equal(result.scenes[0].invalid, reason)
    assert.equal(result.scenes[0].outcome, 'incomplete-evidence')
    assert.equal(result.outcome, 'incomplete-evidence')
    assert.equal(result.completed, 0)
    assert.equal(result.gaps[0].reason, 'unproven-interaction')
  }
})

test('重放原始记录发现摘要漂移、截断与序号断口，分享材料排除未知字段', async t => {
  const dir = fixture(t)
  const args = ['--input', dir]
  assert.equal(await reportCommand(args), 0)
  const summary = readJson(join(dir, 'summary.json'))
  assert.equal(summary.build.source, 'b'.repeat(40))
  assert.equal(summary.build.wasmCommit, 'c'.repeat(40))
  assert.equal(summary.scenes[0].metrics.privateCommitBytes.stable.p50, 900)
  assert.equal(summary.scenes[0].firstSubmittedMs, 100)
  assert.equal(summary.scenes[0].firstVisualMs, 100)
  assert.equal(summary.scenes[0].visual.firstProbeMs, 3)
  assert.equal(summary.scenes[0].natural, true)
  assert.equal(await reportCommand([...args, '--verify']), 0)
  assert.doesNotMatch(readFileSync(join(dir, 'report.html'), 'utf8'), /<script|PRIVATE_TOKEN|untrusted/)
  assert.equal(csv('=CMD("x")'), '"\'=CMD(""x"")"')
  summary.scenes[0].firstVisualMs = 112
  writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary))
  await assert.rejects(reportCommand([...args, '--verify']), /summary-drift/)
  const shard = join(dir, 'render-samples.ndjson')
  writeFileSync(shard, readFileSync(shard, 'utf8').split('\n').slice(1).join('\n'))
  appendFileSync(shard, '{"event":')
  const os = join(dir, 'process-samples.ndjson')
  writeFileSync(os, readFileSync(os, 'utf8').replace('"treeTotal":{"privateCommitBytes":100,', '"treeTotal":{"privateCommitBytes":200,'))
  const partial = await analyze(dir)
  assert.equal(partial.outcome, 'incomplete-evidence')
  assert.ok(partial.gaps.some(g => g.reason === 'sequence'))
  assert.ok(partial.gaps.some(g => g.reason === 'tree-total-mismatch'))
  assert.equal(partial.gaps.find(g => g.reason === 'truncated-tail').bytes, 9)
})

test('仅对齐相同实测摘要，不合并 offscreen 和普通窗口', async t => {
  const a = await analyze(fixture(t)), b = await analyze(fixture(t))
  assert.equal(compare([a, b])[0].comparable, true)
  b.settings.mode = 'offscreen'
  assert.equal(compare([a, b])[0].comparable, false)
  b.scenes[0].observedReplaySha256 = 'e'.repeat(64)
  assert.deepEqual(compare([a, b]), [])
})

test('首个有效画面没有合法同源采集时刻时，不以哈希事件或后续探针时间回填', async t => {
  const dir = fixture(t)
  const file = join(dir, 'events.ndjson')
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const visual = rows.find(r => r.event === 'frame.observed')
  for (const invalid of [undefined, null, '100', -5, 99, 111]) {
    visual.payload.capturedAt = invalid
    writeFileSync(file, rows.map(row => JSON.stringify(row) + '\n').join(''))
    const report = await analyze(dir)
    assert.equal(report.scenes[0].firstVisualMs, null)
    assert.equal(report.scenes[0].visual.missingCaptureTimes, 1)
    assert.equal(report.outcome, 'incomplete-evidence')
    assert.equal(report.scenes[0].comparable, false)
  }
})

test('结束后可继续提交静态帧，但最后一帧播放记录必须与自然结束事件吻合', async t => {
  const dir = fixture(t)
  const events = join(dir, 'events.ndjson')
  const rows = readFileSync(events, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const save = () => writeFileSync(events, rows.map(row => JSON.stringify(row) + '\n').join(''))
  rows.find(r => r.event === 'selection.finished').payload.renderSequence += 3
  save()
  assert.equal((await analyze(dir)).outcome, 'completed')
  rows.find(r => r.event === 'playback.ended').payload.renderSequence++
  save()
  const partial = await analyze(dir)
  assert.equal(partial.outcome, 'incomplete-evidence')
  assert.equal(partial.scenes[0].natural, false)
})

test('首发原因与未命中分列，失败后的推进不能改写失败位置或泄露原始字段', async t => {
  const dir = fixture(t, true)
  const manifest = readJson(join(dir, 'manifest.json'))
  manifest.interactionDiagnostics = { version: 1 }
  manifest.task.fault = { kind: 'headers-pending' }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  const path = join(dir, 'events.ndjson')
  const rows = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const last = rows.find(r => r.event === 'playback.progress')
  const finish = rows.find(r => r.event === 'interaction.finished')
  finish.payload = { outcome: 'failed', phase: 'clock-label', diagnosis: 'undetermined',
    primaryFailure: { assertionId: 'clock-label', observed: 'left-unchanged', owner, cutoff: last.observedMonoMs,
      lastValidProgress: { producerSeq: last.producerSeq }, secret: 'PRIVATE_TOKEN' } }
  rows.at(-1).payload = { outcome: 'failed', reason: 'clock-label', cleanup: true, code: 1 }
  writeFileSync(path, rows.map(r => JSON.stringify(r) + '\n').join(''))
  assert.equal(await reportCommand(['--input', dir]), 1)
  const result = readJson(join(dir, 'summary.json'))
  assert.equal(result.reason, 'clock-label')
  assert.equal(result.primaryFailure.lastValidProgress.elapsedReplaySec, 4)
  assert.equal(result.afterFailure.elapsedReplaySec, 6)
  assert.equal(result.faultStatus.hit, false)
  assert.equal(result.evidenceCoverage.essentialAnchorMissing, true)
  assert.equal(result.evidenceCoverage.sourceGap, false)
  const html = readFileSync(join(dir, 'report.html'), 'utf8')
  assert.match(html, /left-unchanged/)
  assert.match(html, /href="interaction.ndjson"/)
  const data = readFileSync(join(dir, 'interaction.ndjson'), 'utf8')
  assert.doesNotMatch(data + html + JSON.stringify(result), /PRIVATE_TOKEN|untrusted/)
  assert.ok(data.trim().split('\n').map(s => JSON.parse(s)).every(row => row.projection === 1))
  assert.equal(await reportCommand(['--input', dir, '--verify']), 1)
})

test('投影保留必需锚点，预算淘汰与原始序列缺口独立', () => {
  for (const overflow of [false, true]) {
    const projection = interactionEvidence({ task: {}, caseId: 'startup' })
    const lines = []
    const send = (event, seq) => projection.accept({ ...owner, event, producerSeq: seq, observedMonoMs: seq,
      payload: { status: 'ok', safeRelativePath: '/map/foo/scenery.glb?token=PRIVATE', stack: 'PRIVATE' } })
    send('selection.requested', 1)
    for (let i = 2; i <= 1200; i++) send(overflow ? 'load.stage' : 'heartbeat', i)
    send('run.finished', 1201)
    const result = { gapCount: 0 }
    projection.finish(result, lines)
    assert.ok(Buffer.byteLength(lines.join('\n') + '\n') <= 256 * 1024)
    assert.doesNotMatch(lines.join(''), /PRIVATE/)
    assert.equal(result.evidenceCoverage.essentialAnchorMissing, overflow)
    assert.equal(result.evidenceCoverage.sourceGap, false)
    if (!overflow) {
      assert.equal(result.evidenceCoverage.budgetDropped, 1071)
      assert.equal(lines.length, 130)
      assert.equal(JSON.parse(lines[0]).event, 'selection.requested')
    }
  }
})

test('仅允许无注入对照的已验证 A 恢复时间范围后直接撤销，不能拼接新进度', () => {
  const ready = (caseId = 'select-after-ready', who = owner) => {
    const proof = new Selection(target, who, { ...task, scenario: 'manual' }, caseId)
    const emit = (event, payload = {}) => proof.accept({ ...who, event, payload, producerMonoMs: 100 })
    emit('identity.verified', identity)
    emit('frame.firstSubmitted', { renderSequence: 1 })
    emit('frame.observed', { renderSequence: 1, valid: true })
    emit('playback.started', state(0))
    emit('playback.progress', state(1))
    emit('playback.progress', state(2))
    assert.equal(proof.problem(), null)
    emit('timeline.changed', { startRawSec: 3.1, endRawSec: 19.2 })
    assert.equal(proof.problem(), 'interrupted-timeline')
    return { proof, emit }
  }
  const cancel = ({ emit }) => {
    emit('load.stage', { stage: 'cancelled', stageAtFailure: 'ready' })
    emit('render.samples', { samples: [[1, 90]] })
    emit('selection.cancelled')
  }
  const valid = ready()
  cancel(valid)
  assert.equal(valid.proof.problem(), null)
  for (const invalid of [ready('import-and-play'), ready('select-after-ready', { ...owner, selectionId: 2 })]) {
    cancel(invalid)
    assert.equal(invalid.proof.problem(), 'interrupted-timeline')
  }
  for (const [event, payload] of [['playback.progress', state(3)], ['playback.seek'], ['render.samples', { samples: [[2, 101]] }]]) {
    const interrupted = ready()
    interrupted.emit(event, payload)
    cancel(interrupted)
    assert.equal(interrupted.proof.problem(), 'interrupted-timeline')
  }
})

test('监督器在回执之前停止，保留同场最后真实进展并分开收尾观测', () => {
  const evidence = interactionEvidence({ task, caseId: 'import-and-play' })
  const send = (event, seq, payload) => evidence.accept({ ...owner, event, producerSeq: seq,
    producer: event.startsWith('run.') ? 'supervisor' : 'renderer', observedMonoMs: seq, producerMonoMs: seq, payload })
  const progress = sec => ({ ...state(sec), rangeRevision: 1, playing: true, sceneActive: true })
  send('playback.progress', 1, progress(1))
  send('playback.progress', 2, progress(2))
  send('playback.progress', 3, progress(2))
  send('run.stopping', 4, { code: 1, reason: 'renderer-unresponsive' })
  send('playback.progress', 5, progress(3))
  send('run.finished', 6, { cleanup: true })
  const result = { gapCount: 0, cleanup: true }
  evidence.finish(result)
  assert.equal(result.primaryFailure.code, 'renderer-unresponsive')
  assert.equal(result.primaryFailure.owner.sessionEpoch, 8)
  assert.equal(result.primaryFailure.lastValidProgress.producerSeq, 2)
  assert.equal(result.afterFailure.elapsedReplaySec, 3)
})

test('旧场专属请求拖到 shutdown 才结束时不能通过，共享请求单独计算', () => {
  const assets = { datasetId: 'sample', digest: 'sha256:' + 'a'.repeat(64) }
  const scene = { ...owner, ...identity, firstSubmittedMs: 100 }
  const next = { ...scene, selectionId: 2, sessionEpoch: 9, scene: { mapKey: 'plant' } }
  for (const scope of ['selection', 'shared']) {
    const evidence = interactionEvidence({ task, caseId: 'select-after-ready' })
    evidence.accept({ ...owner, event: 'selection.cancelled', payload: {} })
    evidence.accept({ ...next, event: 'frame.observed', payload: { valid: true } })
    evidence.accept({ producer: 'supervisor', event: 'interaction.finished', payload: { assetCheck: { start: assets, end: assets } } })
    evidence.accept({ event: 'run.finished', payload: {} })
    const result = { assets, scenes: [scene, next], gapCount: 0,
      pending: [{ selectionId: 1, scope, outcome: 'pending' }],
      requests: [{ selectionId: 1, scope, outcome: 'cancelled', reason: 'shutdown' },
        { selectionId: 2, sessionEpoch: 9, safeRelativePath: '/map/plant/scenery.glb',
          outcome: 'completed', loadedBytes: 100, parseStatus: 'complete' }] }
    evidence.finish(result)
    assert.equal(result.evidenceCoverage.essentialAnchorMissing, scope === 'selection')
  }
})

test('相同接收时间也按失败时已观察的 renderer 序号区分后续进展', () => {
  const evidence = interactionEvidence({ task, caseId: 'import-and-play' })
  for (const seq of [2, 4]) {
    evidence.accept({ ...owner, event: 'playback.progress', producer: 'renderer', producerSeq: seq,
      observedMonoMs: 200, payload: state(seq) })
  }
  evidence.accept({ event: 'interaction.finished', producer: 'supervisor', payload: {
    primaryFailure: { assertionId: 'clock-progress', owner, cutoff: 200, rendererCutoffSeq: 3,
      lastValidProgress: { producerSeq: 2 } },
  } })
  evidence.accept({ event: 'run.finished', payload: {} })
  const result = { gapCount: 0 }
  evidence.finish(result)
  assert.equal(result.primaryFailure.lastValidProgress.elapsedReplaySec, 2)
  assert.equal(result.afterFailure.elapsedReplaySec, 4)
})

test('等待故障先超时，收尾才出现的加载保护必须保留为后续事实', () => {
  const projection = interactionEvidence({ task, caseId: 'select-while-loading' })
  const send = (event, seq, payload, producer = 'renderer') => projection.accept({
    ...owner, event, producer, producerSeq: seq, observedMonoMs: seq, payload,
  })
  send('interaction.finished', 175, { primaryFailure: {
    owner, assertionId: 'fault-hit', observed: 'replay-parse', rendererCutoffSeq: 170,
  } }, 'supervisor')
  send('load.stage', 180, { stage: 'failed', stageAtFailure: 'replay-parse', code: 'LOAD_TIMEOUT' })
  send('load.stage', 181, { stage: 'cancelled', code: 'AbortError' })
  send('run.finished', 182, { cleanup: true }, 'supervisor')
  const result = { scenes: [], requests: [], pending: [], gapCount: 0, cleanup: true }
  projection.finish(result)
  assert.equal(result.primaryFailure.assertionId, 'fault-hit')
  assert.equal(result.faultStatus.hit, false)
  assert.deepEqual(result.afterFailure.loadFailure, { stage: 'replay-parse', code: 'LOAD_TIMEOUT', producerSeq: 180 })
})
