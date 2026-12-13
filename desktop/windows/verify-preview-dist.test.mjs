import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { verifyCompareDist, verifyPackagedCompareDist } from './verify-preview-dist.mjs'

const worker = 'assets/compare.worker-fixture.js'
const archive = 'assets/sources-fixture.zip'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'wotb-compare-dist-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dist = join(root, 'dist')
  mkdirSync(join(dist, 'assets'), { recursive: true })
  mkdirSync(join(dist, 'compare-python'))
  const write = (file, bytes) => writeFileSync(join(dist, file), bytes)
  const manifest = {
    'index.html': { file: 'assets/main.js', dynamicImports: ['compare-route'] },
    'compare-route': { file: 'assets/route.js', imports: ['index.html'] },
  }
  const engine = Buffer.from('engine fixture')
  const pyodideLock = Buffer.from('{"packages":{}}')
  write('assets/main.js', 'export {}')
  write('assets/route.js', `new Worker(new URL("/${worker}",import.meta.url),{type:"module"})`)
  write(worker, `fetch("/${archive}")`)
  write(archive, engine)
  for (const name of ['pyodide-module.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip',
    'AGENT-LICENSE.txt', 'PYODIDE-LICENSE.txt']) {
    write('compare-python/' + name, name)
  }
  write('compare-python/pyodide-lock.json', pyodideLock)
  const archiveSha256 = createHash('sha256').update(engine).digest('hex')
  const verify = () => verifyCompareDist(dist, manifest, { archiveSha256, pyodideLock })
  return { root, dist, manifest, write, verify }
}

test('rejects a Worker that the HTML entry cannot reach', t => {
  const { manifest, verify } = fixture(t)
  delete manifest['index.html'].dynamicImports
  assert.throws(verify, /Missing comparison Worker reference/)
})

test('rejects missing and invalid resources referenced by the comparison Worker', async t => {
  await t.test('referenced Worker is missing', t => {
    const { dist, verify } = fixture(t)
    rmSync(join(dist, worker))
    assert.throws(verify, /Missing comparison asset: assets\/compare\.worker/)
  })
  await t.test('Worker no longer references the engine', t => {
    const { write, verify } = fixture(t)
    write(worker, 'export {}')
    assert.throws(verify, /Missing comparison engine archive reference/)
  })
  await t.test('referenced archive differs from its pin', t => {
    const { write, verify } = fixture(t)
    write(archive, 'wrong bytes')
    assert.throws(verify, /Comparison engine archive checksum mismatch/)
  })
  await t.test('WASM is empty', t => {
    const { write, verify } = fixture(t)
    write('compare-python/pyodide.asm.wasm', '')
    assert.throws(verify, /Empty comparison asset: compare-python\/pyodide\.asm\.wasm/)
  })
  await t.test('Pyodide lock is invalid or differs from the dependency', t => {
    const { write, verify } = fixture(t)
    write('compare-python/pyodide-lock.json', '{')
    assert.throws(verify, SyntaxError)
    write('compare-python/pyodide-lock.json', '{}')
    assert.throws(verify, /pyodide-lock.json differs/)
  })
})

test('checks the comparison bytes after packaging', t => {
  const { root, dist, verify } = fixture(t)
  const packaged = join(root, 'ui')
  const expected = verify()
  cpSync(dist, packaged, { recursive: true })
  verifyPackagedCompareDist(packaged, expected)

  const license = join(packaged, 'compare-python', 'AGENT-LICENSE.txt')
  rmSync(license)
  assert.throws(() => verifyPackagedCompareDist(packaged, expected), /Missing packaged comparison asset.*AGENT-LICENSE/)
  writeFileSync(license, 'different bytes')
  assert.throws(() => verifyPackagedCompareDist(packaged, expected), /differs from frontend dist.*AGENT-LICENSE/)
})
