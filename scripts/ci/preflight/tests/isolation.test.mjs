import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { git, identify, isolate, unchanged } from '../identity.mjs'
import { restoreGenerated } from '../runner.mjs'
import { conclude } from '../checks.mjs'
import { execute, environment } from '../process.mjs'
import { closeBrowser } from '../../../../frontend/scripts/browser-chrome.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'preflight-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  const root = join(dir, 'src')
  mkdirSync(root)
  const g = (...args) => git(root, ...args)
  const put = (p, text) => writeFileSync(join(root, p), text)
  g('init', '-q')
  g('config', 'user.name', 'fixture')
  g('config', 'user.email', 'fixture@example.invalid')
  g('config', 'commit.gpgsign', 'false')
  put('old', 'one')
  put('hidden', 'keep')
  put('delete', 'remove')
  g('add', '.')
  g('commit', '-qm', 'initial')
  return { root, dir, copy: join(dir, 'copy'), g, put }
}

test('quick copies final bytes and unusual paths, excludes ignored cached deletion, preserves index/refs', t => {
  const { root, copy, g, put } = fixture(t)
  put('old', 'staged')
  g('add', 'old')
  put('old', 'final')
  g('rm', 'delete')
  g('rm', '--cached', 'hidden')
  put('.gitignore', 'hidden\n')
  const name = process.platform === 'win32' ? '中文 空格' : '中文 "换\n行"'
  put(name, 'new')
  const opts = { base: 'HEAD', mode: 'quick' }
  const before = identify(root, opts)
  const refs = g('show-ref'), index = g('write-tree')
  isolate(root, copy, before)
  assert.equal(readFileSync(join(copy, 'old'), 'utf8'), 'final')
  assert.equal(readFileSync(join(copy, name), 'utf8'), 'new')
  for (const p of ['hidden', 'delete']) {
    assert.equal(existsSync(join(copy, p)), false)
    assert.ok(before.changes.some(c => c.path === p && c.status === 'D'))
  }
  assert.equal(readFileSync(join(root, 'hidden'), 'utf8'), 'keep')
  assert.equal(g('write-tree'), index)
  assert.equal(g('show-ref'), refs)
  unchanged(root, opts, before)
  put('old', 'edited again')
  assert.throws(() => unchanged(root, opts, before), /changed/)
})

test('commit isolation restores generated differences and rejects missing or disconnected bases', t => {
  const { root, copy, dir, g } = fixture(t)
  assert.throws(() => identify(root, { base: 'missing' }), /connected history/)
  const other = g('commit-tree', 'HEAD^{tree}', '-m', 'disconnected')
  assert.throws(() => identify(root, { base: other }), /connected history/)
  isolate(root, copy, identify(root, { base: 'HEAD', mode: 'prepush' }))
  writeFileSync(join(copy, 'old'), 'generated')
  const row = { artifactPaths: [] }
  restoreGenerated(copy, dir, row)
  assert.equal(row.reasonCode, 'generated_diff')
  assert.match(readFileSync(join(dir, 'generated.patch'), 'utf8'), /generated/)
  assert.equal(git(copy, 'status', '--porcelain'), '')
  assert.equal(readFileSync(join(root, 'old'), 'utf8'), 'one')
})

test('new generated files survive a binary patch round trip and ignored dependencies stay put', t => {
  const { root, copy, dir, g, put } = fixture(t)
  put('.gitignore', 'dependencies/\n')
  g('add', '.gitignore')
  g('commit', '-qm', 'ignore dependencies')
  isolate(root, copy, identify(root, { base: 'HEAD', mode: 'prepush' }))
  mkdirSync(join(copy, 'dependencies'))
  const ignored = join(copy, 'dependencies', 'installed')
  writeFileSync(ignored, 'keep')
  const output = join(copy, '新增 file.bin')
  const bytes = Buffer.from([0, 255, 13, 10])
  writeFileSync(output, bytes)
  const row = { artifactPaths: [], requiredByLocalProfile: true, status: 'passed' }
  restoreGenerated(copy, dir, row)
  const report = { checks: [row], unsupportedOwners: [] }
  conclude(report)
  assert.equal(report.exitCode, 1)
  assert.equal(row.reasonCode, 'generated_diff')
  assert.deepEqual(row.artifactPaths, ['generated.patch'])
  assert.equal(git(copy, 'status', '--porcelain'), '')
  assert.equal(existsSync(output), false)
  assert.equal(readFileSync(ignored, 'utf8'), 'keep')
  git(copy, 'apply', join(dir, 'generated.patch'))
  assert.deepEqual(readFileSync(output), bytes)
  assert.equal(g('status', '--porcelain'), '')
})

