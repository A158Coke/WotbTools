import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { belongsTo, journal, ownsElectron, failureSignal, bounded } from './testing/e2e/journal.mjs'
import { diagnostics, failureContext, listening, freezeFailure, sameAssets, checkpoint, reportFailure } from './testing/e2e/artifacts.mjs'
import { clickFor3D } from './testing/e2e/replay.page.mjs'
import { clockWindow, labelNeighbors, labelStatus, parseLabel, verifyClock } from './testing/e2e/clock.mjs'
import { prepareDirectory, launchJob } from './testing/isolation.mjs'

const current = {
  schemaVersion: 1, runId: 'run', rendererEpoch: 1, sessionEpoch: 4,
  selectionId: 3, attempt: 2, inputId: 'fixture', sourceId: 'r0',
}
const old = { ...current, sessionEpoch: 3, attempt: 1 }

test('Windows 首次启动在空目录创建独立 profile，拒绝复用原任务', { skip: process.platform !== 'win32', timeout: 130000 }, t => {
  const root = mkdtempSync(join(tmpdir(), 'ui-acl-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const task = { telemetryMiB: 1, cacheMiB: 64 }
  assert.equal(prepareDirectory(root, 'probe', task), join(root, 'probe'))
  assert.throws(() => prepareDirectory(root, 'probe', task), /run-acl-create-failed/)
})

test('交互采样只复用相同进程实例的关系，成员变化或 PID 复用后必须重新查询',
  { skip: process.platform !== 'win32', timeout: 90000 }, () => {
    const script = `
      $ErrorActionPreference = 'Stop'
      . "$env:TOPOLOGY_SCRIPT"
      $first = Get-RunTopology @($PID) $true
      $stable = Get-RunTopology @($PID) $true
      $members = @($PID, [int]$env:TEST_PARENT_PID)
      $changed = Get-RunTopology $members $true
      function Get-CimInstance { throw 'injected failure' }
      $hit = Get-RunTopology $members $true
      # Same PIDs with a different creation time must not fall back to stale roles.
      $script:previousTopology.Stamp = "$PID/0,$env:TEST_PARENT_PID/0"
      $reused = try { Get-RunTopology $members $true } catch { $_.Exception.Message }
      $rootId = [int]$env:TEST_PARENT_PID
      $clientId = [int]::MaxValue
      $noSampler = try { Get-SampledMembers @($rootId) $rootId $clientId $true } catch { $_.Exception.Message }
      $unseen = try { Get-SampledMembers @($PID) $rootId $clientId $false } catch { $_.Exception.Message }
      $exited = try { Get-SampledMembers $members $rootId $clientId $true } catch { $_.Exception.Message }
      [pscustomobject]@{
        sources=@($first.Source, $stable.Source, $changed.Source, $hit.Source)
        count=$changed.Rows.Count
        fields=@($first.Rows[0].PSObject.Properties.Name)
        reused=$reused
        invalidated=($null -eq $script:previousTopology)
        missing=@($noSampler, $unseen, $exited)
        incomplete=($null -eq (Get-MemberStamp @($PID, [int]::MaxValue)))
      } | ConvertTo-Json -Compress
    `
    const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const output = execFileSync(ps, ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, TEST_PARENT_PID: String(process.pid),
        TOPOLOGY_SCRIPT: join(import.meta.dirname, 'testing/diagnostics/process-topology.ps1') },
      windowsHide: true, encoding: 'utf8', timeout: 75000,
    })
    assert.deepEqual(JSON.parse(output), {
      sources: ['cim', 'verified-members', 'cim', 'verified-members'], count: 2,
      fields: ['ProcessId', 'ParentProcessId', 'CreationDate', 'Role'],
      missing: ['topology', 'topology', 'target-exited'],
      reused: 'process-query', invalidated: true, incomplete: true,
    })
  })

