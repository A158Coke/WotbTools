// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import * as THREE from 'three'

const mocks = vi.hoisted(() => ({
  base: 'http://assets',
  json: vi.fn<(p: string, init?: RequestInit) => Promise<unknown>>(async (p: string) =>
    (p === '/tread/textures.json' ? {} : { width: 0.9, space: 1, texture: '/tread/tex.png' })),
  fetch: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  decode: vi.fn<(resp: Response, url: string, opts?: { flipY?: boolean; signal?: AbortSignal }) => Promise<THREE.Texture>>(),
  closeImage: vi.fn(),
}))

vi.mock('../assetProvider.js', () => ({
  assetProvider: {
    json: (...args: [string, RequestInit?]) => mocks.json(...args),
    fetch: (...args: [string, RequestInit?]) => mocks.fetch(...args),
    url: (p: string) => mocks.base + p,
  },
}))

vi.mock('../textureDecode.js', () => ({
  decodeTextureFromResponse: (...args: [Response, string, { flipY?: boolean; signal?: AbortSignal }?]) => mocks.decode(...args),
  closeDecodedImage: (img: unknown) => mocks.closeImage(img),
}))

import { __resetTreadParamCacheForTest, createTreadRuntime } from './treadRuntime.js'
import type { TreadRuntimeDeps } from './treadRuntime.js'
import { createTrailState } from '../treadMarks.js'
import type { RuntimeVehicle } from './vehicleRuntime.js'

function makeVehicle(eid: number): RuntimeVehicle {
  return {
    def: { eid, account_id: eid, tank_id: 10001 + eid, team: 1, death_t: null },
    group: new THREE.Group(),
    trail: { L: createTrailState(), R: createTrailState(), builtT: -Infinity },
    tread: null,
    treadMesh: null,
  } as never as RuntimeVehicle
}

function makeRuntime(vehicles: RuntimeVehicle[], opts: { treadOn?: boolean; anisotropy?: number; assetSignal?: () => AbortSignal | undefined } = {}) {
  const scene = new THREE.Scene()
  let t = 0
  const deps: TreadRuntimeDeps = {
    store: { treadOn: opts.treadOn ?? true },
    assetSignal: opts.assetSignal,
    quality: () => ({ treadMarks: true, anisotropy: opts.anisotropy ?? 1 }),
    getScene: () => scene,
    destroyed: () => false,
    invalidate: vi.fn(),
    getT: () => t,
    getStart: () => 0,
    getData: () => ({}),
    getVehicles: () => vehicles,
    vehicles: {
      posAt: (_v, tt, out) => out.set(tt * 2, 0, 0),
      yawAt: () => 0,
    },
    visibleAt: () => true,
    heightAt: () => 0,
    heightFieldReady: () => false,
  }
  const rt = createTreadRuntime(deps)
  return {
    rt, scene, deps,
    setT: (v: number) => { t = v },
    setTreadOn: (v: boolean) => { deps.store.treadOn = v },
  }
}

const flushAttach = () => new Promise((r) => setTimeout(r, 0))

it('keeps the post-teleport anchor identical at an exact checkpoint boundary', async () => {
  const run = async (times: number[]) => {
    const vehicle = makeVehicle(1)
    const { rt, setT, deps } = makeRuntime([vehicle])
    deps.vehicles.posAt = (_v, t, out) => out.set(3 * t + (t >= 5 ? 5 : 0), 0, 0)
    rt.attachVehicle(vehicle)
    await flushAttach()
    for (const t of times) {
      setT(t)
      rt.updateTrails()
    }
    const geo = vehicle.treadMesh!.geometry
    const state = vehicle.trail!
    const colors = geo.getAttribute('color').array
    const positions = geo.getAttribute('position').array
    const active = []
    for (let i = 0; i < colors.length; i += 4) {
      if (colors[i + 3] > 0) active.push([colors[i + 3], ...positions.slice(i / 4 * 3, i / 4 * 3 + 3)])
    }
    rt.dispose()
    return { state, active }
  }
  const reference = await run([6])
  expect(reference.active.length).toBeGreaterThan(0)
  expect(await run([12, 6])).toEqual(reference)
  expect(await run([4.9, 5, 5, 6])).toEqual(reference)
})

