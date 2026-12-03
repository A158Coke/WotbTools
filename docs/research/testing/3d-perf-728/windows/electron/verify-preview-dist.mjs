import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { verifyAgentWasmDist } from '../../../../../../frontend/scripts/verify-agent-wasm-dist.mjs'

const [directory, sourceCommit, mode] = process.argv.slice(2)
if (!directory || !/^[a-f0-9]{40}$/.test(sourceCommit ?? '')) {
  throw new Error('Usage: node verify-preview-dist.mjs <dist> <source-commit>')
}
const dist = resolve(directory)
const identity = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8'))
if (identity.buildCommit !== sourceCommit) throw new Error('Frontend buildCommit does not match the supplied source commit')
const manifest = JSON.parse(readFileSync(join(dist, '.vite', 'manifest.json'), 'utf8'))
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
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const wasmName = 'wotb_replay_wasm_bg.wasm'
const wasmFile = join(wasm.dir, wasmName)
console.log(JSON.stringify({
  frontendSource: sourceCommit,
  frontendEntryFile: entry,
  frontendEntrySha256: sha256(join(dist, entry)),
  wasmCommit: wasm.ref,
  wasmRelease: wasm.release,
  wasmSha256: sha256(wasmFile),
  wasmBytes: statSync(wasmFile).size,
}, null, 2))
