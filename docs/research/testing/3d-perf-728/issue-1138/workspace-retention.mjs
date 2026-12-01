// 复制到目标 checkout 的 frontend/retention-1138.probe.test.js 后用 Vitest 执行。
import { it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { serialize } from 'node:v8'
import { useReplaySession } from './src/composables/useReplaySession'
import { useReplayWorkspace } from './src/composables/useReplayWorkspace'
import { __setAgentWasmResolverForTest, AGENT_WASM_COMMIT } from './src/api/agent-replay-facets'

const holder = vi.hoisted(() => ({}))
vi.mock('./src/composables/useReplay', () => ({ useReplay: () => holder }))
vi.mock('./src/scene/assetProvider', () => ({ assetProvider: { json: async () => ({}) } }))

it('测量真实回放的工作台结果保留与回看耗时', async () => {
  const wasm = process.env.ISSUE1138_WASM || resolve('../common/assets/wasm', AGENT_WASM_COMMIT)
  const glue = readFileSync(resolve(wasm, 'wotb_replay_wasm.js')).toString('base64')
  const mod = await import(/* @vite-ignore */ 'data:text/javascript;base64,' + glue)
  mod.initSync({ module: readFileSync(resolve(wasm, 'wotb_replay_wasm_bg.wasm')) })
  __setAgentWasmResolverForTest(async () => mod)
  const fingerprint = JSON.parse(readFileSync(resolve(wasm, 'fingerprint.json'), 'utf8'))
  vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => fingerprint }))

  holder.session = useReplaySession()
  const paths = [
    'assets/onboarding/replay-2',
    'fixtures/replays/random-battle-example',
    'fixtures/replays/tournament-14-14-example',
    'fixtures/replays/cw-training-15-14-example',
    'fixtures/hall-of-fame/training-room-example',
  ]
  const files = paths.map(path => new File([readFileSync('../common/' + path + '.wotbreplay')], path + '.wotbreplay'))
  const { playbackSession: service, selectBattle } = useReplayWorkspace()
  holder.session.replaceSelection(files)
  holder.session.commitReadyResult({ battles: files.map((_, i) => ({ sourceId: 'r' + i, players: [] })) })
  const states = files.map(file => service.getState(file))

  for (const index of [0, 1, 2, 3, 0]) {
    selectBattle('r' + index)
    const start = performance.now()
    await service.loadScene(files[index])
    const sceneMs = performance.now() - start
    const result = await service.loadCanonical(files[index])
    if (!result?.dataset) throw new Error('没有 canonical dataset: ' + String(states[index].canonicalError))
    console.log(JSON.stringify({
      file: paths[index],
      sceneMs,
      settledMs: performance.now() - start,
      held: states.filter(state => state.scenePlayback || state.canonical).length,
      graphBytes: serialize(states.map(state => [state.scenePlayback, state.canonical])).length,
    }))
  }
}, 120_000)
