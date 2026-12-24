import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function loadPinnedReplayWasm(repo) {
  const pin = JSON.parse(readFileSync(join(repo, 'deploy/agent/source.json'), 'utf8'))
  const wasmDir = join(repo, 'common/assets/wasm', pin.ref)
  const fp = JSON.parse(readFileSync(join(wasmDir, 'fingerprint.json'), 'utf8'))
  if (fp.tag !== pin.artifact.release || fp.upstream_commit !== pin.ref) {
    console.error(`本地 WASM ${fp.tag}@${fp.upstream_commit} ≠ 锁定 ${pin.artifact.release}@${pin.ref}：先运行 scripts/fetch-agent-wasm.sh`)
    process.exit(1)
  }
  const mod = await import(pathToFileURL(join(wasmDir, 'wotb_replay_wasm.js')).href)
  mod.initSync({ module: readFileSync(join(wasmDir, 'wotb_replay_wasm_bg.wasm')) })
  return { mod, pin }
}
