import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { beginWorkerAudit, candidatePage, candidateSocket, pairingViewport } from './runtime-capture.mjs'

test('短命 Worker 保留原生类型，只记录收到消息的入口且可在计时前撤销', () => {
  class Worker extends EventTarget {}
  const window = { Worker }
  runInNewContext('(' + beginWorkerAudit.toString() + ')()', { window, document: { baseURI: 'https://tauri.localhost/' }, URL })
  class Derived extends window.Worker {}
  const active = new Derived('/assets/real.js')
  assert.ok(active instanceof Worker && active instanceof Derived)
  const failed = new window.Worker('/assets/failed.js')
  const message = new Event('message')
  Object.defineProperty(message, 'data', { get() { throw new Error('Private worker data was read') } })
  active.dispatchEvent(message)
  failed.dispatchEvent(new Event('error'))
  const result = Array.from(window.__pbEndWorkerAudit(), x => ({ ...x }))
  assert.deepEqual(result, [{ url: 'https://tauri.localhost/assets/real.js', replied: true, failed: false },
    { url: 'https://tauri.localhost/assets/failed.js', replied: false, failed: true }])
  assert.equal(window.Worker, Worker)
  assert.equal(window.__pbEndWorkerAudit, undefined)
})

test('候选调试连接仅接受本机独占 profile 发布的端口与浏览器路径', () => {
  assert.equal(candidateSocket('43521\r\n/devtools/browser/abcd-1234\n'), 'ws://127.0.0.1:43521/devtools/browser/abcd-1234')
  for (const value of ['99999\n/devtools/browser/a', '80\n//example.org/x', '80\n/devtools/browser/a?redirect=away', 'ws://host:80/']) {
    assert.throws(() => candidateSocket(value))
  }
})

test('候选只使用原有本地顶层窗口，拒绝其他 origin、多窗口和带凭据的 URL', () => {
  const page = url => ({ type: 'page', targetId: 'native', url })
  assert.equal(candidatePage([page('wotbtools://app/replay')], 'wotbtools://app'), 'native')
  assert.equal(candidatePage([page('https://tauri.localhost/')], 'https://tauri.localhost'), 'native')
  assert.equal(candidatePage([page('http://127.0.0.1:5190/?x')], 'http://127.0.0.1:5190'), 'native')
  assert.throws(() => candidatePage([page('wotbtools://other/')], 'wotbtools://app'))
  assert.throws(() => candidatePage([page('http://127.0.0.1:5191/')], 'http://127.0.0.1:5190'))
  assert.throws(() => candidatePage([page('https://user@tauri.localhost/')], 'https://tauri.localhost'))
  assert.throws(() => candidatePage([page('https://example.org/')], 'https://example.org'))
  assert.throws(() => candidatePage([page('wotbtools://app/'), page('wotbtools://app/')], 'wotbtools://app'))
})

test('显式运行时默认无 profiler，启动失败仍出原始记录，重复编号不能覆盖它', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wotb-capture-failure-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const invoke = (...args) => spawnSync(process.execPath, [join(import.meta.dirname, 'run.mjs'), 'follow-mid', '1',
    '--runtime=edge', '--run-id=failure1', '--fixture=missing-fixture', ...args], { cwd: dir, encoding: 'utf8' })
  assert.equal(invoke().status, 1)
  const [file] = readdirSync(join(dir, 'out'))
  const path = join(dir, 'out', file)
  const original = readFileSync(path, 'utf8')
  const record = JSON.parse(original)
  assert.equal(record.captureMode, 'score')
  assert.equal(record.runtime, 'edge')
  assert.equal(record.stopReason, 'instrumentation-failure')
  assert.match(record.error, /ENOENT/)
  assert.equal(record.pairingIdentity, undefined)
  assert.match(invoke().stderr, /EEXIST/)
  assert.equal(readFileSync(path, 'utf8'), original)
  assert.equal(invoke('--diagnostic').status, 1)
  assert.equal(readdirSync(join(dir, 'out')).length, 2)
})
test('保留实测 DPR 和绘制尺寸，只归一请求 DPR 的浮点舍入', () => {
  const requested = { width: 1280, height: 720, dpr: 1 }
  const viewport = { window: [1280, 720], buffer: [959, 573], deviceDpr: 1.0000000298023224, foreground: true }
  assert.deepEqual(pairingViewport(viewport, requested), { ...viewport, deviceDpr: 1 })
  assert.equal(viewport.deviceDpr, 1.0000000298023224)
  assert.throws(() => pairingViewport({ ...viewport, deviceDpr: 1.001 }, requested))
  assert.throws(() => pairingViewport({ ...viewport, foreground: false }, requested))
})
