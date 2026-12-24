#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadPinnedReplayWasm } from './pinned-replay-wasm.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../..')
const golden = join(repo, 'frontend/src/replay-local/__golden__')
const { mod, pin } = await loadPinnedReplayWasm(repo)

const batches = JSON.parse(readFileSync(join(golden, 'batches.json'), 'utf8'))
const files = [...new Set(Object.values(batches).flat())].sort()
const out = {}
for (const rel of files) {
  const path = join(repo, rel)
  if (!existsSync(path)) {
    console.warn(`跳过（本地不存在）：${rel}`)
    continue
  }
  try {
    out[basename(rel)] = JSON.parse(mod.parseResult(new Uint8Array(readFileSync(path))))
  } catch (e) {
    out[basename(rel)] = { error: String(e) }
  }
}
const target = join(golden, 'wasm-results.json')
const previous = existsSync(target) ? JSON.parse(readFileSync(target, 'utf8')) : {}
for (const [k, v] of Object.entries(previous)) if (!(k in out)) out[k] = v
writeFileSync(target, JSON.stringify(Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b))), null, 2) + '\n')
console.log(`wasm-results.json ← ${pin.artifact.release}（${Object.keys(out).length} 个文件）`)
