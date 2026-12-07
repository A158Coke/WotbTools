import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetAssetBaseForTests, ASSET_BASE_STORAGE } from './assetBase.ts'
import { assetProvider } from './assetProvider.ts'
import {
  __resetMap2dIndexForTest,
  __resetMapIndexForTest,
  clearOptionalAssetMissingCache,
  isKnownMissingOptionalAsset,
  loadMap2dIndex,
  loadMapIndex,
  markOptionalAssetMissing,
} from './replayMapAssets.ts'

describe('replayMapAssets 索引超时防永锁与 404 负缓存隔离', () => {
  beforeEach(() => {
    __resetMapIndexForTest()
    __resetMap2dIndexForTest()
    clearOptionalAssetMissingCache()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    __resetMapIndexForTest()
    __resetMap2dIndexForTest()
    __resetAssetBaseForTests()
  })

  it('loadMapIndex 挂起超时后清除缓存允许下一次重试成功，不永久锁死', async () => {
    vi.useFakeTimers()
    vi.spyOn(assetProvider, 'configured').mockReturnValue(true)
    const jsonSpy = vi.spyOn(assetProvider, 'json')
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce({ maps: { 7: { key: 'holland' } } })

    const first = loadMapIndex(undefined, 5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await first).toBeNull()
    expect(vi.getTimerCount()).toBe(0)

    const second = await loadMapIndex(undefined, 5_000)
    expect(second).toEqual({ maps: { 7: { key: 'holland' } } })
    expect(jsonSpy).toHaveBeenCalledTimes(2)
  })

  it('loadMap2dIndex 超时后清除缓存允许重试，且调用方 signal abort 时立即脱钩', async () => {
    vi.useFakeTimers()
    vi.spyOn(assetProvider, 'configured').mockReturnValue(true)
    vi.spyOn(assetProvider, 'json')
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce({ maps: { holland: { sha256: 'abc' } } })

    const ctrl = new AbortController()
    const abortedWait = loadMap2dIndex(ctrl.signal, 5_000)
    ctrl.abort()
    expect(await abortedWait).toBeNull()

    await vi.advanceTimersByTimeAsync(5_000)
    expect(vi.getTimerCount()).toBe(0)

    const retried = await loadMap2dIndex(undefined, 5_000)
    expect(retried).toEqual({ maps: { holland: { sha256: 'abc' } } })
  })

  it('可选资产 404 负缓存按 dataset/assetBase 作用域隔离', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
    })
    store.set(ASSET_BASE_STORAGE, 'https://assets.test/v/ds1')
    __resetAssetBaseForTests()
    markOptionalAssetMissing('decals:holland')
    expect(isKnownMissingOptionalAsset('decals:holland')).toBe(true)

    store.set(ASSET_BASE_STORAGE, 'https://assets.test/v/ds2')
    __resetAssetBaseForTests()
    expect(isKnownMissingOptionalAsset('decals:holland')).toBe(false)
  })

  it('assetProvider.bytes/json 在非 ok 时取消响应体并支持 timeoutMs', async () => {
    vi.useFakeTimers()
    const store = new Map<string, string>([[ASSET_BASE_STORAGE, 'https://assets.test/v/ds1']])
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
    })
    __resetAssetBaseForTests()

    let bodyCancelled = false
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
      cancel() { bodyCancelled = true },
    }), { status: 500 })))
    await expect(assetProvider.bytes('/map/holland/scenery.glb')).rejects.toThrow('HTTP 500')
    expect(bodyCancelled).toBe(true)

    vi.stubGlobal('fetch', vi.fn((_u: string, init?: RequestInit) => new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(init.signal?.reason ?? new DOMException('LOAD_TIMEOUT', 'TimeoutError')), { once: true })
    })))
    const timed = assetProvider.json('/index.json', { timeoutMs: 3_000 })
    const settled = expect(timed).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(3_000)
    await settled
    expect(vi.getTimerCount()).toBe(0)
  })
})
