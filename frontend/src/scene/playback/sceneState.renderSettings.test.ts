// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DirectionalLight, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene } from 'three'
import { createPlaybackHost } from '../playbackScene.js'
import { createPlaybackStore } from '../playbackStore.js'
import type { WorkspacePlayback } from '../../composables/useReplayWorkspace.js'
import { createSessionLifecycle, type SessionLifecycleDeps } from './sessionLifecycle'
import { createPlaybackApi } from './publicApi'

vi.mock('../replaySource.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../replaySource.js')>(),
  resolveMapKey: async () => 'plant', tankNamesStatic: async () => new Map(),
}))

function playback(query: string, storedContact?: string, override?: boolean) {
  history.replaceState({ view: 'replay' }, '', '/replay' + query + '#stage')
  if (storedContact != null) localStorage.setItem('pb_contact_shadows', storedContact)
  const store = createPlaybackStore()
  Object.assign(store, { hasData: true, speed: 2 })
  const S = createPlaybackHost({ container: document.createElement('div'), store }, override)
  vi.spyOn(S.vehicles, 'applyGlbToggle').mockResolvedValue(undefined)
  vi.spyOn(S.cameraRuntime, 'releaseArmorHighlightRenderTargets').mockImplementation(() => {})
  S.invalidate = vi.fn()
  const restore = vi.fn()
  const settings: SessionLifecycleDeps['settings'] = {
    confirmed: S.confirmedSettings, configure: S.configureRenderer, resolve: S.resolveSettings, commit: S.commitSettings,
    freeze: vi.fn(), capture: vi.fn(() => ({ playing: false, restore })), thaw: vi.fn(),
    draw: vi.fn(), disposeCore: vi.fn(), refreshLive: vi.fn(), drawable: vi.fn(() => true),
    prepareHandoff: vi.fn(), recorderPending: () => false,
  }
  const onFirstFrameReady = vi.fn()
  const deps = {
    settings, store: S.store, destroyed: () => false, perf: () => null,
    data: () => ({ meta: { map_id: 12 } }), battleRange: () => [10, 240],
    loadMapImage: vi.fn(async () => {}), transients: { rebuildSources: vi.fn(), rewindBursts: vi.fn() },
    buildVehicles: vi.fn(), setPlaying: vi.fn(), onFirstFrameReady,
  }
  S.session = createSessionLifecycle(new Proxy(deps, {
    get(target, key) { return Reflect.has(target, key) ? Reflect.get(target, key) : vi.fn() },
  }) as unknown as SessionLifecycleDeps)
  return { host: S, ...deps, api: createPlaybackApi(S), restore, session: S.session }
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); history.replaceState(null, '', '/') })

function pendingReplay(name: string) {
  let finish!: () => void
  let fail!: (error: Error) => void
  const parsed = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject })
  const loadScene = vi.fn(async () => {
    await parsed
    return {
      version: 2, meta: { map_id: 12, map_name: '', t_start: 10, duration: 240, samples: 1, friendly_team: 1, winner_team: 0, author_eid: 0 },
      vehicles: [], shots: [], periods: [], kills: [], visibility: [], destructible_events: [],
    }
  })
  const state: WorkspacePlayback = {
    scenePlayback: null, sceneBytesRead: false, sceneState: 'loading', sceneError: null,
    canonical: null, canonicalState: 'idle', canonicalError: null, replayDigest: null,
  }
  return { file: new File([], name), session: { getState: () => state, loadScene }, finish, fail }
}

