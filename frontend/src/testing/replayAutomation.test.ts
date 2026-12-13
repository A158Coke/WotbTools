// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { nextTick, ref, shallowRef } from 'vue'
import { webcrypto } from 'node:crypto'
import { createReplayAutomation } from './replayAutomation.js'
import type { Bridge, Command, Task } from './bridge.js'
import { frameProbe, hex } from './frameProbe.js'

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

it('可选资源警告单独记录，降级标志随后变为真时即使条数没变也要上报', () => {
  vi.stubGlobal('OffscreenCanvas', class { getContext() { return null } })
  const events: Array<[string, object]> = []
  const probe = frameProbe({
    inputId: 'replay-001', selectionId: 1, attempt: 1, sourceId: 'r0',
    sessionEpoch: 1, rendererEpoch: 1, replaySha256: null,
  }, (event, payload = {}) => {
    if (event === 'scene.assetWarning' || event === 'scene.degraded') events.push([event, payload])
  })
  const store = { assetDegraded: false, assetIssues: [{ key: 'decals', status: 'failed', detail: 'private' }] }
  const host = {
    store, Q: {}, session: { sessionEpoch: () => 1 },
    renderer: { getContext: () => ({ getExtension: () => null }), getPixelRatio: () => 1 },
  } as unknown as Parameters<typeof probe.record>[0]
  probe.record(host, false, false)
  probe.record(host, false, false)
  expect(events).toEqual([['scene.assetWarning', { count: 1, issues: [{ key: 'decals', status: 'failed' }] }]])
  store.assetDegraded = true
  store.assetIssues = [{ key: 'scenery', status: 'failed', detail: 'private' }]
  probe.record(host, false, false)
  probe.record(host, false, false)
  expect(events.slice(1)).toEqual([['scene.degraded', { count: 1, issues: [{ key: 'scenery', status: 'failed' }] }]])
})

it('仅允许清单摘要匹配的已解析 File 使用本地 3D，手动模式不代替 UI 操作', async () => {
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
  const bytes = new Uint8Array([1, 2, 3]).buffer
  const sha256 = hex(await crypto.subtle.digest('SHA-256', bytes))
  const file = { size: 3, name: 'same.wotbreplay', arrayBuffer: async () => bytes }
  const other = { ...file, arrayBuffer: async () => new Uint8Array([4, 5, 6]).buffer }
  const recorded: Parameters<Bridge['record']>[0][] = []
  let control!: (command: Command) => void
  const bridge: Bridge = { connect: vi.fn(), read: vi.fn(), record: record => recorded.push(record),
    subscribe: (cb: typeof control) => { control = cb; return () => {} } }
  const task = { quality: 'ultra', scenario: 'manual', replays: [{ inputId: 'replay-001', size: 3, sha256 }] }
  const lab = createReplayAutomation(bridge, task as Task, [])
  const batch = shallowRef([other, file])
  const analysis = ref({ phase: 'parsing' })
  const workspace = { replayBatch: batch, replay: { analysis },
    playbackSession: { diagnostics: () => ({}) }, parsedBattles: ref([{ sourceId: 'r1' }, { sourceId: 'r0' }]) }
  const actions = vi.fn()
  const binding = { workspace, select: actions, open: actions, ingest: actions, authenticated: () => false, clear: vi.fn() }
  try {
    lab.prepare(binding as unknown as Parameters<typeof lab.prepare>[0])
    expect(lab.allows(file as File)).toBe(false)
    analysis.value.phase = 'ready'
    await vi.waitFor(() => expect(lab.allows(file as File)).toBe(true))
    expect(lab.allows(other as File)).toBe(false)
    expect(lab.allows({ ...file } as File)).toBe(false)
    expect(actions).not.toHaveBeenCalled()
    expect(bridge.read).not.toHaveBeenCalled()
    expect(recorded.find(row => row.event === 'import.finished')?.payload).toMatchObject({
      authenticated: false, inputs: [{ sourceId: 'r1', sha256 }],
    })
    analysis.value.phase = 'idle'
    batch.value = []
    await nextTick()
    expect(lab.allows(file as File)).toBe(false)
  } finally {
    control({ action: 'shutdown', commandId: 'test' })
  }
})
