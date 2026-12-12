import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function problem(reason, message, exit = 2) {
  return Object.assign(new Error(message), { reason, exit })
}

export function git(root, ...args) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'file', GIT_NO_REPLACE_OBJECTS: '1' }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[key]
  const data = execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 64 << 20,
  })
  return new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(data).replace(/\r?\n$/, '')
}

const nul = s => s ? s.split('\0').slice(0, -1) : []
export const digest = data => createHash('sha256').update(data).digest('hex')
export const rules = ['.github/ci-owner-paths.yml', '.github/workflows/ci-frontend.yml',
  '.github/workflows/ci-gate.yml', '.github/actions/zero-debt/action.yml',
  '.github/workflows/ci-business-api.yml', 'scripts/ci/business-api.json',
  'scripts/ci/preflight/frontend.json', 'scripts/ci/source-line-policy.json', 'deploy/agent/source.json',
  'frontend/package.json', 'frontend/pnpm-lock.yaml', 'frontend/pnpm-workspace.yaml',
  'scripts/pr-preflight.mjs', ...['checks.mjs', 'identity.mjs', 'routes.mjs', 'runner.mjs', 'process.mjs',
    'business-api.mjs', 'surefire.py', 'leaf.py', 'merge.sh', 'allowlists.sh', 'duplicates.sh'].map(p => 'scripts/ci/preflight/' + p)]

// Materialize only this manifest, never overlay a checkout. A cached deletion may still exist
// on disk as an ignored file. Reading index blobs would also lose edits made after staging.
export function workspace(root, target) {
  const tracked = nul(git(root, 'ls-files', '-v', '--stage', '-z'))
  const files = new Map()
  for (const record of tracked) {
    if (!/^H 100(644|755) [a-f0-9]+ 0\t/.test(record))
      throw problem('unsupported_index', 'Resolve conflicts, sparse/hidden entries, links or submodules first')
    files.set(record.slice(record.indexOf('\t') + 1), record.slice(2, 8))
  }
  const untracked = nul(git(root, 'ls-files', '--others', '--exclude-standard', '-z'))
  for (const name of untracked) files.set(name, null)
  const hash = createHash('sha256')
  const checked = new Set([root])
  for (const [name, indexMode] of files) {
    const path = join(root, name)
    for (let parent = dirname(path); !checked.has(parent); parent = dirname(parent)) {
      checked.add(parent)
      if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink())
        throw problem('unsupported_file', 'Linked directory: ' + name)
    }
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat || stat.isDirectory() && indexMode) continue
    if (!stat.isFile() || /(^|\/)\.env($|\.(?!example$))/.test(name))
      throw problem('unsupported_file', 'Exclude local environment files, links and nested repositories: ' + name)
    const bytes = readFileSync(path)
    const mode = process.platform === 'win32' && indexMode ? indexMode : stat.mode & 0o111 ? '100755' : '100644'
    hash.update(JSON.stringify([name, mode, digest(bytes)]))
    if (target) {
      const dest = join(target, name)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, bytes, { flag: 'wx', mode: mode === '100755' ? 0o755 : 0o644 })
    }
  }
  return hash.digest('hex')
}

export function identify(root, { base, mode, event }) {
  const g = (...args) => git(root, ...args)
  if (g('rev-parse', '--is-shallow-repository') !== 'false')
    throw problem('shallow', 'Supply a full checkout and refresh the target base explicitly')
  if (g('config', '--type=bool', '--default=false', '--get', 'core.sparseCheckout') === 'true') throw problem('unsupported_index', 'Disable sparse checkout')
  const resolve = ref => g('rev-parse', '--verify', '--end-of-options', ref + '^{commit}')
  let baseSha, headSha, bases
  try {
    baseSha = resolve(base)
    headSha = resolve('HEAD')
    bases = g('merge-base', '--all', baseSha, headSha).split('\n')
  } catch {
    throw problem('base_unavailable', 'Verify HEAD, refresh the requested base and provide connected history')
  }
  if (bases.length !== 1) throw problem('ambiguous_base', 'Multiple merge bases')
  if (g('ls-files', '-u') || /^S |^[a-z] /m.test(g('ls-files', '-v')) || /^1[26]0000 /m.test(g('ls-files', '-s')))
    throw problem('unsupported_index', 'Use a full checkout without conflicts, hidden entries, links or submodules')
  const paths = (...args) => nul(g(...args, '-z'))
  const staged = paths('diff', '--cached', '--name-only', '--no-renames')
  const unstaged = paths('diff', '--name-only', '--no-renames')
  const untracked = paths('ls-files', '--others', '--exclude-standard')
  const dirty = Boolean(staged.length || unstaged.length || untracked.length)
  const quick = mode === 'quick'
  const from = event === 'workflow_dispatch' ? baseSha : bases[0]
  const changes = []
  const fields = nul(g('diff', '--no-ext-diff', '--name-status', '--no-renames', '-z', from, ...quick ? [] : [headSha], '--'))
  for (let i = 0; i < fields.length; i += 2) changes.push({ status: fields[i], path: fields[i+1] })
  if (quick) for (const path of untracked) changes.push({ status: 'A', path })
  return { root, requestedBase: base, baseSha, headSha, mergeBaseSha: bases[0],
    headTreeOid: g('rev-parse', headSha + '^{tree}'), sourceKind: quick ? 'workspace' : 'commit',
    dirty, staged, unstaged, untracked, changes, changeSource: 'local_git', baseFreshness: 'unverified',
    comparisonMode: event === 'workflow_dispatch' ? 'dispatch_two_point' : 'pr_fork_point_estimate',
    remotePrFilesVerified: false, workspaceHash: quick ? workspace(root) : null }
}

export function unchanged(root, opts, before) {
  if (JSON.stringify(identify(root, opts)) !== JSON.stringify(before))
    throw problem('snapshot_changed', 'Base, HEAD or workspace changed. Rerun on stable inputs.')
}

export function isolate(root, target, id) {
  if (existsSync(target)) throw problem('unsafe_target', 'Expected a fresh checkout')
  git(root, 'clone', '--local', '--no-hardlinks', '--no-checkout', '--config', 'core.autocrlf=false', '--', root, target)
  const g = (...args) => git(target, ...args)
  for (const sha of [id.baseSha, id.headSha]) {
    try { g('cat-file', '-e', sha + '^{commit}') }
    catch { g('fetch', '--no-tags', '--no-write-fetch-head', root, sha) }
  }
  if (existsSync(join(target, '.git/objects/info/alternates')))
    throw problem('shared_objects', 'Use a repository without shared object alternates')
  g('remote', 'remove', 'origin')
  g('config', 'core.hooksPath', '/dev/null')
  if (id.sourceKind === 'workspace') {
    g('update-ref', '--no-deref', 'HEAD', id.headSha)
    g('read-tree', id.headSha)
    if (workspace(root, target) !== id.workspaceHash)
      throw problem('snapshot_changed', 'Workspace changed during copy')
  } else {
    g('checkout', '--detach', id.headSha)
    if (g('status', '--porcelain')) throw problem('checkout_dirty', 'Isolated checkout differs from HEAD')
  }
  if (g('rev-parse', 'HEAD') !== id.headSha || g('write-tree') !== id.headTreeOid)
    throw problem('snapshot_changed', 'Isolated HEAD/index mismatch')
}
