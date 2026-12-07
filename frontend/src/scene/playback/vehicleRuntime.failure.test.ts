import { describe, expect, it, vi, beforeEach } from 'vitest'
import * as THREE from 'three'

const provider = vi.hoisted(() => ({
  bytes: vi.fn(),
  fetch: vi.fn((url: string, init?: RequestInit) => fetch(url, init)),
  json: vi.fn(async () => null),
  configured: () => true,
  url: (path: string) => 'https://assets.test/v/dataset' + path,
}))
vi.mock('../assetProvider.js', () => ({ assetProvider: provider }))
const gltfMock = vi.hoisted(() => ({ mode: 'error' as 'error' | 'empty-scene' | 'real' }))
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('three/examples/jsm/loaders/GLTFLoader.js')>()
  return {
    GLTFLoader: class extends real.GLTFLoader {
      override parse(...args: Parameters<typeof real.GLTFLoader.prototype.parse>) {
        const [, , onLoad] = args
        if (gltfMock.mode === 'real') super.parse(...args)
        else if (gltfMock.mode === 'error') throw new Error('stub parse failure')
        else onLoad({ scene: new THREE.Group() } as Parameters<typeof onLoad>[0])
      }
    },
  }
})

import { createVehicleRuntime } from './vehicleRuntime.js'
import type { VehicleRuntimeDeps } from './vehicleRuntime.js'

function makeDeps() {
  const scene = new THREE.Scene()
  const data = {
    vehicles: [{ eid: 1, account_id: 1, tank_id: 10001, team: 1, death_t: null, pos: [0, 0, 0] }],
    detached_turrets: [],
  }
  const deps: VehicleRuntimeDeps = {
    store: { glbOn: false, lastKnownOn: false },
    destroyed: () => false,
    sessionGen: () => 0,
    getScene: () => scene,
    getT: () => 0,
    getData: () => data as never,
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
  }
  return { deps, scene, data }
}

function makeRuntime() {
  const { deps, scene } = makeDeps()
  const rt = createVehicleRuntime(deps)
  rt.buildVehicles()
  const v = rt.getVehicles()[0]
  return { rt, v, scene }
}

function triangleGlb(uri: string) {
  const doc = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ uri, byteLength: 36 }], bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0,0,0], max: [1,1,0] }],
  })
  const json = new TextEncoder().encode(doc.padEnd(Math.ceil(doc.length / 4) * 4))
  const bytes = new Uint8Array(20 + json.length)
  new Uint32Array(bytes.buffer, 0, 5).set([0x46546c67, 2, bytes.length, json.length, 0x4e4f534a])
  bytes.set(json, 20)
  return bytes
}

