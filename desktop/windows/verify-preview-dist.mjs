import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { verifyAgentWasmDist } from '../../frontend/scripts/verify-agent-wasm-dist.mjs'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const enginePin = new URL('../../frontend/src/version-compare/engine/source.json', import.meta.url)
const pyodideLockPin = new URL('../../frontend/node_modules/pyodide/pyodide-lock.json', import.meta.url)

function reachableChunks(manifest) {
  const keys = new Set(['index.html'])
  const files = []
  for (const key of keys) {
    const chunk = manifest[key]
    if (!chunk || !/^assets\/[\w.-]+\.js$/.test(chunk.file)) {
      throw new Error(`Invalid Vite chunk reference: ${key}`)
    }
    files.push(chunk.file)
    for (const dependency of [...(chunk.imports ?? []), ...(chunk.dynamicImports ?? [])]) keys.add(dependency)
  }
  return files
}

export function verifyCompareDist(dist, manifest, { archiveSha256, pyodideLock }) {
  const hashes = new Map()
  function readAsset(path) {
    const file = join(dist, path)
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Missing comparison asset: ${path}`)
    }
    const bytes = readFileSync(file)
    if (!bytes.length) throw new Error(`Empty comparison asset: ${path}`)
    hashes.set(path, sha256(bytes))
    return bytes
  }

  // Vite embeds the module Worker URL in a reachable chunk without a normal manifest entry.
  const workerReference = /\bnew Worker\(\s*new URL\(\s*["']\/(assets\/compare\.worker-[\w-]+\.js)["']\s*,\s*import\.meta\.url\s*\)\s*,\s*\{\s*type:\s*["']module["']\s*\}\s*\)/
  let worker
  for (const file of reachableChunks(manifest)) {
    const source = readFileSync(join(dist, file))
    const reference = workerReference.exec(source.toString('utf8'))
    if (reference) {
      hashes.set(file, sha256(source))
      worker = reference[1]
      break
    }
  }
  if (!worker) throw new Error('Missing comparison Worker reference from the Vite HTML entry')

  const workerSource = readAsset(worker).toString('utf8')
  const archive = /["']\/(assets\/sources-[\w-]+\.zip)["']/.exec(workerSource)?.[1]
  if (!archive) throw new Error(`Missing comparison engine archive reference in ${worker}`)
  readAsset(archive)
  if (hashes.get(archive) !== archiveSha256) {
    throw new Error(`Comparison engine archive checksum mismatch: ${archive}`)
  }

  for (const file of ['pyodide-module.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip',
    'AGENT-LICENSE.txt', 'PYODIDE-LICENSE.txt']) {
    readAsset(`compare-python/${file}`)
  }
  const lock = readAsset('compare-python/pyodide-lock.json')
  JSON.parse(lock.toString('utf8'))
  if (!lock.equals(pyodideLock)) {
    throw new Error('Packaged pyodide-lock.json differs from the locked frontend dependency')
  }
  return hashes
}

export function verifyPreviewDist(directory, sourceCommit, mode) {
  if (!directory || !/^[a-f0-9]{40}$/.test(sourceCommit ?? '')) {
    throw new Error('Usage: node verify-preview-dist.mjs <dist> <source-commit> [--windows-login]')
  }
  const dist = resolve(directory)
  const identity = readJson(join(dist, 'version.json'))
  if (identity.buildCommit !== sourceCommit) throw new Error('Frontend buildCommit does not match the supplied source commit')
  const manifest = readJson(join(dist, '.vite', 'manifest.json'))
  const entry = manifest['index.html']?.file
  if (!entry || entry !== 'assets/' + basename(entry) || !entry.endsWith('.js')) {
    throw new Error('Missing normal Vite HTML entry')
  }
  const jsFiles = readdirSync(join(dist, 'assets')).filter(name => name.endsWith('.js'))
  let realAuth = false
  let productionAssets = false
  let desktopBridge = false
  for (const name of jsFiles) {
    const text = readFileSync(join(dist, 'assets', name), 'utf8')
    if (/__wsAuth|fixture-user|\/__assets(?:[/'"]|$)/.test(text)) {
      throw new Error('Research authentication or loopback assets are present in ' + name)
    }
    if (text.includes('https://auth.wotbtools.com') && text.includes('wotbtools-web')) realAuth = true
    if (text.includes('https://assets.wotbtools.com')) productionAssets = true
    if (text.includes('wotbWindowsAuth')) desktopBridge = true
  }
  if (!realAuth || !productionAssets) throw new Error('Production web authentication module or asset origin is missing')
  if (mode === '--windows-login' && !desktopBridge) throw new Error('Missing Windows authentication adapter')
  const wasm = verifyAgentWasmDist(dist)
  const wasmFile = join(wasm.dir, 'wotb_replay_wasm_bg.wasm')
  const compareAssets = verifyCompareDist(dist, manifest, {
    archiveSha256: readJson(enginePin).archiveSha256,
    pyodideLock: readFileSync(pyodideLockPin),
  })
  return {
    identity: {
      frontendSource: sourceCommit,
      frontendEntryFile: entry,
      frontendEntrySha256: sha256(readFileSync(join(dist, entry))),
      wasmCommit: wasm.ref,
      wasmRelease: wasm.release,
      wasmSha256: sha256(readFileSync(wasmFile)),
      wasmBytes: statSync(wasmFile).size,
    },
    compareAssets,
  }
}

export function verifyPackagedCompareDist(directory, compareAssets) {
  for (const [path, expected] of compareAssets) {
    const file = join(directory, path)
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Missing packaged comparison asset: ${path}`)
    }
    if (sha256(readFileSync(file)) !== expected) {
      throw new Error(`Packaged comparison asset differs from frontend dist: ${path}`)
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(JSON.stringify(verifyPreviewDist(...process.argv.slice(2)).identity, null, 2))
}