test('PR fork point and dispatch two-point comparisons differ, renames expand both ends', t => {
  const { root, g, put } = fixture(t)
  g('branch', 'base')
  g('mv', 'old', 'Moved')
  g('commit', '-qm', 'rename')
  const head = g('rev-parse', 'HEAD')
  g('checkout', 'base')
  put('base-only', 'x')
  g('add', '.')
  g('commit', '-qm', 'base moved')
  g('checkout', '--detach', head)
  assert.deepEqual(identify(root, { base: 'base' }).changes.map(c => c.path).sort(), ['Moved', 'old'])
  assert.ok(identify(root, { base: 'base', event: 'workflow_dispatch' }).changes.some(c => c.path === 'base-only'))
})

test('timeout, abort, unavailable executable and unresponsive CDP finish within bounds', { timeout: 20000 }, async t => {
  const { root } = fixture(t)
  const controller = new AbortController()
  const call = (name, cmd, ms) => execute(cmd, root, environment(), join(root, name), ms, controller.signal)
  const hang = [process.execPath, '-e', 'setInterval(()=>{},1000)']
  assert.equal((await call('timeout', hang, 100)).reasonCode, 'timeout')
  assert.equal((await call('missing', ['no-such-preflight-tool'], 1000)).reasonCode, 'missing_tool')
  const pending = call('abort', hang, 10000)
  controller.abort()
  assert.equal((await pending).reasonCode, 'interrupted')
  await closeBrowser({ send: () => new Promise(() => {}) }, 15)
})

test('failure outranks incomplete, unsupported owners stay visible, interruption outranks both', () => {
  const r = { kind: 'run', unsupportedOwners: ['android'], checks: [{ requiredByLocalProfile: true, status: 'passed' }] }
  conclude(r)
  assert.equal(r.exitCode, 0)
  assert.equal(r.localProfileStatus, 'passed')
  r.checks[0].status = 'failed'
  conclude(r)
  assert.equal(r.exitCode, 1)
  r.error = { exit: 130 }
  conclude(r)
  assert.equal(r.exitCode, 130)
})

test('shallow inputs fail closed even with HEAD present', t => {
  const { root, g } = fixture(t)
  writeFileSync(join(root, '.git/shallow'), g('rev-parse', 'HEAD') + '\n')
  assert.throws(() => identify(root, { base: 'HEAD' }), /full checkout/)
})

test('conflicting merge never yields a usable merge identity', async t => {
  const { root, dir, g, put } = fixture(t)
  const base = g('rev-parse', 'HEAD')
  put('old', 'left')
  g('commit', '-qam', 'left')
  const left = g('rev-parse', 'HEAD')
  g('checkout', '--detach', base)
  put('old', 'right')
  g('commit', '-qam', 'right')
  const output = join(dir, 'output')
  const script = join(import.meta.dirname, '..', 'merge.sh')
  const result = await execute(['bash', script], root, { ...environment(), GITHUB_OUTPUT: output,
    BASE_SHA: left, HEAD_SHA: g('rev-parse', 'HEAD') }, join(dir, 'log'), 15000, new AbortController().signal)
  assert.equal(result.rawExitCode, 1)
  assert.match(readFileSync(join(dir, 'log'), 'utf8'), /do not merge cleanly/)
  assert.equal(existsSync(output), false)
})
