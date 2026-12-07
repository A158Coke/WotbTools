import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'

const provider = vi.hoisted(() => ({
  base: 'https://assets.test/v/d1',
  bytes: vi.fn(),
  json: vi.fn(),
  configured: () => true,
  url: vi.fn((path: string) => `${provider.base}${path}`),
}))

vi.mock('../assetProvider.js', () => ({ assetProvider: provider }))
vi.mock('./playbackGltf.js', () => ({
  parsePlaybackGltf: vi.fn(async (_buf: ArrayBuffer, base: string) => {
    const scene = new THREE.Group()
    scene.name = base
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()))
    return { scene }
  }),
}))

import { clearReadonlyJsonCache } from '../agentData.js'
import {
  MAX_TRACK_TEMPLATES,
  MAX_VEHICLE_TEMPLATES,
  createVehicleModelAssets,
} from './vehicleModelAssets.js'
import type { VehicleRuntimeDeps } from './vehicleRuntimeTypes.js'

function makeDeps(overrides: Partial<VehicleRuntimeDeps> = {}): VehicleRuntimeDeps {
  return {
    store: { glbOn: true, lastKnownOn: false },
    destroyed: () => false,
    sessionGen: () => 0,
    getScene: () => new THREE.Scene(),
    getT: () => 0,
    getData: () => null,
    teamColor: () => 0xff0000,
    quality: () => ({}),
    classIconsVisible: () => false,
    showMarkerStatus: () => false,
    invalidate: vi.fn(),
    visibleAt: () => true,
    sceneLifeAt: () => null,
    sampleHeight: () => 0,
    treadAttachVehicle: vi.fn(),
    disposeObject3D: vi.fn(),
    poseGrid: {} as never,
    visByEid: () => new Map(),
    contactShadows: () => null,
    scopedHiddenEid: () => 0,
    ...overrides,
  }
}