it('restores visible stamp buffers after ring wrap, visibility gaps and a start time correction', async () => {
  const vehicle = makeVehicle(1)
  const { rt, setT, deps } = makeRuntime([vehicle])
  const position = vi.fn<typeof deps.vehicles.posAt>((_v, t, out) => out.set(t * 3, 0, 2 * Math.sin(t)))
  deps.vehicles.posAt = position
  deps.vehicles.yawAt = (_v, t) => t / 2
  deps.visibleAt = (_v, t) => t < 17 || t >= 19
  rt.attachVehicle(vehicle)
  await flushAttach()
  const sample = (t: number) => {
    setT(t)
    rt.updateTrails()
    const geo = vehicle.treadMesh!.geometry
    const colors = geo.getAttribute('color').array
    const points = geo.getAttribute('position').array
    const visible = []
    for (let i = 0; i < colors.length; i += 4) {
      if (colors[i + 3] > 0) visible.push([i, colors[i + 3], ...points.slice(i / 4 * 3, i / 4 * 3 + 3)])
    }
    return visible
  }
  const baseline = sample(27.5)
  expect(baseline.length).toBeGreaterThan(0)
  sample(42.5)
  position.mockClear()
  expect(sample(27.5)).toEqual(baseline)
  expect(position.mock.calls.length).toBeLessThan(150)
  sample(92)
  expect(sample(27.5)).toEqual(baseline)
  deps.getStart = () => 27
  expect(sample(27.5).length).toBeLessThan(baseline.length)
  rt.dispose()
})