test('软件交互按 Job 成员核验父子关系，CIM 不可用时仍可采样，旧实例心跳不标记新进程',
  { skip: process.platform !== 'win32', timeout: 30000 }, () => {
    const script = `
      $ErrorActionPreference = 'Stop'
      Add-Type -Path "$env:TESTING_ROOT/ReplayJob.cs"
      . "$env:TESTING_ROOT/diagnostics/process-topology.ps1"
      function Get-CimInstance { throw 'unexpected CIM' }
      $parent = [int]$env:TEST_PARENT_PID
      $solo = Get-RunTopology @($PID) $true $true
      $members = @($PID, $parent)
      $live = Get-RunTopology $members $true $true
      $cached = Get-RunTopology $members $true $true
      $hardware = try { Get-RunTopology $members $true } catch { $_.Exception.Message }
      $null = Get-RunTopology $members $true $true
      $script:previousTopology.Stamp = 'previous-instance'
      $fresh = Get-RunTopology $members $true $true
      $partial = Get-RunTopology @($PID, [int]::MaxValue) $true $true
      $child = $live.Rows | Where-Object ProcessId -eq $PID
      $birth = $child.CreationDate.ToFileTimeUtc()
      $usage = [ReplayJob]::MeasureMember($PID)
      $invalid = try { [ReplayJob]::MeasureMember([int]::MaxValue); $false } catch { $true }
      $metric = @{ pid=$PID; creationTime=($birth - 116444736000000000L) / 10000.0; type='Tab' }
      [pscustomobject]@{
        sources=@($solo.Source, $live.Source, $cached.Source, $fresh.Source)
        sameInstance=($usage.CreationTime -eq $birth)
        memory=($usage.PrivateBytes -gt 0 -and $usage.WorkingSetBytes -gt 0)
        invalid=$invalid
        hardware=$hardware
        external=$solo.Rows[0].ParentProcessId
        ownParent=$child.ParentProcessId
        count=$live.Rows.Count
        missing=(!$partial.Stamp -and !$script:previousTopology -and $partial.Rows.Count -eq 1)
        role=Get-ElectronRole @($metric) $PID $birth
        stale=Get-ElectronRole @($metric) $PID ($birth+10000)
        unrelated=Get-ElectronRole @($metric) $parent $birth
        fields=@($child.PSObject.Properties.Name)
      } | ConvertTo-Json -Compress
    `
    const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const output = execFileSync(ps, ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, TEST_PARENT_PID: String(process.pid), TESTING_ROOT: join(import.meta.dirname, 'testing') },
      windowsHide: true, encoding: 'utf8', timeout: 25000,
    })
    assert.deepEqual(JSON.parse(output), {
      sources: ['job-snapshot', 'job-snapshot', 'verified-members', 'job-snapshot'],
      sameInstance: true, memory: true, invalid: true,
      hardware: 'process-query', external: 0, ownParent: process.pid, count: 2, missing: true,
      role: 'renderer', stale: 'unknown', unrelated: 'unknown',
      fields: ['ProcessId', 'ParentProcessId', 'CreationDate'],
    })
  })

test('Windows 在进程存活时查实回环监听，关闭后重新查证', { skip: process.platform !== 'win32', timeout: 130000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ui-listener-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'tmp'))
  await assert.rejects(listening(0, dir), /Missing Electron PID/)
  const server = createServer()
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    const port = server.address().port
    const matches = item => item.LocalAddress === '127.0.0.1' && item.LocalPort === port
    assert.ok((await listening(process.pid, dir)).some(matches))
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    assert.ok(!(await listening(process.pid, dir)).some(matches))
  } finally {
    if (server.listening) server.close()
  }
})

// Serialize the real helper with the other Windows process probes. Cold
// PowerShell/Add-Type startup is independent of the exit handshake.
test('受控 worker 退出后等待监督器确认，再关闭 Windows Job', { skip: process.platform !== 'win32', timeout: 100000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-exit-'))
  mkdirSync(join(dir, 'tmp'))
  const entry = join(dir, 'fixture.cjs')
  writeFileSync(entry, `
    const { existsSync } = require('node:fs')
    setInterval(() => { if (existsSync('started')) process.exit(1) }, 25)
    setTimeout(() => process.exit(2), 15000)
  `)
  const started = Promise.withResolvers()
  const finished = Promise.withResolvers()
  const messages = []
  const close = launchJob(dir, process.execPath, entry, message => {
    messages.push([message.kind, message.exitCode])
    if (message.kind === 'started') started.resolve('started')
    if (message.kind === 'exited') close()
  }, reason => finished.resolve(reason), { name: 'worker-exit' })
  t.after(async () => {
    close()
    await finished.promise
    rmSync(dir, { recursive: true, force: true })
  })
  assert.equal(await bounded(performance.now() + 60000, () => Promise.race([started.promise, finished.promise])), 'started')
  writeFileSync(join(dir, 'started'), '')
  assert.equal(await bounded(performance.now() + 30000, () => finished.promise), 'job-closed')
  assert.deepEqual(messages, [['started', undefined], ['exited', 1], ['exit-acknowledged', 1]])
})