beforeEach(() => {
  provider.base = 'https://assets.test/v/d1'
  provider.bytes.mockReset().mockResolvedValue(new Uint8Array([1, 2, 3]))
  provider.json.mockReset().mockResolvedValue({ ok: true })
  provider.url.mockClear()
  clearReadonlyJsonCache()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('vehicleModelAssets 跨场有界 LRU 与隔离', () => {
  it('resetSessionCache 取消在途任务但保留已完成主车模，超 28 个按 LRU 淘汰并释放', async () => {
    const deps = makeDeps()
    const assets = createVehicleModelAssets(deps)

    const loaded = []
    for (let id = 1; id <= MAX_VEHICLE_TEMPLATES; id++) {
      const entry = await assets.loadGlb(id)
      expect(entry).toBeTruthy()
      loaded.push(entry!)
    }
    expect(assets.counts().templates).toBe(MAX_VEHICLE_TEMPLATES)

    // 普通切场保留已完成模板
    assets.resetSessionCache()
    expect(assets.counts().templates).toBe(MAX_VEHICLE_TEMPLATES)
    expect(deps.disposeObject3D).not.toHaveBeenCalled()

    // 刷新 1 号为最近使用（热命中 0 请求）
    const bytesBefore = provider.bytes.mock.calls.length
    expect(await assets.loadGlb(1)).toBe(loaded[0])
    expect(provider.bytes).toHaveBeenCalledTimes(bytesBefore)

    // 载入第 29 个车模应淘汰最久未用的 2 号模板并调用 disposeObject3D
    const extra = await assets.loadGlb(MAX_VEHICLE_TEMPLATES + 1)
    expect(extra).toBeTruthy()
    expect(assets.counts().templates).toBe(MAX_VEHICLE_TEMPLATES)
    expect(deps.disposeObject3D).toHaveBeenCalledExactlyOnceWith(loaded[1].template)

    // disposeCache 全清且幂等
    assets.disposeCache()
    assets.disposeCache()
    expect(assets.counts().templates).toBe(0)
    expect(deps.disposeObject3D).toHaveBeenCalledTimes(MAX_VEHICLE_TEMPLATES + 1)
  })

  it('数据版本/前缀切换后缓存 key 隔离不串车', async () => {
    const deps = makeDeps()
    const assets = createVehicleModelAssets(deps)

    const first = await assets.loadGlb(101)
    provider.base = 'https://assets.test/v/d2'
    const second = await assets.loadGlb(101)

    expect(first).toBeTruthy()
    expect(second).toBeTruthy()
    expect(second).not.toBe(first)
    expect(second!.template.name).toContain('/v/d2/')
    expect(assets.counts().templates).toBe(2)
    assets.disposeCache()
  })

  it('断带模板跨场 LRU 上限 16：仅 404 负缓存，5xx 与超时允许重试', async () => {
    const deps = makeDeps({ trackDamageTimeoutMs: 20 })
    const assets = createVehicleModelAssets(deps)
    const session = assets.capture()

    // 明确 404 负缓存：二次请求不再发 bytes
    provider.bytes.mockRejectedValueOnce(new Error('asset /glb/900/track_damage.glb: HTTP 404'))
    expect(await assets.loadTrackDamage(900, session, session.controller.signal)).toBeNull()
    expect(await assets.loadTrackDamage(900, session, session.controller.signal)).toBeNull()
    expect(provider.bytes).toHaveBeenCalledTimes(1)

    // 临时 503 不负缓存：下次重试成功
    provider.bytes
      .mockRejectedValueOnce(new Error('asset /glb/901/track_damage.glb: HTTP 503'))
      .mockResolvedValueOnce(new Uint8Array([9]))
    expect(await assets.loadTrackDamage(901, session, session.controller.signal)).toBeNull()
    const recovered503 = await assets.loadTrackDamage(901, session, session.controller.signal)
    expect(recovered503).toBeTruthy()
    expect(provider.bytes).toHaveBeenCalledTimes(3)

    // 超时不负缓存：下次重试成功
    provider.bytes.mockImplementationOnce((_path: string, init?: RequestInit) => new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(init.signal?.reason), { once: true })
    }))
    expect(await assets.loadTrackDamage(902, session, session.controller.signal)).toBeNull()
    provider.bytes.mockResolvedValueOnce(new Uint8Array([9]))
    const recoveredTimeout = await assets.loadTrackDamage(902, session, session.controller.signal)
    expect(recoveredTimeout).toBeTruthy()

    // 装满 16 个后再装第 17 个淘汰最久未用（901）并调用 disposeObject3D
    const tracks = [recovered503!, recoveredTimeout!]
    for (let id = 1; id <= MAX_TRACK_TEMPLATES - 1; id++) {
      const m = await assets.loadTrackDamage(1000 + id, session, session.controller.signal)
      expect(m).toBeTruthy()
      tracks.push(m!)
    }
    expect(deps.disposeObject3D).toHaveBeenCalledExactlyOnceWith(recovered503)

    // disposeCache 清空 404 负缓存后 900 可重新请求
    assets.disposeCache()
    const nextSession = assets.capture()
    provider.bytes.mockResolvedValueOnce(new Uint8Array([9]))
    expect(await assets.loadTrackDamage(900, nextSession, nextSession.controller.signal)).toBeTruthy()
    assets.disposeCache()
  })

  it('counts() 纳入 trackSlots 的 active / waiting / draining', async () => {
    const deps = makeDeps({ trackDamageTimeoutMs: 5_000 })
    const assets = createVehicleModelAssets(deps)
    const session = assets.capture()
    const resolvers: Array<(v: Uint8Array) => void> = []
    provider.bytes.mockImplementation(() => new Promise<Uint8Array>((resolve) => {
      resolvers.push(resolve)
    }))

    const p1 = assets.loadTrackDamage(1, session, session.controller.signal)
    const p2 = assets.loadTrackDamage(2, session, session.controller.signal)
    const p3 = assets.loadTrackDamage(3, session, session.controller.signal)
    await vi.waitFor(() => expect(resolvers).toHaveLength(2))
    expect(assets.counts()).toEqual({ active: 2, waiting: 1, draining: 0, templates: 0 })

    // 中止当前会话：两个在飞进入 draining，排队中的 3 号立即取消
    assets.resetSessionCache()
    await expect(Promise.all([p1, p2, p3])).resolves.toEqual([null, null, null])
    expect(assets.counts()).toEqual({ active: 2, waiting: 0, draining: 2, templates: 0 })

    for (const resolve of resolvers) resolve(new Uint8Array([1]))
    await vi.waitFor(() => expect(assets.counts()).toEqual({ active: 0, waiting: 0, draining: 0, templates: 0 }))
    assets.disposeCache()
  })

  it('model.glb 失败时立即中止同批 tank/suspension JSON 请求', async () => {
    const deps = makeDeps()
    const assets = createVehicleModelAssets(deps)
    const metaSignals: AbortSignal[] = []
    provider.bytes.mockRejectedValueOnce(new Error('HTTP 500'))
    provider.json.mockImplementation((_path: string, init?: RequestInit) => {
      if (init?.signal) metaSignals.push(init.signal)
      return new Promise((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(init.signal?.reason), { once: true })
      })
    })

    expect(await assets.loadGlb(777)).toBeNull()
    expect(metaSignals.length).toBe(2)
    expect(metaSignals.every((s) => s.aborted)).toBe(true)
    assets.disposeCache()
  })
})
