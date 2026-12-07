import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetAssetDiskCacheForTest,
  fetchWithAssetDiskCache,
  parseCacheableAssetTarget,
  setAssetCacheNamespace,
} from './assetDiskCache.ts'

class MemoryCache implements Cache {
  readonly store = new Map<string, Response>()
  quotaFail = false

  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    const key = typeof request === 'string' ? request : String(request)
    const found = this.store.get(key)
    return found ? found.clone() : undefined
  }
  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    if (this.quotaFail) {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    }
    const key = typeof request === 'string' ? request : String(request)
    this.store.set(key, response.clone())
  }
  async delete(request: RequestInfo | URL): Promise<boolean> {
    const key = typeof request === 'string' ? request : String(request)
    return this.store.delete(key)
  }
  async add(): Promise<void> { throw new Error('unused') }
  async addAll(): Promise<void> { throw new Error('unused') }
  async keys(): Promise<readonly Request[]> { return [] }
  async matchAll(): Promise<readonly Response[]> { return [] }
}

class MemoryCacheStorage implements CacheStorage {
  readonly buckets = new Map<string, MemoryCache>()
  async open(name: string): Promise<Cache> {
    let bucket = this.buckets.get(name)
    if (!bucket) { bucket = new MemoryCache(); this.buckets.set(name, bucket) }
    return bucket
  }
  async delete(name: string): Promise<boolean> { return this.buckets.delete(name) }
  async has(name: string): Promise<boolean> { return this.buckets.has(name) }
  async keys(): Promise<string[]> { return [...this.buckets.keys()] }
  async match(): Promise<Response | undefined> { return undefined }
}

const flush = () => new Promise((r) => setTimeout(r, 15))

describe('assetDiskCache (CacheStorage 大文件缓存)', () => {
  let storage: MemoryCacheStorage

  beforeEach(() => {
    __resetAssetDiskCacheForTest()
    storage = new MemoryCacheStorage()
    vi.stubGlobal('caches', storage)
  })

  afterEach(() => {
    __resetAssetDiskCacheForTest()
    vi.unstubAllGlobals()
  })

  it('仅匹配版本化大资产路径 (/v/<dataset>/...(.glb|.webp|.bin|.png))', () => {
    expect(parseCacheableAssetTarget('https://assets.wotbtools.com/v/11_9/map/holland/scenery.glb')).toEqual({
      cacheName: 'wotb-assets-v1:11_9',
      key: 'https://assets.wotbtools.com/v/11_9/map/holland/scenery.glb',
    })
    expect(parseCacheableAssetTarget('https://assets.wotbtools.com/v/11_9/map/holland/ground.webp')).not.toBeNull()
    expect(parseCacheableAssetTarget('https://assets.wotbtools.com/v/11_9/map/holland/terrain.u16.bin')).not.toBeNull()
    expect(parseCacheableAssetTarget('https://assets.wotbtools.com/v/11_9/map/holland/index.json')).toBeNull()
    expect(parseCacheableAssetTarget('https://assets.wotbtools.com/map/holland/scenery.glb')).toBeNull()
    expect(parseCacheableAssetTarget('/v/11_9/map/holland/scenery.glb')).toBeNull()
  })

  it('冷加载写入 CacheStorage，第二次同 URL 直接热命中零网络请求', async () => {
    const url = 'https://assets.wotbtools.com/v/11_9/map/holland/scenery.glb'
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4]), {
      status: 200,
      headers: { 'Content-Length': '4', 'X-File-Size': '4' },
    }))
    const first = await fetchWithAssetDiskCache(url, undefined, fetchImpl)
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]))
    await flush()
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    const second = await fetchWithAssetDiskCache(url, undefined, fetchImpl)
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]))
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('按 LRU 总字节预算自动淘汰最旧条目', async () => {
    const u1 = 'https://assets.wotbtools.com/v/11_9/map/a/scenery.glb'
    const u2 = 'https://assets.wotbtools.com/v/11_9/map/b/scenery.glb'
    const u3 = 'https://assets.wotbtools.com/v/11_9/map/c/scenery.glb'
    const makeResp = (b: number) => new Response(new Uint8Array(100).fill(b), {
      status: 200, headers: { 'Content-Length': '100' },
    })
    const fetchImpl = vi.fn(async (u: string) => makeResp(u === u1 ? 1 : u === u2 ? 2 : 3))

    await fetchWithAssetDiskCache(u1, undefined, fetchImpl, { maxBytes: 220, maxEntries: 10 })
    await flush()
    await fetchWithAssetDiskCache(u2, undefined, fetchImpl, { maxBytes: 220, maxEntries: 10 })
    await flush()
    // 触碰 u1 使其更新为最新使用，从而淘汰 u2
    await fetchWithAssetDiskCache(u1, undefined, fetchImpl, { maxBytes: 220, maxEntries: 10 })
    await flush()
    await fetchWithAssetDiskCache(u3, undefined, fetchImpl, { maxBytes: 220, maxEntries: 10 })
    await flush()

    const bucket = storage.buckets.get('wotb-assets-v1:11_9')!
    expect(bucket.store.has(u1)).toBe(true)
    expect(bucket.store.has(u3)).toBe(true)
    expect(bucket.store.has(u2)).toBe(false)
  })

  it('setAssetCacheNamespace 隔离不同版本摘要并清理陈旧桶', async () => {
    setAssetCacheNamespace('digest-v1')
    const url = 'https://assets.wotbtools.com/v/11_9/map/a/scenery.glb'
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([9]), { status: 200, headers: { 'Content-Length': '1' } }))
    await fetchWithAssetDiskCache(url, undefined, fetchImpl)
    await flush()
    expect(storage.buckets.has('wotb-assets-v1:11_9:digest-v1')).toBe(true)

    setAssetCacheNamespace('digest-v2')
    await flush()
    expect(storage.buckets.has('wotb-assets-v1:11_9:digest-v1')).toBe(false)
    await fetchWithAssetDiskCache(url, undefined, fetchImpl)
    await flush()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(storage.buckets.has('wotb-assets-v1:11_9:digest-v2')).toBe(true)
  })

  it('caches 不可用、SecurityError、QuotaExceededError 或 no-store 时静默降级不抛错', async () => {
    const url = 'https://assets.wotbtools.com/v/11_9/map/a/scenery.glb'
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([5]), { status: 200, headers: { 'Content-Length': '1' } }))

    // 1. QuotaExceededError
    const bucket = await storage.open('wotb-assets-v1:11_9') as MemoryCache
    bucket.quotaFail = true
    const r1 = await fetchWithAssetDiskCache(url, undefined, fetchImpl)
    expect(new Uint8Array(await r1.arrayBuffer())).toEqual(new Uint8Array([5]))
    await flush()

    // 2. no-store 跳过缓存
    bucket.quotaFail = false
    const noStoreFetch = vi.fn(async () => new Response(new Uint8Array([6]), {
      status: 200, headers: { 'Content-Length': '1', 'Cache-Control': 'no-store' },
    }))
    await fetchWithAssetDiskCache(url, undefined, noStoreFetch)
    await flush()
    expect(bucket.store.has(url)).toBe(false)

    // 3. caches getter 抛 SecurityError（如隐私模式）
    __resetAssetDiskCacheForTest()
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      get() { throw new DOMException('Denied', 'SecurityError') },
    })
    const r3 = await fetchWithAssetDiskCache(url, undefined, fetchImpl)
    expect(new Uint8Array(await r3.arrayBuffer())).toEqual(new Uint8Array([5]))
  })
})