describe('same-replay render settings', () => {
  it('synchronizes sun shadows in both directions when a new mode reuses the renderer', () => {
    const { host, session } = playback('?q=high&contactshadows=1')
    const renderer = { getContext: () => ({ isContextLost: () => false }), shadowMap: { enabled: false } }
    const scene = new Scene()
    const material = new MeshStandardMaterial()
    scene.add(new Mesh(undefined, material))
    const sunLight = new DirectionalLight()
    Object.assign(host, { renderer, scene, sunLight, camera: new PerspectiveCamera(), controls: {},
      rendererCaps: { qualityKey: host.QKEY, logdepth: host.LOGDEPTH, dynres: host.DYNRES, stencil: true } })

    for (const mode of ['map', 'replay', 'map'] as const) {
      session.setSessionMode(mode)
      host.ensureRenderer()
      expect(host.renderer).toBe(renderer)
      expect(renderer.shadowMap.enabled).toBe(mode === 'replay')
      expect(sunLight.castShadow).toBe(mode === 'replay')
    }
    expect(material.version).toBe(2)
  })

  it('combines quality, depth and effective shadows in one restored world, then commits without navigation', async () => {
    const { api, settings, restore, buildVehicles, store } = playback('?q=high&logdepth=0&contactshadows=0&shadows=1&unrelated=x', '1')
    const navigate = vi.spyOn(location, 'replace')
    const drawing = vi.mocked(settings.draw).mockImplementation(() => {
      expect(store.qualityKey).toBe('high')
      expect(restore).toHaveBeenCalledTimes(1)
    })
    expect(await api.applyRenderSettings({ qualityKey: 'ultra', logdepth: true })).toMatchObject({ mode: 'rebuilt', persistence: 'saved' })
    expect(buildVehicles).toHaveBeenCalledTimes(1)
    expect(drawing).toHaveBeenCalledOnce()
    expect(store.contactShadows).toBe(true)
    expect(location.search).toBe('?q=ultra&logdepth=1&unrelated=x')
    expect(location.hash).toBe('#stage')
    expect(history.state).toEqual({ view: 'replay' })
    expect(navigate).not.toHaveBeenCalled()
  })

  it('retains the contact preference across low and high and removes explicit contact overrides on edit', async () => {
    const { api, store, settings } = playback('?q=high&contactshadows=1', '1')
    await api.setQuality('low')
    expect(store.contactShadows).toBe(false)
    expect(store.contactShadowsPref).toBe(true)
    await api.setContactShadows(false)
    await api.setContactShadows(true)
    expect(settings.draw).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('pb_contact_shadows')).toBe('1')
    await api.setQuality('high')
    expect(store.contactShadows).toBe(true)
    expect(location.search).toBe('?q=high')
  })

  it.each([false, true])('retains the temporary shadow override when changing other settings, armor=%s', async (armor) => {
    const { host, api, store } = playback('?q=high&contactshadows=1&armorhl=0&logdepth=0', '0', true)
    api.setArmorHighlight(armor)
    expect(host.cameraRuntime.releaseArmorHighlightRenderTargets).toHaveBeenCalledTimes(armor ? 0 : 1)
    await api.setLogdepth(true)
    const search = new URLSearchParams(location.search)
    expect(search.get('contactshadows')).toBe('1')
    expect(search.get('armorhl')).toBe(armor ? '1' : '0')
    expect(search.get('logdepth')).toBe('1')
    expect(store.contactShadowsPref).toBe(true)
  })

  it('applies only dynres live and leaves missing URL overrides absent', async () => {
    const { api, settings } = playback('?q=high')
    expect(await api.applyRenderSettings({})).toEqual({ status: 'noop' })
    expect(await api.setDynres(false)).toMatchObject({ mode: 'live' })
    expect(settings.refreshLive).toHaveBeenCalledOnce()
    expect(settings.disposeCore).not.toHaveBeenCalled()
    expect(location.search).toBe('?q=high')
    expect(localStorage.getItem('pb_dynres')).toBe('0')
  })

  it('a newer save can undo an in-flight change and inherit the remaining requested fields', async () => {
    const { api, settings, loadMapImage, store } = playback('?q=high')
    let release!: () => void
    const late = new Promise<void>(resolve => { release = resolve })
    loadMapImage.mockImplementationOnce(() => late)
    const a = api.applyRenderSettings({ qualityKey: 'mid', logdepth: true })
    await vi.waitFor(() => expect(loadMapImage).toHaveBeenCalledOnce())
    const b = api.setLogdepth(false)
    expect(loadMapImage).toHaveBeenCalledTimes(1)
    try {
      await vi.waitFor(() => expect(loadMapImage).toHaveBeenCalledTimes(2))
    } finally {
      release()
    }
    expect(await b).toMatchObject({ mode: 'rebuilt' })
    expect(await a).toEqual({ status: 'superseded' })
    expect(settings.capture).toHaveBeenCalledOnce()
    expect(settings.draw).toHaveBeenCalledOnce()
    expect(store.qualityKey).toBe('mid')
    expect(store.logdepth).toBe(false)
  })

  it('bounds unfinished world builds and skips intervening queued targets', async () => {
    const { api, loadMapImage, settings, store } = playback('?q=high')
    let finishFirst!: () => void, finishSecond!: () => void
    loadMapImage.mockImplementationOnce(() => new Promise<void>(resolve => { finishFirst = resolve }))
      .mockImplementationOnce(() => new Promise<void>(resolve => { finishSecond = resolve }))
    const first = api.setQuality('low')
    await vi.waitFor(() => expect(loadMapImage).toHaveBeenCalledTimes(1))
    const second = api.setQuality('mid')
    await vi.waitFor(() => expect(loadMapImage).toHaveBeenCalledTimes(2))
    const third = api.setQuality('ultra')
    await second
    const latest = api.setQuality('high')
    expect(await third).toEqual({ status: 'superseded' })
    expect(loadMapImage).toHaveBeenCalledTimes(2)
    finishSecond()
    expect(await latest).toMatchObject({ mode: 'rebuilt' })
    finishFirst()
    expect(await first).toEqual({ status: 'superseded' })
    expect(loadMapImage).toHaveBeenCalledTimes(3)
    expect(store.qualityKey).toBe('high')
    expect(settings.draw).toHaveBeenCalledOnce()
  })

  it('defers the first draw at zero size and consumes the latest handoff only after success', async () => {
    const { api, settings, session, store } = playback('?q=high')
    vi.mocked(settings.drawable).mockReturnValueOnce(false)
    expect(await api.setQuality('low')).toEqual({ status: 'deferred', reason: 'inactive' })
    api.discardLoadingSettings()
    expect(store.qualityKey).toBe('high')
    expect(store.loadStage).toBe('first-frame')
    expect(settings.draw).not.toHaveBeenCalled()
    const commit = vi.fn()
    vi.mocked(settings.prepareHandoff).mockReturnValue({ playing: false, commit })
    session.resumeSettings()
    expect(store.loadStage).toBe('ready')
    expect(commit).toHaveBeenCalledOnce()
    expect(store.qualityKey).toBe('low')
  })

  it('on draw failure retains the confirmed preference and retries from the original snapshot', async () => {
    const { api, settings, restore, store } = playback('?q=high')
    vi.mocked(settings.draw).mockImplementationOnce(() => { throw new Error('context lost') })
    expect(await api.setLogdepth(true)).toEqual({ status: 'failed', message: 'context lost' })
    expect(store.logdepth).toBe(false)
    expect(localStorage.getItem('pb_logdepth')).toBeNull()
    expect(await api.retrySettings()).toMatchObject({ mode: 'rebuilt' })
    expect(settings.capture).toHaveBeenCalledOnce()
    expect(restore).toHaveBeenCalledTimes(2)
  })

  it('destroy during a pending world discards late outcomes and stops its asset requests', async () => {
    const { api, session, loadMapImage, settings } = playback('?q=high')
    let release!: () => void
    loadMapImage.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    const a = api.setLogdepth(true)
    await vi.waitFor(() => expect(loadMapImage).toHaveBeenCalledOnce())
    const signal = session.assetSignal()
    session.invalidateForDestroy()
    release()
    expect(signal?.aborted).toBe(true)
    expect(await a).toEqual({ status: 'superseded' })
    expect(settings.draw).not.toHaveBeenCalled()
    expect(localStorage.getItem('pb_logdepth')).toBeNull()
  })

  it('accepts saves while a new file is parsing and builds from that file without reparsing', async () => {
    const { api, settings, store } = playback('?q=high')
    const file = pendingReplay('a')
    const fileOwner = new AbortController()
    const load = api.loadData({ ...file, signal: fileOwner.signal })
    expect(await api.applyRenderSettings({ qualityKey: 'mid', logdepth: true })).toEqual({ status: 'deferred', reason: 'loading' })
    expect(await api.setQuality('low')).toEqual({ status: 'deferred', reason: 'loading' })
    expect(api.pendingSettings()).toMatchObject({ qualityKey: 'low', logdepth: true })
    expect(settings.capture).not.toHaveBeenCalled()
    expect(localStorage.getItem('pb_quality')).toBe('high')
    file.finish()
    await load
    expect(file.session.loadScene).toHaveBeenCalledOnce()
    expect(store.qualityKey).toBe('low')
    expect(store.logdepth).toBe(true)
    expect(localStorage.getItem('pb_quality')).toBe('low')
    expect(settings.draw).toHaveBeenCalledOnce()
    expect(store.loadStage).toBe('ready')
    fileOwner.abort()
    expect(store.loadStage).toBe('cancelled')
    expect(store.settingsPhase).toBe('idle')
  })

  it('discarding a loading draft leaves asset requests alive and lets the same replay finish', async () => {
    const { api, session, store, settings } = playback('?q=high')
    const file = pendingReplay('a')
    const load = api.loadData(file)
    const signal = session.assetSignal()
    await api.setQuality('low')
    api.discardLoadingSettings()
    expect(signal?.aborted).toBe(false)
    expect(store.loading).toBe(true)
    expect(api.pendingSettings()).toBeUndefined()
    file.finish()
    await load
    expect(store.hasData).toBe(true)
    expect(store.qualityKey).toBe('high')
    expect(settings.draw).not.toHaveBeenCalled()
    expect(location.search).toBe('?q=high')
  })

  it('replacing a loading replay discards its saved target before the new replay starts', async () => {
    const { api, settings, store } = playback('?q=high')
    const first = pendingReplay('a')
    const second = pendingReplay('b')
    const firstLoad = api.loadData(first)
    await api.setQuality('low')
    const secondLoad = api.loadData(second)
    expect(api.pendingSettings()).toBeUndefined()
    second.finish()
    await secondLoad
    first.finish()
    await firstLoad
    expect(store.hasData).toBe(true)
    expect(store.qualityKey).toBe('high')
    expect(settings.draw).not.toHaveBeenCalled()
  })

  it('a failed initial load discards saved settings before retrying', async () => {
    const { api, settings, store } = playback('?q=high')
    const file = pendingReplay('a')
    const load = api.loadData(file)
    await api.setQuality('low')
    file.fail(new Error('bad replay'))
    await load
    expect(store.err).toBe('bad replay')
    expect(api.pendingSettings()).toBeUndefined()
    const retry = pendingReplay('a')
    const retried = api.loadData(retry)
    retry.finish()
    await retried
    expect(store.qualityKey).toBe('high')
    expect(settings.draw).not.toHaveBeenCalled()
  })

  it('a replacement replay can inherit an already-started rebuild without restoring the previous snapshot', async () => {
    const { api, loadMapImage, restore, settings, store } = playback('?q=high')
    let finishOldWorld!: () => void
    loadMapImage.mockImplementationOnce(() => new Promise<void>(resolve => { finishOldWorld = resolve }))
    const rebuild = api.setQuality('low')
    await vi.waitFor(() => expect(loadMapImage).toHaveBeenCalledOnce())
    const file = pendingReplay('b')
    const load = api.loadData(file)
    api.discardLoadingSettings()
    expect(api.pendingSettings()).toMatchObject({ qualityKey: 'low' })
    finishOldWorld()
    expect(await rebuild).toEqual({ status: 'superseded' })
    expect(restore).not.toHaveBeenCalled()
    file.finish()
    await load
    expect(store.qualityKey).toBe('low')
    expect(settings.draw).toHaveBeenCalledOnce()
    expect(store.loadStage).toBe('ready')
  })

  it('only explicit recovery navigates and failed staging leaves the replay in place', async () => {
    const { api, settings, host } = playback('?q=high')
    const reload = vi.spyOn(location, 'reload').mockImplementation(() => {})
    host.stageReloadReplay = vi.fn().mockRejectedValueOnce(new Error('quota')).mockResolvedValueOnce(undefined)
    vi.mocked(settings.draw).mockImplementationOnce(() => { throw new Error('first frame') })
    await api.setQuality('low')
    await api.reloadAfterSettingsFailure()
    expect(reload).not.toHaveBeenCalled()
    await api.reloadAfterSettingsFailure()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('reports storage failure separately after a successful draw', async () => {
    const { api, settings, store } = playback('?q=high')
    vi.stubGlobal('localStorage', { setItem() { throw new Error('quota') } })
    expect(await api.setLogdepth(true)).toMatchObject({ status: 'applied', persistence: 'warning' })
    expect(settings.thaw).toHaveBeenCalledOnce()
    expect(store.logdepth).toBe(true)
  })

  it('releases deferred secondary assets via onFirstFrameReady after initial load, immediate rebuild, and resumed rebuild', async () => {
    const { api, session, settings, store, onFirstFrameReady } = playback('?q=high')
    const file = pendingReplay('first-frame')
    const load = api.loadData(file)
    file.finish()
    await load
    expect(store.loadStage).toBe('first-frame')
    expect(onFirstFrameReady).not.toHaveBeenCalled()

    // 1. 初始加载首帧提交
    session.tryMarkFirstReadyFrame(performance.now())
    expect(store.loadStage).toBe('ready')
    expect(onFirstFrameReady).toHaveBeenCalledTimes(1)

    // 2. render-settings 立即重建首帧提交（finishSettings）
    expect(await api.setLogdepth(true)).toMatchObject({ status: 'applied', mode: 'rebuilt' })
    expect(store.loadStage).toBe('ready')
    expect(onFirstFrameReady).toHaveBeenCalledTimes(2)

    // 3. 面板不可见先推迟到 inactive，恢复可见后 resumeSettings 提交首帧才释放
    vi.mocked(settings.drawable).mockReturnValueOnce(false)
    expect(await api.setQuality('ultra')).toEqual({ status: 'deferred', reason: 'inactive' })
    expect(onFirstFrameReady).toHaveBeenCalledTimes(2)
    session.resumeSettings()
    expect(store.loadStage).toBe('ready')
    expect(onFirstFrameReady).toHaveBeenCalledTimes(3)

    // 4. draw 失败不误触发释放
    vi.mocked(settings.draw).mockImplementationOnce(() => { throw new Error('draw failed') })
    expect(await api.setQuality('low')).toMatchObject({ status: 'failed' })
    expect(onFirstFrameReady).toHaveBeenCalledTimes(3)
  })
})
