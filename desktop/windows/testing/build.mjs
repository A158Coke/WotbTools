import { cpSync, copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { verifyPreviewDist } from '../verify-preview-dist.mjs'
import { stageSecurity } from '../build-security-manifest.mjs'
import runtime from '../release/runtime.cjs'
import { hash, readJson } from './config.mjs'
import scenarios from './scenarios/registry.cjs'

const { electronVersion, runtimeHash } = runtime
const host = resolve(import.meta.dirname, '..')
const root = resolve(host, '../..')
const frontend = join(root, 'frontend')
const clientFiles = ['hosted', 'hosted-policy', 'protocol', 'desktop-config', 'desktop-transport']

function treeDigest(directory, include = () => true) {
  const digest = createHash('sha256')
  const files = readdirSync(directory, { recursive: true, withFileTypes: true })
  for (const file of files) if (file.isSymbolicLink()) throw new Error('unexpected-build-link')
  for (const file of files.filter(file => file.isFile()).map(file => join(file.parentPath, file.name).slice(directory.length))
    .filter(include).sort()) {
    digest.update(JSON.stringify(file)).update(hash(readFileSync(join(directory, file))))
  }
  return digest.digest('hex')
}

export function checkCapabilities(build, task) {
  if (task?.schemaVersion === 2 && (!build.capabilities?.taskSchemas?.includes(2) ||
      !build.capabilities.scenarios?.includes(task.scenario))) throw new Error('unsupported-internal-build')
}

export function checkBuild(directory, task) {
  const client = join(directory, 'client')
  const build = readJson(join(directory, 'internal-build.json'))
  const pkg = readJson(join(client, 'package.json'))
  if (build.schemaVersion !== 1 || build.electronVersion !== electronVersion || build.runtimeHash !== runtimeHash ||
      pkg.internalReplayLab !== true || pkg.main !== 'testing/entry.cjs' || !pkg.windowsLogin || pkg.windowsRelease ||
      treeDigest(join(directory, 'runtime')) !== build.runtimeSha256 || treeDigest(client) !== build.packageSha256) {
    throw new Error('invalid-internal-build')
  }
  checkCapabilities(build, task)
  return build
}

function buildClient(archive, destination) {
  if (!archive || !destination || process.platform !== 'win32') throw new Error('Expected: build.mjs <electron.zip> <new directory>')
  if (hash(readFileSync(archive)) !== runtimeHash) throw new Error('Wrong Electron archive')
  const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  const modified = !!execFileSync('git', ['status', '--porcelain', '--', 'desktop/windows', 'frontend', 'common'],
    { cwd: root, encoding: 'utf8' }).trim()
  const dist = join(frontend, 'dist-desktop')
  const output = resolve(destination)
  const client = join(output, 'client')
  mkdirSync(output)
  const temp = join(output, 'tmp')
  mkdirSync(temp)
  const env = {
    ...process.env, BUILD_COMMIT: source, VITE_ASSET_BASE_URL: 'https://assets.wotbtools.com',
    VITE_BATTLE_DATA_COLLECTOR_ENABLED: 'false', TEMP: temp, TMP: temp,
  }
  execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--mode', 'windows-testing'],
    { cwd: frontend, stdio: 'inherit', windowsHide: true, env })
  const { identity } = verifyPreviewDist(dist, source, '--windows-login')
  const runtime = join(output, 'runtime')
  mkdirSync(runtime)
  execFileSync(join(process.env.SystemRoot, 'System32/tar.exe'), ['-xf', resolve(archive), '-C', runtime],
    { windowsHide: true, env })
  mkdirSync(join(client, 'testing', 'diagnostics'), { recursive: true })
  for (const name of clientFiles) copyFileSync(join(host, name + '.cjs'), join(client, name + '.cjs'))
  for (const name of ['entry.cjs', 'preload.cjs', 'observations.cjs', 'diagnostics/transport.cjs']) {
    copyFileSync(join(import.meta.dirname, name), join(client, 'testing', name))
  }
  cpSync(join(import.meta.dirname, 'scenarios'), join(client, 'testing/scenarios'),
    { recursive: true, filter: path => !path.endsWith('.mjs') })
  copyFileSync(join(root, 'common/assets/icon.ico'), join(client, 'icon.ico'))
  cpSync(dist, join(client, 'ui'), { recursive: true })
  const pkg = {
    name: 'wotbtools-replay-lab', main: 'testing/entry.cjs', version: readJson(join(host, 'package.json')).version,
    windowsLogin: true, internalReplayLab: true,
  }
  writeFileSync(join(client, 'package.json'), JSON.stringify(pkg))
  stageSecurity(dist, client, 'windows-login', source)
  const build = {
    schemaVersion: 1, capabilities: scenarios.capabilities, source, modified, version: pkg.version, electronVersion, runtimeHash, ...identity,
    runtimeSha256: treeDigest(runtime), hostSha256: treeDigest(client, file => file.endsWith('.cjs')),
    frontendSha256: treeDigest(dist), packageSha256: treeDigest(client),
  }
  writeFileSync(join(output, 'internal-build.json'), JSON.stringify(build, null, 2))
  console.log(checkBuild(output))
}

if (import.meta.main) buildClient(...process.argv.slice(2))