test('动作游标忽略历史记录，跨写入的半行只能被消费一次', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ui-events-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'events.ndjson')
  const line = JSON.stringify({ ...current, event: 'frame.firstSubmitted' }) + '\n'
  appendFileSync(file, line)
  const events = journal(dir, current.runId)
  const cursor = events.mark()
  appendFileSync(file, line.slice(0, -8))
  assert.deepEqual(events.since(cursor), [])
  appendFileSync(file, line.slice(-8))
  assert.equal((await events.wait(cursor, 'frame.firstSubmitted', belongsTo(current))).sessionEpoch, 4)
  assert.equal(events.since(cursor).length, 1)
  appendFileSync(file, JSON.stringify({ ...current, runId: 'other' }) + '\n')
  assert.throws(() => events.mark(), /Unexpected observation source/)
})

test('重试后的错误材料不会误取旧场迟到进度或把期望摘要当实测', () => {
  const events = [
    { ...old, event: 'identity.verified', replaySha256: 'old' },
    { ...current, event: 'selection.requested', payload: { expectedReplaySha256: 'expected' } },
    { ...current, event: 'load.stage', payload: { stage: 'map-assets' } },
    { ...current, event: 'playback.progress', payload: { elapsedReplaySec: 2 } },
    { ...old, event: 'playback.progress', payload: { elapsedReplaySec: 90 } },
    { ...old, event: 'load.stage', payload: { stage: 'ready' } },
  ]
  const context = failureContext(events)
  assert.equal(context.lastLoadStage, 'map-assets')
  assert.equal(context.expectedSha256, 'expected')
  assert.equal(context.observedSha256, null)
  assert.equal(context.elapsedReplaySec, 2)
  assert.equal(belongsTo(current)({ ...current, rendererEpoch: 2 }), false)
  assert.equal(belongsTo(current)({ ...current, attempt: 1 }), false)
})

test('仅接纳同一 Windows 进程实例的浏览器根，不接受 PID 复用或混入 worker', () => {
  const receipt = { electronPid: 23, creationMs: 1000, workerPid: 11 }
  const browser = { pid: 23, creationTime: '116444736010000000', role: 'browser' }
  assert.ok(ownsElectron({ processes: [browser] }, receipt))
  assert.ok(!ownsElectron({ processes: [browser] }, { ...receipt, creationMs: 2000 }))
  assert.ok(!ownsElectron({ processes: [browser, { pid: 11 }] }, receipt))
})

test('只采集有限的日志类别，不复制控制台原文', () => {
  const page = new EventEmitter()
  const notes = diagnostics(page)
  for (let i = 0; i < 40; ++i) {
    page.emit('console', { type: () => 'error', text: () => 'WebGL private-file.wotbreplay Authorization: Bearer secret' })
  }
  assert.equal(notes.length, 24)
  assert.equal(notes[0].category, 'webgl')
  assert.doesNotMatch(JSON.stringify(notes), /private-file|Bearer|secret/)
})

function point(seq, elapsed, frame, extras = {}) {
  return { ...current, producerSeq: seq, producerMonoMs: seq * 100, event: 'playback.progress', replaySha256: 'correct',
    payload: { startRawSec: 3, endRawSec: 103, rawTimeSec: elapsed + 3, elapsedReplaySec: elapsed, renderSequence: frame,
      playing: true, sceneActive: true, rangeRevision: 2, ...extras } }
}

test('时钟基线加两个真实推进点，重复样本和排队的旧事件不计入', () => {
  const { feed, proof } = clockWindow(current, 'correct', 300, 1000)
  feed(point(2, 1, 10), true)
  feed(point(3, 1.1, 11))
  feed(point(4, 1.2, 12))
  feed(point(5, 1.2, 12))
  feed(point(6, 1.2, 12))
  feed(point(7, 1.3, 13))
  assert.deepEqual(proof.points.map(p => p.producerSeq), [2, 4, 7])
  assert.equal(proof.baselineAgeMs, 100)
  assert.throws(() => feed(point(18, 1.3, 13)), /clock-idle/)
})

