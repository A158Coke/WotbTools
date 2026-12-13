import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hash, loadConfig, schedule } from './testing/config.mjs'
import { validCommand } from './testing/contracts.mjs'
import guards from './testing/observations.cjs'
import runtime from './release/runtime.cjs'
import { atomicJson, sharingConflict } from './testing/isolation.mjs'

test('按清单调度重复播放，公开任务只保留别名和摘要，启动前拒绝不完整输入', t => {
  const root = mkdtempSync(join(tmpdir(), 'automation-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'config.json')
  const first = { id: 'private', path: 'z.wotbreplay', sha256: hash('z') }
  const second = { id: 'other', path: 'a.wotbreplay', sha256: hash('a') }
  writeFileSync(join(root, first.path), 'z')
  writeFileSync(join(root, second.path), 'a')
  const load = changes => {
    writeFileSync(file, JSON.stringify({
      runRoot: 'runs', schemaVersion: 1, internalBuild: 'build', scenario: 'full-playback',
      order: ['other', 'private', 'private'], rounds: 2, replays: [first, second], ...changes,
    }))
    return loadConfig(file)
  }
  const { task, runRoot } = load({ naturalCount: 2 })
  assert.equal(runRoot, join(root, 'runs'))
  assert.doesNotMatch(JSON.stringify(task), /"private"|wotbreplay/)
  assert.deepEqual(schedule(task).map(s => [s.selectionId, s.inputId, s.natural]), [
    [1, 'replay-002', true], [2, 'replay-001', true], [3, 'replay-001', false],
    [4, 'replay-002', true], [5, 'replay-001', true], [6, 'replay-001', false],
  ])
  for (const invalid of [{ order: ['unknown'] }, { replays: [first, first] }, { speed: 3 }, { rounds: 0 },
    { runRoot: '' }, { scenario: 'arbitrary' }, { timeouts: { loadHardMs: -1 } }, { mode: 'hidden' },
    { quality: 'invalid' }, { scenario: 'single' }, { naturalCount: 4 }, { command: 'unsafe' },
    { fault: { kind: 'headers-pending' } }, { replays: [{ ...first, sha256: hash('a') }] }]) {
    assert.throws(() => load(invalid))
  }
})

test('示例使用前十份公开 SHA，控制消息只允许绑定 run 的命令', () => {
  const example = JSON.parse(readFileSync(new URL('./testing/example.json', import.meta.url)))
  assert.equal(example.replays.length, 10)
  assert.equal(example.replays[8].sha256, '09bd036264e04ef72237c84e23077885cab18783c92cba20f81bd45b2eb622f4')
  const command = { schemaVersion: 1, runId: crypto.randomUUID(), commandId: crypto.randomUUID(), action: 'pause' }
  assert.ok(validCommand(command))
  assert.ok(!validCommand({ ...command, action: 'eval' }))
  assert.ok(!validCommand({ ...command, path: '../' }))
})

test('渲染端事件不能伪装监督器、改写已绑定的来源或夹带路径与令牌', () => {
  const file = { inputId: 'replay-001', size: 123, sha256: hash('fixture') }
  const incoming = guards.observations({ replays: [file] })
  let producerSeq = 0
  const send = (event, payload, owner) => incoming.receive({ event, owner, payload,
    producerSeq: ++producerSeq, producerMonoMs: 1, utc: new Date().toISOString() })
  assert.throws(() => send('run.finished', { outcome: 'completed' }))
  const owner = { rendererEpoch: 1, selectionId: 1, sessionEpoch: 1, attempt: 1, inputId: file.inputId, sourceId: 'r7' }
  assert.throws(() => send('selection.requested', {}, owner))
  send('import.finished', { inputs: [{ ...file, sourceId: owner.sourceId }] })
  send('selection.requested', {}, owner)
  assert.throws(() => send('load.stage', { stage: 'ready' }, { ...owner, sourceId: 'r9' }))
  assert.throws(() => send('identity.verified', { observedReplaySha256: hash('other') }, owner))
  const early = send('load.stage', { stage: 'replay-parse', token: 'redact', reason: 'F:/private/file' }, owner)
  const late = send('identity.verified', { observedReplaySha256: file.sha256 }, owner)
  assert.equal(early.owner.replaySha256, null)
  assert.equal(late.owner.replaySha256, file.sha256)
  assert.deepEqual(early.payload, { stage: 'replay-parse', reason: null })
})

test('普通产物检查拒绝测试入口、桥接与 Playwright 目录', t => {
  const app = mkdtempSync(join(tmpdir(), 'public-app-'))
  t.after(() => rmSync(app, { recursive: true, force: true }))
  const pkg = join(app, 'package.json')
  const ui = join(app, 'ui/assets')
  mkdirSync(ui, { recursive: true })
  writeFileSync(pkg, JSON.stringify({ main: 'testing/entry.cjs' }))
  assert.throws(() => runtime.checkPublicApp(app))
  writeFileSync(pkg, JSON.stringify({ main: 'hosted-entry.cjs' }))
  writeFileSync(join(ui, 'index.js'), 'window.wotbReplayLab')
  assert.throws(() => runtime.checkPublicApp(app))
  writeFileSync(join(ui, 'index.js'), 'window.wotbWindowsAuth')
  runtime.checkPublicApp(app)
  mkdirSync(join(app, 'node_modules/playwright-core'), { recursive: true })
  assert.throws(() => runtime.checkPublicApp(app))
})

test('Windows 读取状态时短暂占用目标文件，写入重试且不留下半份快照',
  { skip: process.platform !== 'win32', timeout: 15000 }, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'replay-status-'))
    const file = join(dir, 'status.json')
    atomicJson(file, { tick: 1 })
    const script = [
      "$ErrorActionPreference='Stop'",
      "$file=[IO.File]::Open($env:PROBE_FILE,'Open','Read','ReadWrite')",
      // Only time the short hold after the writer signals. Loading a PowerShell
      // cmdlet while holding the file can exceed the entire retry budget on CI.
      "try { [Console]::WriteLine('locked'); [void][Console]::ReadLine(); [Threading.Thread]::Sleep(100) } finally { $file.Dispose() }",
    ].join('; ')
    const reader = spawn(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NonInteractive', '-NoProfile', '-Command', script], {
        windowsHide: true, env: { ...process.env, PROBE_FILE: file },
      })
    const exited = once(reader, 'close')
    t.after(async () => {
      if (reader.exitCode === null) reader.kill()
      await exited
      rmSync(dir, { recursive: true, force: true })
    })
    const signal = await Promise.race([once(reader.stdout, 'data').then(([b]) => String(b).trim()), exited.then(() => 'failed')])
    assert.equal(signal, 'locked')
    assert.throws(() => atomicJson(file, { tick: 2 }), sharingConflict)
    assert.equal(JSON.parse(readFileSync(file)).tick, 1)
    assert.deepEqual(readdirSync(dir), ['status.json'])
    reader.stdin.end('release\n')
    atomicJson(file, { tick: 2 })
    assert.equal(JSON.parse(readFileSync(file)).tick, 2)
    assert.deepEqual(readdirSync(dir), ['status.json'])
    assert.equal((await exited)[0], 0)
  })
