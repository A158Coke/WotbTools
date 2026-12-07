import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __flushAssetDiskCacheForTest,
  __resetAssetDiskCacheForTest,
  fetchWithAssetDiskCache,
  parseCacheableAssetTarget,
  setAssetCacheNamespace,
} from './assetDiskCache.ts'

const META_KEY = 'https://__wotb_asset_cache_meta__.invalid/index.json'

class MemoryCache implements Cache {
  readonly store = new Map<string, Response>()
  quotaFail = false
  onPut?: (key: string) => Promise<void> | void
  putCount = 0

  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    const key = typeof request === 'string' ? request : String(request)
    const found = this.store.get(key)
    return found ? found.clone() : undefined
  }
  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    const key = typeof request === 'string' ? request : String(request)
    if (key !== META_KEY) {
      this.putCount++
      if (this.onPut) await this.onPut(key)
    }
    if (this.quotaFail) {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    }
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

  it('barrier 控制的双并发 60% 预算写入串行结算，落盘后不突破字节与条目上限', async () => {
    const u1 = 'https://assets.wotbtools.com/v/11_9/map/a/scenery.glb'
    const u2 = 'https://assets.wotbtools.com/v/11_9/map/b/scenery.glb'
    const bucket = await storage.open('wotb-assets-v1:11_9') as MemoryCache

    let firstPutEntered!: () => void
    const firstPutArrived = new Promise<void>((r) => { firstPutEntered = r })
    let releaseFirstPut!: () => void
    const firstPutBarrier = new Promise<void>((r) => { releaseFirstPut = r })
    let blockedFirst = false
    bucket.onPut = async (key) => {
      if (!blockedFirst && key === u1) {
        blockedFirst = true
        firstPutEntered()
        await firstPutBarrier
      }
    }

    const fetchImpl = vi.fn(async (u: string) => new Response(
      new Uint8Array(60).fill(u === u1 ? 1 : 2),
      { status: 200, headers: { 'Content-Length': '60' } },
    ))

    const [r1, r2] = await Promise.all([
      fetchWithAssetDiskCache(u1, undefined, fetchImpl, { maxBytes: 100, maxEntries: 10 }),
      fetchWithAssetDiskCache(u2, undefined, fetchImpl, { maxBytes: 100, maxEntries: 10 }),
    ])
    expect((await r1.arrayBuffer()).byteLength).toBe(60)
    expect((await r2.arrayBuffer()).byteLength).toBe(60)

    await firstPutArrived
    await flush()
    // 队列串行：在第一条 put 完成前，第二条不得绕过预算提前进入 cache.put
    expect(bucket.putCount).toBe(1)

    releaseFirstPut()
    await __flushAssetDiskCacheForTest()

    const dataKeys = [...bucket.store.keys()].filter((k) => k !== META_KEY)
    let totalStoredBytes = 0
    for (const k of dataKeys) {
      totalStoredBytes += (await bucket.store.get(k)!.clone().arrayBuffer()).byteLength
    }
    expect(dataKeys).toEqual([u2])
    expect(totalStoredBytes).toBeLessThanOrEqual(100)
    expect(totalStoredBytes).toBe(60)
  })

  it('barrier 控制的双并发写入在 maxEntries=1 时严格保持条目上限', async () => {
    const u1 = 'https://assets.wotbtools.com/v/11_9/map/a/ground.webp'
    const u2 = 'https://assets.wotbtools.com/v/11_9/map/b/ground.webp'
    const bucket = await storage.open('wotb-assets-v1:11_9') as MemoryCache

    let firstEntered!: () => void
    const entered = new Promise<void>((r) => { firstEntered = r })
    let release!: () => void
    const barrier = new Promise<void>((r) => { release = r })
    let held = false
    bucket.onPut = async (key) => {
      if (!held && key === u1) {
        held = true
        firstEntered()
        await barrier
      }
    }

    const fetchImpl = vi.fn(async () => new Response(new Uint8Array(10), {
      status: 200, headers: { 'Content-Length': '10' },
    }))
    await Promise.all([
      fetchWithAssetDiskCache(u1, undefined, fetchImpl, { maxBytes: 1000, maxEntries: 1 }),
      fetchWithAssetDiskCache(u2, undefined, fetchImpl, { maxBytes: 1000, maxEntries: 1 }),
    ])
    await entered
    await flush()
    expect(bucket.putCount).toBe(1)
    release()
    await __flushAssetDiskCacheForTest()

    const dataKeys = [...bucket.store.keys()].filter((k) => k !== META_KEY)
    expect(dataKeys).toEqual([u2])
  })

  it('无长度大对象按有上限实际字节计数：超预算取消跳过，预算内按真实体积淘汰', async () => {
    const uSmall = 'https://assets.wotbtools.com/v/11_9/map/s/small.bin'
    const uHuge = 'https://assets.wotbtools.com/v/11_9/map/h/huge.glb'
    const uMed1 = 'https://assets.wotbtools.com/v/11_9/map/m1/mesh.glb'
    const uMed2 = 'https://assets.wotbtools.com/v/11_9/map/m2/mesh.glb'
    const uCapped = 'https://assets.wotbtools.com/v/11_9/map/cap/stream.glb'

    const fetchSmall = vi.fn(async () => new Response(new Uint8Array(60).fill(1), {
      status: 200, headers: { 'Content-Length': '60' },
    }))
    await fetchWithAssetDiskCache(uSmall, undefined, fetchSmall, { maxBytes: 200, maxEntries: 10 })
    await __flushAssetDiskCacheForTest()

    // 1. 缺失 Content-Length/X-File-Size 且实际体积 300 > maxBytes(200)：跳过写入且保留已有条目
    const fetchHuge = vi.fn(async () => new Response(new Uint8Array(300).fill(9), { status: 200 }))
    const hugeResp = await fetchWithAssetDiskCache(uHuge, undefined, fetchHuge, { maxBytes: 200, maxEntries: 10 })
    expect((await hugeResp.arrayBuffer()).byteLength).toBe(300)
    await __flushAssetDiskCacheForTest()

    const bucket = storage.buckets.get('wotb-assets-v1:11_9')!
    expect(bucket.store.has(uHuge)).toBe(false)
    expect(bucket.store.has(uSmall)).toBe(true)

    // 2. 缺失长度但在预算内的两个 150B 对象：按实际字节 150 计入（绝不低估），先后淘汰旧条目
    const fetchMed1 = vi.fn(async () => new Response(new Uint8Array(150).fill(2), { status: 200 }))
    const fetchMed2 = vi.fn(async () => new Response(new Uint8Array(150).fill(3), { status: 200 }))
    await fetchWithAssetDiskCache(uMed1, undefined, fetchMed1, { maxBytes: 200, maxEntries: 10 })
    await __flushAssetDiskCacheForTest()
    expect(bucket.store.has(uSmall)).toBe(false)
    expect(bucket.store.has(uMed1)).toBe(true)

    await fetchWithAssetDiskCache(uMed2, undefined, fetchMed2, { maxBytes: 200, maxEntries: 10 })
    await __flushAssetDiskCacheForTest()
    const dataKeys = [...bucket.store.keys()].filter((k) => k !== META_KEY)
    expect(dataKeys).toEqual([uMed2])
    let totalStoredBytes = 0
    for (const k of dataKeys) {
      totalStoredBytes += (await bucket.store.get(k)!.clone().arrayBuffer()).byteLength
    }
    expect(totalStoredBytes).toBe(150)

    // 3. 流式无长度对象超过单条测量上限（maxUnknownBytes）时立即 cancel 缓存侧流并停止拉取，不阻塞原响应且不落盘
    let cloneCancelled = false
    let clonePulled = 0
    const makeStreamResp = (track: boolean) => new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        if (track) clonePulled++
        const seq = track ? clonePulled : 1
        if (track && clonePulled > 10) { controller.close(); return }
        if (!track) {
          controller.enqueue(new Uint8Array(400).fill(7))
          controller.close()
          return
        }
        controller.enqueue(new Uint8Array(40).fill(seq))
      },
      cancel() { if (track) cloneCancelled = true },
    }), { status: 200 })
    const fetchStream = vi.fn(async () => {
      const resp = makeStreamResp(false)
      resp.clone = () => makeStreamResp(true)
      return resp
    })
    const streamResp = await fetchWithAssetDiskCache(
      uCapped, undefined, fetchStream, { maxBytes: 1000, maxEntries: 10, maxUnknownBytes: 100 },
    )
    expect((await streamResp.arrayBuffer()).byteLength).toBe(400)
    await __flushAssetDiskCacheForTest()
    expect(cloneCancelled).toBe(true)
    expect(clonePulled).toBeLessThanOrEqual(4)
    expect(bucket.store.has(uCapped)).toBe(false)
  })
})