beforeEach(() => {
  gltfMock.mode = 'error'
  provider.bytes.mockReset()
  provider.json.mockReset().mockResolvedValue(null)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('createVehicleRuntime GLB 装载失败路径', () => {
  it('四个车模的外部 buffer 卡住后切场，旧请求撤销，新场同 URL 可再次加载', async () => {
    gltfMock.mode = 'real'
    provider.bytes.mockResolvedValue(triangleGlb('https://assets.test/shared.bin'))
    const rt = createVehicleRuntime(makeDeps().deps)
    const requests: AbortSignal[] = []
    let available = false
    vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo, init?: RequestInit) => {
      const request = new Request(url, init)
      expect(request.url).toBe('https://assets.test/shared.bin')
      requests.push(request.signal)
      if (available) return new Response(new ArrayBuffer(36))
      return new Promise<Response>((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason)))
    }))
    try {
      const abandoned = Promise.all([1, 2, 3, 4].map(id => rt.loadGlb(id)))
      await vi.waitFor(() => expect(requests).toHaveLength(4))
      rt.dispose()
      available = true
      const next = rt.loadGlb(1)
      await expect(abandoned).resolves.toEqual([null, null, null, null])
      expect(requests.slice(0, 4).filter(signal => signal.aborted)).toHaveLength(4)
      await expect(next).resolves.toMatchObject({ template: { isGroup: true } })
      expect(rt.assetCounts()).toEqual({ active: 0, waiting: 0, draining: 0, templates: 1 })
    } finally { rt.dispose(); vi.unstubAllGlobals() }
  })
  it('使用真实 GLB 解码器解析同车型共享模板，外部 buffer 取自当前数据版本的模型目录', async () => {
    gltfMock.mode = 'real'
    provider.bytes.mockResolvedValue(triangleGlb('coords.bin'))
    provider.json.mockRejectedValue(new Error('optional metadata unavailable'))
    const fetchBuffer = vi.spyOn(provider, 'fetch').mockResolvedValue(new Response(new ArrayBuffer(36)))
    const { deps } = makeDeps()
    const rt = createVehicleRuntime(deps)
    try {
      const [a, b] = await Promise.all([rt.loadGlb(7), rt.loadGlb(7)])
      expect(a?.template.children.length).toBe(1)
      expect(a).toBe(b)
      expect(provider.bytes).toHaveBeenCalledTimes(1)
      expect(fetchBuffer.mock.calls[0][0]).toBe('https://assets.test/v/dataset/glb/7/coords.bin')
      expect(rt.assetCounts().templates).toBe(1)
      // 普通切场保留跨场有界 LRU 模板；仅 disposeCacheAll 全清并幂等释放一次。
      rt.dispose()
      expect(rt.assetCounts().templates).toBe(1)
      expect(deps.disposeObject3D).not.toHaveBeenCalledWith(a!.template)
      const hot = await rt.loadGlb(7)
      expect(hot).toBe(a)
      expect(provider.bytes).toHaveBeenCalledTimes(1)
      rt.disposeCacheAll()
      rt.disposeCacheAll()
      await Promise.resolve()
      expect(rt.assetCounts().templates).toBe(0)
      expect(deps.disposeObject3D).toHaveBeenCalledExactlyOnceWith(a!.template)
    } finally { fetchBuffer.mockRestore() }
  })
  it('外部车模 buffer 持续传输超过 120 秒仍保留请求，停止传输满 120 秒才撤销', async () => {
    vi.useFakeTimers()
    gltfMock.mode = 'real'
    provider.bytes.mockResolvedValue(triangleGlb('coords.bin'))
    const body = new TransformStream<Uint8Array, Uint8Array>()
    const writer = body.writable.getWriter()
    const fetch = vi.spyOn(provider, 'fetch').mockResolvedValue(new Response(body.readable))
    const { rt } = makeRuntime()
    try {
      const load = rt.applyGlbToggle(true)
      await vi.advanceTimersByTimeAsync(0)
      const signal = fetch.mock.calls[0][1]!.signal!
      for (let chunk = 0; chunk < 2; chunk++) {
        await vi.advanceTimersByTimeAsync(100_000)
        expect(signal.aborted).toBe(false)
        await writer.write(new Uint8Array(12))
        await vi.advanceTimersByTimeAsync(0)
      }
      await vi.advanceTimersByTimeAsync(119_999)
      expect(signal.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await load
      expect(signal.aborted).toBe(true)
      await expect(writer.closed).rejects.toMatchObject({ name: 'TimeoutError' })
    } finally { rt.dispose(); fetch.mockRestore(); vi.useRealTimers() }
  })

  it('换场撤销独占请求，前四个迟到后不派发旧场剩余车型', async () => {
    const { deps, data } = makeDeps()
    let gen = 1
    deps.sessionGen = () => gen
    data.vehicles = Array.from({ length: 9 }, (_, i) => ({
      ...data.vehicles[0], tank_id: i + 1, eid: i + 1,
    }))
    const rt = createVehicleRuntime(deps)
    rt.buildVehicles()
    let release!: (bytes: Uint8Array) => void
    const pending = new Promise<Uint8Array>((resolve) => { release = resolve })
    provider.bytes.mockReturnValue(pending)
    const a = rt.applyGlbToggle(true)
    await vi.waitFor(() => expect(provider.bytes).toHaveBeenCalledTimes(4))
    gen++
    rt.dispose()
    const firstSignal = provider.bytes.mock.calls[0][1]?.signal
    release(new Uint8Array(4))
    await a
    expect(provider.bytes).toHaveBeenCalledTimes(4)
    expect(firstSignal?.aborted).toBe(true)
  })
  it('GLB fetch reject：warn 含 tank_id 与原始错误，代理车保留（v.glb 不落库）', async () => {
    const { rt, v } = makeRuntime()
    provider.bytes.mockRejectedValue(new Error('404 model.glb'))
    await rt.applyGlbToggle(true)
    const warns = (console.warn as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]))
    expect(warns.some((w) => w.includes('[playback] 坦克 GLB 加载失败 tank_id=10001'))).toBe(true)
    const errArg = (console.warn as ReturnType<typeof vi.fn>).mock.calls
      .find((c) => String(c[0]).includes('tank_id=10001'))?.[1]
    expect(String(errArg)).toContain('404 model.glb')
    expect(v.glb).toBeUndefined()
    expect(v.glbParts).toBeUndefined()
    expect(v.meshHull.visible).toBe(true)
    expect(v.group.parent).toBe(rt.getVehicles()[0].group.parent)
    rt.dispose()
  })

  it('GLB 解码错误保留诊断和代理车', async () => {
    const { rt, v } = makeRuntime()
    provider.bytes.mockResolvedValue(new ArrayBuffer(8))
    await rt.applyGlbToggle(true)
    const warns = (console.warn as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]))
    expect(warns.some((w) => w.includes('tank_id=10001'))).toBe(true)
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('tank_id=10001'), expect.objectContaining({ message: 'stub parse failure' }))
    expect(v.glb).toBeUndefined()
    expect(v.meshHull.visible).toBe(true)
    rt.dispose()
  })

  it('失败不入缓存：同一 tank_id 再次切换会重试（资产补位后可恢复）', async () => {
    const { rt, v } = makeRuntime()
    provider.bytes.mockRejectedValueOnce(new Error('404'))
    await rt.applyGlbToggle(true)
    expect(provider.bytes).toHaveBeenCalledTimes(1)
    provider.bytes.mockResolvedValue(new ArrayBuffer(8))
    await rt.applyGlbToggle(false)
    await rt.applyGlbToggle(true)
    expect(provider.bytes).toHaveBeenCalledTimes(2)
    expect(v.glb).toBeUndefined()
    rt.dispose()
  })

  it('部位/枢轴链不全（sd 缺失）：warn "GLB 部位不全，保留代理车"，不落半装载 GLB', async () => {
    const { rt, v } = makeRuntime()
    gltfMock.mode = 'empty-scene'
    provider.bytes.mockResolvedValue(new ArrayBuffer(8))
    try {
      await rt.applyGlbToggle(true)
      const warns = (console.warn as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]))
      expect(warns.some((w) => w.includes('[playback] GLB 部位不全，保留代理车 tank_id=10001'))).toBe(true)
      expect(v.glb).toBeUndefined()
      expect(v.glbParts).toBeUndefined()
      expect(v.meshHull.visible).toBe(true)
    } finally {
      gltfMock.mode = 'error'
      rt.dispose()
    }
  })
})
