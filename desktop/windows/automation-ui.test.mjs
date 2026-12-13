import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { belongsTo, journal, ownsElectron } from './testing/e2e/journal.mjs'
import { diagnostics, failureContext, listening } from './testing/e2e/artifacts.mjs'
import { prepareDirectory } from './testing/isolation.mjs'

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