beforeEach(() => {
  __resetTreadParamCacheForTest()
  mocks.base = 'http://assets'
  mocks.json.mockReset().mockImplementation(async (p: string) =>
    (p === '/tread/textures.json' ? {} : { width: 0.9, space: 1, texture: '/tread/tex.png' }))
  mocks.fetch.mockReset().mockResolvedValue({ ok: true, status: 200, body: { cancel: vi.fn(async () => {}) } } as unknown as Response)
  mocks.decode.mockReset().mockImplementation(async () => new THREE.Texture())
  mocks.closeImage.mockReset()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('createTreadRuntime（行为）', () => {
  it('游标泵：treadOn 期间 updateTrails 喂样推进路径态并写出印记 Buffer（drawRange 展开）', async () => {
    const v = makeVehicle(1)
    const { rt, setT } = makeRuntime([v])
    rt.attachVehicle(v)
    await flushAttach()
    expect(v.tread).toBeTruthy()
    expect(v.treadMesh).toBeTruthy()
    setT(1)
    rt.updateTrails()
    expect(v.trail!.builtT).toBeGreaterThan(0)
    expect(v.trail!.L.total + v.trail!.R.total).toBeGreaterThan(0)
    expect(v.treadMesh!.geometry.drawRange.count).toBeGreaterThan(0)
    expect(v.treadMesh!.visible).toBe(true)
    rt.dispose()
  })

  it('关断（暂停态立即生效）：mesh.visible=false 且路径态复位（不只回退 builtT）', async () => {
    const v = makeVehicle(1)
    const { rt, setT, setTreadOn } = makeRuntime([v])
    rt.attachVehicle(v)
    await flushAttach()
    setT(1)
    rt.updateTrails()
    expect(v.trail!.L.total).toBeGreaterThan(0)
    setTreadOn(false)
    rt.updateTrails()
    expect(v.treadMesh!.visible).toBe(false)
    expect(v.trail!.builtT).toBe(-Infinity)
    rt.dispose()
  })

  it('关断重开：从 START 全量重建（与全新会话同值，不追加到旧末端）', async () => {
    const v = makeVehicle(1)
    const { rt, setT, setTreadOn } = makeRuntime([v])
    rt.attachVehicle(v)
    await flushAttach()
    setT(1)
    rt.updateTrails()
    expect(v.trail!.L.total).toBeGreaterThan(0)
    setTreadOn(false)
    rt.updateTrails()
    setTreadOn(true)
    setT(2)
    rt.updateTrails()
    const vFresh = makeVehicle(1)
    const { rt: rtFresh, setT: setTFresh } = makeRuntime([vFresh])
    rtFresh.attachVehicle(vFresh)
    await flushAttach()
    setTFresh(2)
    rtFresh.updateTrails()
    expect(v.trail!.L.total).toBe(vFresh.trail!.L.total)
    expect(v.trail!.R.total).toBe(vFresh.trail!.R.total)
    expect(v.treadMesh!.visible).toBe(true)
    rt.dispose()
    rtFresh.dispose()
  })

  it('teardown：逐车 treadMesh 几何/材质释放、贴图缓存逐张 dispose、路径态置空', async () => {
    const v1 = makeVehicle(1)
    const v2 = makeVehicle(2)
    const { rt, scene } = makeRuntime([v1, v2])
    rt.attachVehicle(v1)
    rt.attachVehicle(v2)
    await flushAttach()
    expect(v1.treadMesh).toBeTruthy()
    expect(v2.treadMesh).toBeTruthy()
    expect(scene.children.length).toBe(2)
    const geoDispose = vi.spyOn(v1.treadMesh!.geometry, 'dispose')
    const matDispose = vi.spyOn(v1.treadMesh!.material as THREE.Material, 'dispose')
    const texDispose = vi.spyOn(THREE.Texture.prototype, 'dispose')
    rt.dispose()
    expect(geoDispose).toHaveBeenCalledTimes(1)
    expect(matDispose).toHaveBeenCalledTimes(1)
    expect(texDispose).toHaveBeenCalled()
    expect(scene.children.length).toBe(0)
    expect(v1.treadMesh).toBeNull()
    expect(v1.tread).toBeNull()
    expect(v1.trail).toBeNull()
    expect(v2.tread).toBeNull()
    expect(mocks.closeImage).toHaveBeenCalled()
  })

  it('纹理通过 assetProvider.fetch + decodeTextureFromResponse 加载并保持贴图属性一致；非 2xx 时 cancel body 且不显示白块', async () => {
    const v = makeVehicle(1)
    const { rt } = makeRuntime([v], { anisotropy: 4 })
    rt.attachVehicle(v)
    await flushAttach()
    const mat = v.treadMesh!.material as THREE.MeshBasicMaterial
    expect(mocks.fetch).toHaveBeenCalledWith('http://assets/tread/tex.png', expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(mocks.decode).toHaveBeenCalledWith(expect.anything(), 'http://assets/tread/tex.png', expect.objectContaining({ flipY: true, signal: expect.any(AbortSignal) }))
    expect(mat.map).toBeTruthy()
    expect(mat.map!.wrapS).toBe(THREE.ClampToEdgeWrapping)
    expect(mat.map!.wrapT).toBe(THREE.ClampToEdgeWrapping)
    expect(mat.map!.colorSpace).toBe(THREE.SRGBColorSpace)
    expect(mat.map!.anisotropy).toBe(4)
    rt.dispose()

    const cancel = vi.fn(async () => {})
    mocks.fetch.mockResolvedValueOnce({ ok: false, status: 404, body: { cancel } } as unknown as Response)
    const vBad = makeVehicle(2)
    const { rt: rtBad } = makeRuntime([vBad])
    rtBad.attachVehicle(vBad)
    await flushAttach()
    expect(cancel).toHaveBeenCalledOnce()
    expect((vBad.treadMesh!.material as THREE.MeshBasicMaterial).map).toBeNull()
    expect(vBad.treadMesh!.visible).toBe(false)
    rtBad.dispose()
  })

  it('treadMeta 失败时清除缓存允许重试；静态履带参数跨场复用且按资产 URL 隔离', async () => {
    // Promise.all 先调 param 再调 meta：安排第 2 次为 meta 失败
    mocks.json.mockReset()
      .mockImplementationOnce(async () => ({ width: 0.9, space: 1, texture: '/tread/tex.png' }))
      .mockRejectedValueOnce(new Error('HTTP 503'))
      .mockImplementation(async (p: string) =>
        (p === '/tread/textures.json'
          ? { textures: { 'tex.png': { scale: 2.5 } } }
          : { width: 0.9, space: 1, texture: '/tread/tex.png' }))

    const v1 = makeVehicle(1)
    const v2 = makeVehicle(2)
    const { rt } = makeRuntime([v1, v2])
    rt.attachVehicle(v1)
    await flushAttach()
    expect(v1.tread?.texScale).toBe(1)

    rt.attachVehicle(v2)
    await flushAttach()
    expect(v2.tread?.texScale).toBe(2.5)
    rt.dispose()

    // 下一场同版本同 tank_id 复用只读履带参数，不再请求 /tread/10002.json
    const beforeCalls = mocks.json.mock.calls.filter(([p]) => p === '/tread/10002.json').length
    const vNext = makeVehicle(1)
    const { rt: rtNext } = makeRuntime([vNext])
    rtNext.attachVehicle(vNext)
    await flushAttach()
    expect(mocks.json.mock.calls.filter(([p]) => p === '/tread/10002.json').length).toBe(beforeCalls)
    rtNext.dispose()

    // 切换版本 URL 前缀后按 key 隔离重新请求
    mocks.base = 'http://assets/v/2'
    const vOtherVer = makeVehicle(1)
    const { rt: rtOther } = makeRuntime([vOtherVer])
    rtOther.attachVehicle(vOtherVer)
    await flushAttach()
    expect(mocks.json.mock.calls.filter(([p]) => p === '/tread/10002.json').length).toBe(beforeCalls + 1)
    rtOther.dispose()
  })

  it('切场 dispose 中止在途纹理请求，且解码迟到时立即释放贴图与位图不泄漏', async () => {
    let finishDecode!: (tex: THREE.Texture) => void
    const lateTex = new THREE.Texture({ close: vi.fn() })
    const lateDispose = vi.spyOn(lateTex, 'dispose')
    mocks.decode.mockImplementationOnce(() => new Promise<THREE.Texture>(r => { finishDecode = r }))

    const v = makeVehicle(1)
    const { rt } = makeRuntime([v])
    rt.attachVehicle(v)
    await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce())
    const fetchSignal = mocks.fetch.mock.calls[0][1]?.signal
    expect(fetchSignal?.aborted).toBe(false)

    rt.dispose()
    expect(fetchSignal?.aborted).toBe(true)

    finishDecode(lateTex)
    await flushAttach()
    expect(lateDispose).toHaveBeenCalledOnce()
    expect(mocks.closeImage).toHaveBeenCalledWith(lateTex.image)
  })
})