test('时钟冻结、帧冻结、过期基线与旧 owner 不能贡献推进', () => {
  for (const [time, frame] of [[2, 10], [1, 20]]) {
    const { feed, proof } = clockWindow(current, 'correct', 1300, 1000)
    feed(point(1, 0, 1), true)
    feed(point(14, 1, 10))
    for (const other of [old, { rendererEpoch: 2 }, { attempt: 99 }, { runId: 'foreign' }, { event: 'heartbeat' }]) {
      feed({ ...point(15, 2, 15), ...other })
    }
    feed(point(16, time, frame))
    feed(point(17, time, frame))
    assert.deepEqual(proof.points.map(p => p.producerSeq), [14])
  }
})

test('禁止跨暂停、时间轴或错误回放拼接，等待上限对无响应的页面也有效', async () => {
  for (const bad of [
    ...['playback.seek', 'playback.reset', 'timeline.changed', 'selection.cancelled'].map(event => ({ ...current, event })),
    { ...old, event: 'selection.requested' }, { ...point(6, 2, 11), replaySha256: 'bad' },
    ...[{ playing: false }, { sceneActive: false }, { endRawSec: 100 }, { rangeRevision: 3 }, { rawTimeSec: 6 }]
      .map(payload => point(6, 2, 11, payload)),
  ]) {
    const { feed } = clockWindow(current, 'correct', 400, 1000)
    feed(point(5, 1, 10))
    assert.throws(() => feed(bad))
  }
  await assert.rejects(bounded(performance.now() + 10, () => new Promise(() => {})), /deadline/)
})

test('UI 时钟单独核对整秒边界、左右值以及同场观测范围', () => {
  const first = parseLabel('00:02 / 01:40')
  assert.equal(parseLabel('00:60 / 01:40'), null)
  assert.equal(labelStatus(first, first, 1.8, 2.49, 100), 'boundary-not-reached')
  assert.equal(labelStatus(first, first, 2.5, 3, 100), 'left-unchanged')
  assert.equal(labelStatus(first, parseLabel('00:02 / 01:41'), 2.5, 3, 100), 'invalid-label')
  assert.equal(labelStatus(first, parseLabel('00:06 / 01:40'), 2.5, 3, 100), 'out-of-range')
  assert.equal(labelStatus(first, parseLabel('00:03 / 01:40'), 2.4, 2.5, 100), 'aligned')
})

test('前置解析超时与故障未到达并存，忽略其他场次的失败和后续恢复', () => {
  const receipt = { runId: 'run', owner: current, phase: 'fault-hit' }
  const error = { ...current, event: 'load.stage', payload: { stage: 'failed', stageAtFailure: 'replay-parse', code: 'LOAD_TIMEOUT' } }
  const rows = [{ ...error, ...old }]
  assert.equal(failureSignal(rows, current), undefined)
  rows.push({ ...current, event: 'selection.requested', payload: {} }, error)
  const snapshot = freezeFailure(receipt, rows, failureSignal(rows, current))
  rows.push(point(100, 50, 60))
  assert.equal(receipt.primaryFailure.code, 'LOAD_TIMEOUT')
  assert.equal(receipt.primaryFailure.stage, 'replay-parse')
  assert.equal(snapshot.fault, null)
  assert.equal(snapshot.elapsedReplaySec, null)
  assert.equal(receipt.diagnosis, 'product')
  const minimal = reportFailure('select-while-loading', { runId: 'test' }, receipt)
  assert.equal(minimal.ok, false)
  assert.equal(minimal.records, null)
  assert.equal(minimal.reason, 'LOAD_TIMEOUT')
  assert.equal(minimal.primaryFailure.assertionId, 'fault-hit')
})

test('首尾资产摘要和版本都必须存在且一致', () => {
  const start = { datasetId: '11.22.0_2', digest: 'sha256:' + 'a'.repeat(64) }
  assert.ok(sameAssets(start, checkpoint(start, 'end')))
  assert.ok(!sameAssets(start, { ...start, datasetId: 'other' }))
  assert.ok(!sameAssets(start, { ...start, digest: 'sha256:' + 'b'.repeat(64) }))
  assert.ok(!sameAssets(null, null))
  assert.ok(!checkpoint({ ...start, datasetId: '/private' }))
})

