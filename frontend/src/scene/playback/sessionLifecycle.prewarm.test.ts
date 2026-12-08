import { shallowReactive } from 'vue'
import { describe, expect, it, vi, beforeEach } from 'vitest'

vi.mock('../replaySource.js', () => ({
  mapStaticUrl: () => null,
  resolveMapKey: vi.fn(async () => 'malinovka'),
}))

import { createSessionLifecycle } from './sessionLifecycle.js'
import type { SessionLifecycleDeps, SessionStore } from './sessionLifecycle.js'
import { getLoadDiagnostics } from './loadDiagnostics.js'

function makeDeps(overrides: Partial<SessionLifecycleDeps> = {}) {
  const order: string[] = []
  const track = (name: string) => () => { order.push(name) }
  const store: SessionStore = {
    hasData: false, loading: false, assetStage: false, assetProgress: null, assetIssues: [],
    assetDegraded: false, err: '', mapName: '', mapReady: false, mapKey: null,
  } as unknown as SessionStore
  const data = { meta: { map_id: 6, map_name: 'malinovka' }, vehicles: [] } as never
  const deps: SessionLifecycleDeps = {
    store,
    get settings(): SessionLifecycleDeps['settings'] { throw new Error('unexpected settings access') },
    destroyed: () => false,
    perf: () => null,
    teardownSession: track('teardownSession'),
    publishSessionData: track('publishSessionData'),
    publishMapOnlyData: track('publishMapOnlyData'),
    ensureRenderer: track('ensureRenderer'),
    battleRange: () => [0, 120],
    publishSceneClock: track('publishSceneClock'),
    clearCanonicalClock: vi.fn(),
    prepareSessionCamera: track('prepareSessionCamera'),
    setMapKey: track('setMapKey'),
    getGlbOn: () => true,
    buildWorld: track('buildWorld'),
    setCam: track('setCam'),
    clampCameraTarget: vi.fn(),
    constrainFreeCameraAltitude: vi.fn(),
    loadMapImage: vi.fn(async () => { order.push('loadMapImage') }),
    buildBases: track('buildBases'),
    buildMarkers: track('buildMarkers'),
    buildSpawns: track('buildSpawns'),
    buildVehicles: track('buildVehicles'),
    setupContactShadows: track('setupContactShadows'),
    applyGlbToggle: vi.fn(async () => { order.push('applyGlbToggle') }),
    buildRoster: track('buildRoster'),
    prepareResolvers: track('prepareResolvers'),
    prewarmShaders: track('prewarmShaders'),
    setPlaying: track('setPlaying'),
    tick: track('tick'),
    writeHud: track('writeHud'),
    invalidate: vi.fn(),
    loadRecorderCamera: vi.fn(),
    transients: { rebuildSources: track('rebuildSources'), rewindBursts: track('rewindBursts') },
    setClockRange: track('setClockRange'),
    setTime: track('setTime'),
    debug: false,
    exposeVehicles: vi.fn(),
    data: () => data,
    topViewOnLoad: () => true,
    cam: () => 'top',
    forceGlb: () => true,
    resetSessionCursors: track('resetSessionCursors'),
    ...overrides,
  }
  return { deps, order }
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe(':1283 场景就绪时的着色器预热时序', () => {
  it('startPlayback：prewarmShaders 恰一次，在 GLB 恢复挂载（forceGlb await）之后、setPlaying 之前', async () => {
    const { deps, order } = makeDeps()
    const handle = createSessionLifecycle(deps)
    const ok = await handle.startPlayback(0)
    expect(ok).toBe(true)
    expect(order.filter((s) => s === 'prewarmShaders').length).toBe(1)
    const at = (name: string) => order.indexOf(name)
    expect(at('applyGlbToggle')).toBeGreaterThan(-1)
    expect(at('prewarmShaders')).toBeGreaterThan(at('applyGlbToggle'))
    expect(at('prewarmShaders')).toBeGreaterThan(at('buildVehicles'))
    expect(at('prewarmShaders')).toBeGreaterThan(at('buildRoster'))
    expect(at('setPlaying')).toBeGreaterThan(at('prewarmShaders'))
    expect(deps.store.startTime).toBe(0)
    expect(deps.store.assetStage).toBe(false)
  })

  it('GLB 挂载 Promise 未完成前不预热、不开播（预热必须等到 attach 完成）', async () => {
    const { deps, order } = makeDeps()
    let release!: () => void
    const attach = new Promise<void>((resolve) => { release = resolve })
    deps.loadMapImage = async () => { deps.store.assetProgress = 0.72 }
    deps.applyGlbToggle = vi.fn(() => {
      order.push('applyGlbToggle')
      return attach
    })
    const handle = createSessionLifecycle(deps)
    const pending = handle.startPlayback(0)
    await vi.waitFor(() => expect(order).toContain('applyGlbToggle'), { timeout: 2000 })
    expect(deps.store.assetProgress).toBeNull()
    expect(deps.store.loadStage).toBe('vehicle-models')
    expect(deps.store.assetStage).toBe(true)
    expect(order).not.toContain('prewarmShaders')
    expect(order).not.toContain('setPlaying')
    release()
    expect(await pending).toBe(true)
    expect(order.filter((s) => s === 'prewarmShaders').length).toBe(1)
    const at = (name: string) => order.indexOf(name)
    expect(at('prewarmShaders')).toBeGreaterThan(at('applyGlbToggle'))
    expect(at('setPlaying')).toBeGreaterThan(at('prewarmShaders'))
    expect(deps.store.assetStage).toBe(false)
  })

  it.each(['map', 'models'] as const)('切换会话时仍在等待 %s：旧会话完成 I/O 后不预热、不开播', async (phase) => {
    const { deps, order } = makeDeps()
    let release!: () => void
    const wait = new Promise<void>((resolve) => { release = resolve })
    if (phase === 'map') deps.loadMapImage = vi.fn(() => wait)
    else deps.applyGlbToggle = vi.fn(() => wait)
    const awaited = phase === 'map' ? deps.loadMapImage : deps.applyGlbToggle
    const handle = createSessionLifecycle(deps)
    const epoch = handle.sessionEpoch()
    const pending = handle.startPlayback(epoch)
    await vi.waitFor(() => expect(awaited).toHaveBeenCalledOnce())
    handle.invalidateLoadingTokens()
    expect(handle.sessionEpoch()).toBeGreaterThan(epoch)
    release()
    expect(await pending).toBe(false)
    expect(order).not.toContain('prewarmShaders')
    expect(order).not.toContain('setPlaying')
    if (phase === 'map') expect(order).not.toContain('buildVehicles')
    expect(order).not.toContain('buildRoster')
  })

  it('过期会话（epoch 失效）：不预热、不开播', async () => {
    const { deps, order } = makeDeps()
    const handle = createSessionLifecycle(deps)
    const ok = await handle.startPlayback(99)
    expect(ok).toBe(false)
    expect(order).not.toContain('prewarmShaders')
    expect(order).not.toContain('setPlaying')
  })
})

describe('当前会话首帧', () => {
  it('关闭探针时，备用画面也在实际 render 提交后才标记就绪', async () => {
    const { deps } = makeDeps()
    deps.loadMapImage = async () => { throw new Error('map decode') }
    const handle = createSessionLifecycle(deps)
    await handle.loadMapOnly({ mapId: 6 })
    expect(deps.store.mapReady).toBe(true)
    expect(deps.store.loadStage).toBe('first-frame')
    handle.tryMarkFirstReadyFrame(performance.now())
    expect(deps.store.loadStage).toBe('degraded')
  })
})

describe('加载停滞与撤销', () => {
  it('共享 Worker 解析阶段受超时保护并在失败后清理计时器，场景重试不会继承失败', async () => {
    vi.useFakeTimers()
    try {
      const { deps } = makeDeps()
      const state = shallowReactive({ sceneBytesRead: false })
      let reject!: (error: Error) => void
      const source = { file: {} as File, session: {
        getState: () => state,
        loadScene: () => new Promise((_, fail) => { reject = fail }),
      } as never }
      const handle = createSessionLifecycle(deps)
      const load = handle.loadData(source)
      expect(deps.store.loadStage).toBe('replay-read')
      state.sceneBytesRead = true
      expect(deps.store.loadStage).toBe('replay-parse')
      expect(vi.getTimerCount()).toBe(1)
      reject(new Error('Bad replay'))
      await load
      expect(vi.getTimerCount()).toBe(0)
      expect(deps.store.loadError).toMatchObject({ code: 'REPLAY_PARSE_FAILED', stage: 'replay-parse' })
      await handle.loadMapOnly({ mapId: 6 })
      handle.tryMarkFirstReadyFrame(performance.now())
      expect(deps.store.loadError).toBeNull()
      expect(deps.store.loadStage).toBe('ready')
    } finally { vi.useRealTimers() }
  })

  it('replay-parse 阶段停滞满 120s 时触发 LOAD_TIMEOUT 并清理计时器', async () => {
    vi.useFakeTimers()
    try {
      const { deps } = makeDeps()
      const state = shallowReactive({ sceneBytesRead: true })
      const source = { file: {} as File, session: {
        getState: () => state,
        loadScene: () => new Promise(() => {}),
      } as never }
      const handle = createSessionLifecycle(deps)
      const load = handle.loadData(source)
      expect(deps.store.loadStage).toBe('replay-parse')
      await vi.advanceTimersByTimeAsync(120_000)
      await load
      expect(deps.store.loadStage).toBe('failed')
      expect(deps.store.loadError).toMatchObject({ code: 'LOAD_TIMEOUT', stage: 'replay-parse' })
      expect(deps.store.loadError?.detail).toContain('LOAD_TIMEOUT @ replay-parse')
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('超时在 releaseOwner 之前捕获在途资产诊断明细写入 store.loadError.detail 与 perf', async () => {
    vi.useFakeTimers()
    try {
      const perfEvents: Array<Record<string, unknown>> = []
      const { deps } = makeDeps({
        perf: () => ({
          epoch: 1,
          interrupt: vi.fn(),
          beginSession: vi.fn(),
          setIdentity: vi.fn(),
          event: (ev: Record<string, unknown>) => { perfEvents.push(ev) },
        }) as never,
      })
      deps.loadMapImage = vi.fn().mockImplementation((signal?: AbortSignal) => {
        const diag = getLoadDiagnostics(signal)
        const key = diag?.track('map.scenery', 'https://assets.test/v/11_9/map/holland/scenery.glb')
        if (key) diag?.updateBytes(key, 14.2 * 1024 * 1024, 53.2 * 1024 * 1024)
        return new Promise<void>(() => {})
      })
      const handle = createSessionLifecycle(deps)
      const load = handle.loadMapOnly({ mapId: 6 })
      await vi.advanceTimersByTimeAsync(120_000)
      await load
      expect(deps.store.loadStage).toBe('failed')
      expect(deps.store.loadError?.code).toBe('LOAD_TIMEOUT')
      expect(deps.store.loadError?.detail).toContain('LOAD_TIMEOUT @ map.scenery: /map/holland/scenery.glb')
      expect(deps.store.loadError?.detail).toContain('14.2/53.2 MB')
      expect(perfEvents.some((e) => e.stage === 'load.timeout' && String(e.detail).includes('scenery.glb'))).toBe(true)
    } finally { vi.useRealTimers() }
  })

  it('rebuildSettings 使用可续期 stall watchdog：持续进展超过 120s 不会误杀超时', async () => {
    vi.useFakeTimers()
    try {
      let finishMap!: () => void
      let touch!: (stage?: 'map-assets') => void
      const baseTarget = { qualityKey: 'high' as const, logdepth: false, dynres: true, contactShadows: false }
      const nextTarget = { qualityKey: 'ultra' as const, logdepth: false, dynres: true, contactShadows: false }
      const { deps } = makeDeps({
        settings: {
          confirmed: () => baseTarget,
          resolve: () => nextTarget,
          configure: vi.fn(),
          commit: () => 'saved',
          capture: () => ({ playing: false, restore: vi.fn() }),
          disposeCore: vi.fn(),
          refreshLive: vi.fn(),
          freeze: vi.fn(),
          thaw: vi.fn(),
          drawable: () => true,
          prepareHandoff: () => undefined,
          draw: vi.fn(),
          recorderPending: () => false,
        },
        loadMapImage: vi.fn((_sig, onProgress) => {
          touch = onProgress!
          return new Promise<void>((resolve) => { finishMap = resolve })
        }),
      })
      deps.store.hasData = true
      const handle = createSessionLifecycle(deps)
      const applying = handle.applySettings({ qualityKey: 'ultra' })
      await vi.waitFor(() => expect(touch).toBeDefined())
      await vi.advanceTimersByTimeAsync(90_000)
      touch()
      await vi.advanceTimersByTimeAsync(90_000)
      expect(deps.store.settingsPhase).toBe('building')
      finishMap()
      const res = await applying
      expect(res).toMatchObject({ status: 'applied', mode: 'rebuilt' })
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
  it('隐藏宿主暂停首帧预算，前台上下文恢复后可提交首帧并保留播放意图', async () => {
    vi.useFakeTimers()
    try {
      const { deps } = makeDeps()
      const playing = vi.fn()
      deps.setPlaying = playing
      const handle = createSessionLifecycle(deps)
      handle.setHostActive(false)
      await handle.loadMapOnly({ mapId: 6 })
      handle.tryMarkFirstReadyFrame(performance.now())
      vi.advanceTimersByTime(180_000)
      expect(deps.store.loadStage).toBe('first-frame')
      handle.setHostActive(true)
      vi.advanceTimersByTime(80_000)
      handle.setContextAvailable(false)
      vi.advanceTimersByTime(30_000)
      handle.tryMarkFirstReadyFrame(performance.now())
      expect(deps.store.loadStage).toBe('first-frame')
      expect(deps.store.loadError).toBeNull()
      playing.mockClear()
      handle.setContextAvailable(true)
      vi.advanceTimersByTime(9_999)
      handle.tryMarkFirstReadyFrame(performance.now())
      vi.advanceTimersByTime(120_000)
      expect(deps.store.loadStage).toBe('ready')
      expect(playing).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('地图停滞后立即结束等待、撤销请求，旧 decode 不覆盖重试的首帧', async () => {
    vi.useFakeTimers()
    try {
      const { deps } = makeDeps()
      let finish!: () => void
      let progress!: (stage: 'map-assets') => void
      let firstSignal!: AbortSignal
      deps.loadMapImage = vi.fn().mockImplementationOnce((signal, notify) => {
        firstSignal = signal
        progress = notify
        return new Promise<void>(resolve => { finish = resolve })
      }).mockResolvedValue(undefined)
      const handle = createSessionLifecycle(deps)
      const first = handle.loadMapOnly({ mapId: 6 })
      await vi.advanceTimersByTimeAsync(100_000)
      progress('map-assets')
      await vi.advanceTimersByTimeAsync(20_000)
      expect(firstSignal.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(120_000)
      await first
      expect(firstSignal.aborted).toBe(true)
      expect(deps.store.loadError).toMatchObject({ code: 'LOAD_TIMEOUT', stage: 'map-assets' })
      expect(deps.store.loadStage).toBe('failed')
      expect(vi.getTimerCount()).toBe(0)
      await handle.loadMapOnly({ mapId: 6 })
      handle.tryMarkFirstReadyFrame(performance.now())
      finish()
      await vi.advanceTimersByTimeAsync(240_000)
      expect(deps.store.loadStage).toBe('ready')
      expect(deps.store.err).toBe('')
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
})