test('失败快照记录本场的窗口状态和故障请求，收尾进度单列', () => {
  const receipt = { runId: 'run', phase: 'headers', owner: { ...current, runId: undefined }, expectedStall: true }
  const rows = [
    { ...current, event: 'selection.requested', payload: {} },
    { ...current, event: 'fault.hit', payload: { logicalRequestId: '4-1' } },
    { ...current, event: 'request.start', payload: { logicalRequestId: '4-1', requestId: '4-1:2', outcome: 'pending' } },
    { ...current, event: 'request.end', payload: { logicalRequestId: '4-2', requestId: '4-2:1', outcome: 'completed' } },
    { ...current, producer: 'renderer', event: 'heartbeat', payload: { visibility: 'visible' } },
  ]
  const { failureSnapshot } = freezeFailure(receipt, rows)
  assert.equal(failureSnapshot.visibility, 'visible')
  assert.equal(failureSnapshot.requestId, '4-1:2')
  assert.equal(failureSnapshot.outcome, 'pending')
})

test('等待注入期间出现同场解析失败会中断，不能等到外层超时或被迟到的命中覆盖', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ui-fault-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const failed = { ...current, event: 'load.stage', payload: { stage: 'failed', stageAtFailure: 'replay-parse', code: 'LOAD_TIMEOUT' } }
  appendFileSync(join(dir, 'events.ndjson'), [failed, { ...current, event: 'fault.hit', payload: {} }]
    .map(row => JSON.stringify(row) + '\n').join(''))
  const events = journal(dir, current.runId)
  events.guard(current, 0)
  await assert.rejects(events.wait(0, 'fault.hit', belongsTo(current), 500), error => error.signal?.payload.code === 'LOAD_TIMEOUT')
})

test('慢 DOM 读取只用紧邻样本，不能把过期左值夹在整批事件的宽区间内', () => {
  const rows = [point(10, 1, 10), point(20, 3.6, 20), { ...point(21, 2, 12), ...old }, point(22, 4.1, 22), point(30, 5, 30)]
  const { before, after } = labelNeighbors(rows, belongsTo(current), 2150)
  assert.equal(before.producerSeq, 20)
  assert.equal(after.producerSeq, 22)
  const check = elapsed => labelStatus({ elapsed: 1, total: 100 }, { elapsed, total: 100 },
    before.elapsedReplaySec, after.elapsedReplaySec, 100)
  assert.equal(check(2), 'out-of-range')
  assert.equal(check(4), 'aligned')
})

test('同批失败信号之后的推进和 catch 时的新写入不进入失败快照', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ui-cutoff-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'events.ndjson')
  const write = row => appendFileSync(file, JSON.stringify({ producer: 'renderer', observedMonoMs: 200, ...row }) + '\n')
  write({ ...current, event: 'selection.requested', producerSeq: 1, payload: {} })
  write(point(2, 1, 10))
  write({ ...current, event: 'load.stage', producerSeq: 3, payload: { stage: 'failed', code: 'LOAD_TIMEOUT' } })
  write(point(4, 2, 20))
  const events = journal(dir, current.runId)
  events.guard(current, 0)
  const error = await events.wait(0, 'fault.hit', () => true, 500).catch(e => e)
  assert.equal(error.signal.producerSeq, 3)
  write(point(5, 3, 30))
  const receipt = { runId: 'run', owner: current, phase: 'fault-hit' }
  const frozen = freezeFailure(receipt, events.snapshot(error.signal), error.signal)
  assert.equal(frozen.elapsedReplaySec, 1)
  assert.equal(frozen.failureSnapshot.renderSequence, 10)
  assert.equal(receipt.primaryFailure.rendererCutoffSeq, 3)
  assert.equal(events.snapshot().length, 4)
  assert.equal(events.since(0).length, 5)
})

test('慢渲染复用末点读数，并等待其后同场进度，不额外发起第三次页面读取', async () => {
  const rows = [point(1, 0.211, 4)]
  const receipt = { idleMs: 30000 }
  const events = { since: offset => rows.slice(offset), snapshot: () => rows.slice() }
  const begin = (assertionId, budget) => ({ assertionId, startedAt: performance.now(), deadline: performance.now() + budget })
  const page = { evaluate: async () => {
    if (rows.length === 1) {
      rows.push(point(3, 0.211, 4), point(4, 0.311, 5), point(5, 0.411, 6))
      return { text: '00:00 / 01:40', at: 200 }
    }
    if (rows.length !== 4) throw new Error('extra DOM read')
    rows.push(point(6, 0.631, 9), point(8, 0.85, 12))
    return { text: '00:01 / 01:40', at: 700 }
  } }
  await verifyClock({ page, events, receipt, begin }, {
    owner: current, target: { sha256: 'correct' }, belongs: belongsTo(current), cursor: 0,
  })
  assert.equal(receipt.clock.label.status, 'aligned')
  assert.equal(receipt.clock.label.before.producerSeq, 6)
  assert.equal(receipt.clock.label.after.producerSeq, 8)
})

function slowModeClick(change = rows => rows, errorName = 'TimeoutError', options = { timeout: 60000 }) {
  const target = { id: 'case5', inputId: 'replay-002', sha256: 'a'.repeat(64), sourceId: 'r1', parseStatus: 'ready' }
  const owner = { ...current, ...target, selectionId: 1, attempt: 1, sessionEpoch: 1, producer: 'renderer' }
  const rows = []
  const clicks = []
  const receipt = { runId: current.runId }
  const mode = {
    async click() {
      clicks.push('mode')
      const proof = [
        { ...owner, event: 'selection.requested', producerSeq: 31, producerMonoMs: 27396, payload: { expectedReplaySha256: target.sha256 } },
        { ...owner, event: 'selection.committed', producerSeq: 32, producerMonoMs: 27397, payload: { sourceId: 'r1' } },
        { ...owner, event: 'identity.verified', producerSeq: 40, producerMonoMs: 27606, replaySha256: target.sha256,
          payload: { observedReplaySha256: target.sha256, expectedReplaySha256: target.sha256 } },
      ]
      rows.push(...change(proof))
      throw Object.assign(new Error('click acknowledgment unavailable'), { name: errorName })
    },
  }
  const run = () => clickFor3D({ control: mode, options,
    cursor: 0, target, events: { since: cursor => rows.slice(cursor) }, receipt, anchor: 8312 })
  return { clicks, receipt, run }
}

test('进入 3D 的点击回执超时，但同一动作窗口内已提交并核实唯一目标', async () => {
  const slow = slowModeClick()
  await slow.run()
  assert.deepEqual(slow.clicks, ['mode'])
  assert.equal(slow.receipt.modeClick.identitySeq, 40)
})

test('3D 模式回执缺失时，过期、身份不符、证据不全、重复切场和硬失败均不接纳', async () => {
  for (const change of [
    () => [], rows => rows.slice(0, 2), rows => [rows[0], rows[2]], rows => [...rows, rows[0]],
    rows => [{ ...rows[0], producerMonoMs: 8000 }, ...rows.slice(1)],
    rows => [...rows.slice(0, 2), { ...rows[2], producerMonoMs: 68313 }],
    rows => rows.map(row => ({ ...row, inputId: 'replay-001' })),
    rows => rows.map(row => ({ ...row, sourceId: 'r0' })),
    rows => [rows[0], rows[1], { ...rows[2], replaySha256: 'other' }],
    rows => [rows[0], { ...rows[1], sessionEpoch: 99 }, rows[2]],
    rows => [...rows, { ...rows[0], event: 'load.stage', payload: { stage: 'failed', code: 'LOAD_TIMEOUT' } }],
    rows => [...rows, { ...rows[0], event: 'selection.cancelled' }],
    rows => [...rows, { ...rows[0], event: 'diagnostic.gap' }],
  ]) {
    const slow = slowModeClick(change)
    await assert.rejects(slow.run(), /click acknowledgment unavailable/)
    assert.deepEqual(slow.clicks, ['mode'])
  }
  await assert.rejects(slowModeClick(undefined, 'TimeoutError', {}).run(), /click acknowledgment unavailable/)
  await assert.rejects(slowModeClick(undefined, 'TargetClosedError').run(), /click acknowledgment unavailable/)
})
