import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __flushAssetDiskCacheForTest,
  __resetAssetDiskCacheForTest,
  fetchWithAssetDiskCache,
  parseCacheableAssetTarget,
  setAssetCacheNamespace,
} from './assetDiskCache.ts'

const META_KEY = 'https://__wotb_asset_cache_meta__.invalid/index.json'

function cacheKey(request: RequestInfo | URL): string {
  if (typeof request === 'string') return request
  if (request instanceof URL) return request.href
  return request.url
}

class MemoryCache implements Cache {
  readonly store = new Map<string, Response>()
  quotaFail = false
  keysFail = false
  deleteFailKeys = new Set<string>()
  onPut?: (key: string) => Promise<void> | void
  putCount = 0

  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    const key = cacheKey(request)
    const found = this.store.get(key)
    return found ? found.clone() : undefined
  }
  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    const key = cacheKey(request)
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
    const key = cacheKey(request)
    if (this.deleteFailKeys.has(key)) return false
    return this.store.delete(key)
  }
  async add(): Promise<void> { throw new Error('unused') }
  async addAll(): Promise<void> { throw new Error('unused') }
  async keys(): Promise<readonly Request[]> {
    if (this.keysFail) throw new DOMException('Keys unavailable', 'InvalidStateError')
    return [...this.store.keys()].map((k) => new Request(k))
  }
  async matchAll(): Promise<readonly Response[]> { return [] }
}

async function measureStoredAssetBytes(bucket: MemoryCache): Promise<{ keys: string[]; totalBytes: number }> {
  const keys = [...bucket.store.keys()].filter((k) => k !== META_KEY)
  let totalBytes = 0
  for (const k of keys) {
    totalBytes += (await bucket.store.get(k)!.clone().arrayBuffer()).byteLength
  }
  return { keys, totalBytes }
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

class MemoryLockManager {
  private readonly queues = new Map<string, Promise<void>>()

  async request<T>(
    name: string,
    _options: { mode?: 'exclusive' | 'shared' } | undefined,
    callback: () => Promise<T> | T,
  ): Promise<T> {
    const prev = this.queues.get(name) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const tail = prev.catch(() => {}).then(() => gate)
    this.queues.set(name, tail)
    await prev.catch(() => {})
    try {
      return await callback()
    } finally {
      release()
      if (this.queues.get(name) === tail) this.queues.delete(name)
    }
  }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

const flush = () => new Promise((r) => setTimeout(r, 15))

describe('assetDiskCache (CacheStorage 大文件缓存)', () => {
  let storage: MemoryCacheStorage
  let locks: MemoryLockManager

  beforeEach(() => {
    __resetAssetDiskCacheForTest()
    storage = new MemoryCacheStorage()
    locks = new MemoryLockManager()
    vi.stubGlobal('caches', storage)
    vi.stubGlobal('navigator', { locks })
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

  it('旧 URL 预热后同 ID 的 Web 发布仍需独立下载，故障不能复用旧字节', async () => {
    const old = 'https://assets.wotbtools.com/v/preview/map/a/scenery.glb'
    const web = old.replace('/v/', '/web/g1/v/')
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('old', { headers: { 'Content-Length': '3' } }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response('new', { headers: { 'Content-Length': '3' } }))
    const read = (url: string) => fetchWithAssetDiskCache(url, undefined, fetchImpl)
    expect(await (await read(old)).text()).toBe('old')
    await flush()
    expect((await read(web)).status).toBe(503)
    expect(await (await read(web)).text()).toBe('new')
    await flush()
    expect(await (await read(old)).text()).toBe('old')
    expect(await (await read(web)).text()).toBe('new')
    expect(fetchImpl).toHaveBeenCalledTimes(3)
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

  it('setAssetCacheNamespace 隔离不同版本摘要并清理陈旧桶（含生产 sha256:<64 hex> 格式）', async () => {
    const digestV1 = 'sha256:9198d0ca1561a85d7fd58f02896f6b0ec6121063f03b8044fb6a38006ce7e197'
    const digestV2 = 'sha256:4944aea49fff06a2dc87191b8956e0bc39e78993ee97665f1c67e5927a9e5718'
    const bucketV1 = 'wotb-assets-v1:11.21.0:sha256-9198d0ca1561a85d7fd58f02896f6b0ec6121063f03b8044fb6a38006ce7e197'
    const bucketV2 = 'wotb-assets-v1:11.21.0:sha256-4944aea49fff06a2dc87191b8956e0bc39e78993ee97665f1c67e5927a9e5718'

    setAssetCacheNamespace(digestV1)
    const url = 'https://assets.wotbtools.com/v/11.21.0/map/a/scenery.glb'
    expect(parseCacheableAssetTarget(url)).toEqual({ cacheName: bucketV1, key: url })

    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([9]), { status: 200, headers: { 'Content-Length': '1' } }))
    await fetchWithAssetDiskCache(url, undefined, fetchImpl)
    await __flushAssetDiskCacheForTest()
    expect(storage.buckets.has(bucketV1)).toBe(true)

    setAssetCacheNamespace(digestV2)
    await flush()
    expect(storage.buckets.has(bucketV1)).toBe(false)
    await fetchWithAssetDiskCache(url, undefined, fetchImpl)
    await __flushAssetDiskCacheForTest()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(storage.buckets.has(bucketV2)).toBe(true)

    // 非法输入（空白/路径分隔/多冒号）仍回退为无命名空间
    setAssetCacheNamespace('bad/ns:extra:colon')
    expect(parseCacheableAssetTarget(url)).toEqual({ cacheName: 'wotb-assets-v1:11.21.0', key: url })
  })

  it('连续切换命名空间时，已过期的旧清理任务作废，不误删新命名空间的现有缓存桶', async () => {
    const digestDefault = 'sha256:4944aea49fff06a2dc87191b8956e0bc39e78993ee97665f1c67e5927a9e5718'
    const digestSelected = 'sha256:dc4a5a7e96d5178356148d504722e15b6fbe7c4d882d25f7101e2e8b2e96fc76'
    const selectedBucket = 'wotb-assets-v1:11.4.0.138-r5:sha256-dc4a5a7e96d5178356148d504722e15b6fbe7c4d882d25f7101e2e8b2e96fc76'
    const staleBucket = 'wotb-assets-v1:11.21.0:sha256-9198d0ca1561a85d7fd58f02896f6b0ec6121063f03b8044fb6a38006ce7e197'
    await storage.open(selectedBucket)
    await storage.open(staleBucket)

    let releaseFirstKeys!: (names: string[]) => void
    let keysCall = 0
    const origKeys = storage.keys.bind(storage)
    storage.keys = async () => {
      keysCall++
      if (keysCall === 1) {
        return new Promise<string[]>((resolve) => { releaseFirstKeys = resolve })
      }
      return origKeys()
    }

    setAssetCacheNamespace(digestDefault)
    setAssetCacheNamespace(digestSelected)
    // 放行第一次已被取代的 default 清理任务
    releaseFirstKeys([selectedBucket, staleBucket])
    await flush()

    expect(storage.buckets.has(selectedBucket)).toBe(true)
    expect(storage.buckets.has(staleBucket)).toBe(false)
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

  it.each([true, false])('写盘阻塞时限制缓存响应副本并在写完后恢复（声明长度=%s）', async (knownLength) => {
    const bucket = await storage.open('wotb-assets-v1:11_9') as MemoryCache
    const entered = deferred()
    const barrier = deferred()
    bucket.onPut = () => { entered.resolve(); return barrier.promise }
    const cloneForCache = vi.fn(() => new Response(new Uint8Array([7])))
    const fetchImpl = vi.fn(async () => {
      const response = new Response(new Uint8Array([7]), {
        headers: knownLength ? { 'Content-Length': '1' } : undefined,
      })
      response.clone = cloneForCache
      return response
    })
    const url = (i: number) => 'https://assets.wotbtools.com/v/11_9/map/' + i + '/scenery.glb'
    const load = async (i: number) => {
      const result = await fetchWithAssetDiskCache(url(i), undefined, fetchImpl)
      expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([7]))
    }

    await load(0)
    await entered.promise
    try {
      for (let i = 1; i < 10; i++) await load(i)
      expect(cloneForCache).toHaveBeenCalledTimes(4)
    } finally {
      barrier.resolve()
      await __flushAssetDiskCacheForTest()
    }
    expect(bucket.store.has(url(3))).toBe(true)
    expect(bucket.store.has(url(9))).toBe(false)
    await load(9)
    await __flushAssetDiskCacheForTest()
    expect(bucket.store.has(url(9))).toBe(true)
  })

  it.each<[string, Record<string, string>]>([
    ['仅有 Content-Length', { 'Content-Length': '1' }],
    ['压缩响应', { 'Content-Length': '1', 'Content-Encoding': 'gzip' }],
    ['文件大小偏小', { 'X-File-Size': '1', 'Content-Length': '4' }],
  ])('写盘阻塞且声明小于正文时，在等锁前放弃超额副本并归还额度（%s）', async (_, headers) => {
    const bucket = await storage.open('wotb-assets-v1:11_9') as MemoryCache
    const entered = deferred()
    const barrier = deferred()
    bucket.onPut = () => { entered.resolve(); return barrier.promise }
    const base = 'https://assets.wotbtools.com/v/11_9/map/'
    const loadSmall = (i: number) => fetchWithAssetDiskCache(base + i + '.bin', undefined,
      async () => new Response(new Uint8Array([i]), { headers: { 'Content-Length': '1' } }))
    const oversized = base + 'oversized.glb'
    await loadSmall(0)
    await entered.promise
    try {
      const original = new Response(new Uint8Array([1, 2, 3, 4]), { headers })
      const result = await fetchWithAssetDiskCache(oversized, undefined, async () => original, { maxUnknownBytes: 2 })
      expect(result).toBe(original)
      expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]))
      // The blocked write owns one slot. All three remaining slots must be available now.
      for (let i = 1; i <= 3; i++) await loadSmall(i)
    } finally {
      barrier.resolve()
      await __flushAssetDiskCacheForTest()
    }
    expect(bucket.store.has(oversized)).toBe(false)
    expect(bucket.store.has(base + '3.bin')).toBe(true)
  })

  it('缓存压缩响应时按实际解码长度记录并回读，保留网络响应头', async () => {
    const url = 'https://assets.wotbtools.com/v/11_9/map/compressed.glb'
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4]), {
      headers: { 'Content-Encoding': 'gzip', 'Content-Length': '2', ETag: '"asset"' },
    }))
    const first = await fetchWithAssetDiskCache(url, undefined, fetchImpl, { maxUnknownBytes: 4 })
    expect(first.headers.get('Content-Encoding')).toBe('gzip')
    expect(first.headers.get('Content-Length')).toBe('2')
    await __flushAssetDiskCacheForTest()
    const hit = await fetchWithAssetDiskCache(url, undefined, fetchImpl)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(new Uint8Array(await hit.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]))
    expect(hit.headers.get('Content-Encoding')).toBeNull()
    expect(hit.headers.get('Content-Length')).toBe('4')
    expect(hit.headers.get('X-File-Size')).toBe('4')
    expect(hit.headers.get('ETag')).toBe('"asset"')
    await __flushAssetDiskCacheForTest()
  })

  it('待写声明字节耗尽时跳过响应克隆，归还额度后可以缓存', async () => {
    const bucket = await storage.open('wotb-assets-v1:11_9') as MemoryCache
    const entered = deferred()
    const barrier = deferred()
    bucket.onPut = () => { entered.resolve(); return barrier.promise }
    const size = 40 * 1024 * 1024
    const makeResponse = () => new Response(new Uint8Array([1]), {
      headers: { 'Content-Length': String(size) },
    })
    const cloneForCache = vi.fn(makeResponse)
    const fetchImpl = vi.fn(async () => {
      const response = makeResponse()
      response.clone = cloneForCache
      return response
    })
    const first = 'https://assets.wotbtools.com/v/11_9/map/a/scenery.glb'
    const second = 'https://assets.wotbtools.com/v/11_9/map/b/scenery.glb'
    const load = async (url: string) => {
      const result = await fetchWithAssetDiskCache(url, undefined, fetchImpl)
      expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([1]))
    }

    await load(first)
    await entered.promise
    try {
      await load(second)
      expect(cloneForCache).toHaveBeenCalledTimes(1)
    } finally {
      barrier.resolve()
      await __flushAssetDiskCacheForTest()
    }
    expect(bucket.store.has(second)).toBe(false)
    await load(second)
    await __flushAssetDiskCacheForTest()
    expect(bucket.store.has(second)).toBe(true)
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

  it('跨会话冷启动：资产已写入、索引未落盘 → 新会话写另一对象仍守住实际 CacheStorage 预算', async () => {
    const u1 = 'https://assets.wotbtools.com/v/11_9/map/session1/scenery.glb'
    const u2 = 'https://assets.wotbtools.com/v/11_9/map/session2/scenery.glb'
    const u3 = 'https://assets.wotbtools.com/v/11_9/map/session3/no-len.glb'

    // 会话 1：写入 60/100，并模拟关页/写索引失败导致 META_KEY 未落盘
    const fetch1 = vi.fn(async () => new Response(new Uint8Array(60).fill(1), {
      status: 200, headers: { 'Content-Length': '60' },
    }))
    await fetchWithAssetDiskCache(u1, undefined, fetch1, { maxBytes: 100, maxEntries: 10 })
    await __flushAssetDiskCacheForTest()

    const bucket = storage.buckets.get('wotb-assets-v1:11_9')!
    bucket.store.delete(META_KEY)
    expect(bucket.store.has(u1)).toBe(true)
    expect(bucket.store.has(META_KEY)).toBe(false)

    // 模拟关页重启新会话（不清空 storage，只清进程内存）
    __resetAssetDiskCacheForTest()

    // 会话 2：冷启动请求另一 URL u2（60/100），必须在锁内枚举真实条目并淘汰 u1
    const fetch2 = vi.fn(async () => new Response(new Uint8Array(60).fill(2), {
      status: 200, headers: { 'Content-Length': '60' },
    }))
    const r2 = await fetchWithAssetDiskCache(u2, undefined, fetch2, { maxBytes: 100, maxEntries: 10 })
    expect((await r2.arrayBuffer()).byteLength).toBe(60)
    await __flushAssetDiskCacheForTest()

    const afterSession2 = await measureStoredAssetBytes(bucket)
    expect(afterSession2.keys).toEqual([u2])
    expect(afterSession2.totalBytes).toBe(60)
    expect(afterSession2.totalBytes).toBeLessThanOrEqual(100)

    // 会话 2 紧接着写入无长度 60B 对象并再次模拟索引丢失 → 会话 3 仍能从落盘 X-File-Size 核对预算
    const fetch3 = vi.fn(async () => new Response(new Uint8Array(60).fill(3), { status: 200 }))
    await fetchWithAssetDiskCache(u3, undefined, fetch3, { maxBytes: 100, maxEntries: 10 })
    await __flushAssetDiskCacheForTest()
    bucket.store.delete(META_KEY)
    expect(bucket.store.has(META_KEY)).toBe(false)

    __resetAssetDiskCacheForTest()
    const u4 = 'https://assets.wotbtools.com/v/11_9/map/session4/scenery.glb'
    const fetch4 = vi.fn(async () => new Response(new Uint8Array(60).fill(4), {
      status: 200, headers: { 'Content-Length': '60' },
    }))
    await fetchWithAssetDiskCache(u4, undefined, fetch4, { maxBytes: 100, maxEntries: 10 })
    await __flushAssetDiskCacheForTest()

    const afterSession3 = await measureStoredAssetBytes(bucket)
    expect(afterSession3.keys).toEqual([u4])
    expect(afterSession3.totalBytes).toBe(60)
    expect(afterSession3.totalBytes).toBeLessThanOrEqual(100)
  })

  it('冷启动不可核对降级：清理无长度孤儿、keys() 失败跳过写入、淘汰失败 fail-closed', async () => {
    const uOrphan = 'https://assets.wotbtools.com/v/11_9/map/legacy/orphan.glb'
    const uNew = 'https://assets.wotbtools.com/v/11_9/map/fresh/new.glb'
    const uNext = 'https://assets.wotbtools.com/v/11_9/map/fresh/next.glb'
    const bucket = await storage.open('wotb-assets-v1:11_9') as MemoryCache

    // 1. 桶中残留无长度头的 80B 孤儿对象且无索引：冷启动对账应保守清理后安全写入 60B 新对象
    bucket.store.set(uOrphan, new Response(new Uint8Array(80).fill(9), { status: 200 }))
    const fetchNew = vi.fn(async () => new Response(new Uint8Array(60).fill(1), {
      status: 200, headers: { 'Content-Length': '60' },
    }))
    await fetchWithAssetDiskCache(uNew, undefined, fetchNew, { maxBytes: 100, maxEntries: 10 })
    await __flushAssetDiskCacheForTest()

    const afterOrphanCleanup = await measureStoredAssetBytes(bucket)
    expect(afterOrphanCleanup.keys).toEqual([uNew])
    expect(afterOrphanCleanup.totalBytes).toBe(60)

    // 2. 新会话且 cache.keys() 抛错不可核对：保守跳过写入，原有对象不被突破
    __resetAssetDiskCacheForTest()
    bucket.keysFail = true
    const fetchNext = vi.fn(async () => new Response(new Uint8Array(60).fill(2), {
      status: 200, headers: { 'Content-Length': '60' },
    }))
    const resp = await fetchWithAssetDiskCache(uNext, undefined, fetchNext, { maxBytes: 100, maxEntries: 10 })
    expect((await resp.arrayBuffer()).byteLength).toBe(60)
    await __flushAssetDiskCacheForTest()

    const afterKeysFail = await measureStoredAssetBytes(bucket)
    expect(afterKeysFail.keys).toEqual([uNew])
    expect(afterKeysFail.totalBytes).toBe(60)

    // 3. 淘汰旧对象时 cache.delete() 失败无法腾出空间：fail-closed 放弃写入新对象
    __resetAssetDiskCacheForTest()
    bucket.keysFail = false
    bucket.deleteFailKeys.add(uNew)
    await fetchWithAssetDiskCache(uNext, undefined, fetchNext, { maxBytes: 100, maxEntries: 10 })
    await __flushAssetDiskCacheForTest()

    const afterDeleteFail = await measureStoredAssetBytes(bucket)
    expect(afterDeleteFail.keys).toEqual([uNew])
    expect(afterDeleteFail.totalBytes).toBe(60)
    expect(afterDeleteFail.totalBytes).toBeLessThanOrEqual(100)
  })

  it('两个仍同时打开的独立模块实例共用同一 CacheStorage：先后与并发写入均守住硬上限', async () => {
    vi.resetModules()
    const pageA = await import('./assetDiskCache.ts')
    vi.resetModules()
    const pageB = await import('./assetDiskCache.ts')
    expect(pageA).not.toBe(pageB)

    const uProbeA = 'https://assets.wotbtools.com/v/11_9/map/probe/a.glb'
    const uProbeB = 'https://assets.wotbtools.com/v/11_9/map/probe/b.glb'
    const uA = 'https://assets.wotbtools.com/v/11_9/map/tabA/scenery.glb'
    const uB = 'https://assets.wotbtools.com/v/11_9/map/tabB/scenery.glb'
    const uC = 'https://assets.wotbtools.com/v/11_9/map/tabA/c.glb'
    const uD = 'https://assets.wotbtools.com/v/11_9/map/tabB/d.glb'

    // 1. A/B 先各自触达同一个空桶（miss + no-store 不落盘），再先后各写 60/100
    const noStoreFetch = vi.fn(async () => new Response(new Uint8Array(10), {
      status: 200, headers: { 'Content-Length': '10', 'Cache-Control': 'no-store' },
    }))
    await pageA.fetchWithAssetDiskCache(uProbeA, undefined, noStoreFetch, { maxBytes: 100, maxEntries: 10 })
    await pageB.fetchWithAssetDiskCache(uProbeB, undefined, noStoreFetch, { maxBytes: 100, maxEntries: 10 })

    const make60 = (fill: number) => vi.fn(async () => new Response(new Uint8Array(60).fill(fill), {
      status: 200, headers: { 'Content-Length': '60' },
    }))
    await pageA.fetchWithAssetDiskCache(uA, undefined, make60(1), { maxBytes: 100, maxEntries: 10 })
    await pageA.__flushAssetDiskCacheForTest()

    // B 始终保持打开状态，在不知道 A 内存态的情况下写入另一 60/100 对象
    await pageB.fetchWithAssetDiskCache(uB, undefined, make60(2), { maxBytes: 100, maxEntries: 10 })
    await pageB.__flushAssetDiskCacheForTest()

    const bucket = storage.buckets.get('wotb-assets-v1:11_9')!
    const afterSequential = await measureStoredAssetBytes(bucket)
    expect(afterSequential.keys).toEqual([uB])
    expect(afterSequential.totalBytes).toBe(60)

    // 2. barrier 控制的跨页面真并发：A 持锁卡在 cache.put 时，B 被跨页排他锁挡住；释放后仍 ≤ 100
    let entered!: () => void
    const firstEntered = new Promise<void>((r) => { entered = r })
    let release!: () => void
    const barrier = new Promise<void>((r) => { release = r })
    let held = false
    bucket.putCount = 0
    bucket.onPut = async (key) => {
      if (!held && key === uC) {
        held = true
        entered()
        await barrier
      }
    }

    await Promise.all([
      pageA.fetchWithAssetDiskCache(uC, undefined, make60(3), { maxBytes: 100, maxEntries: 10 }),
      pageB.fetchWithAssetDiskCache(uD, undefined, make60(4), { maxBytes: 100, maxEntries: 10 }),
    ])
    await firstEntered
    await flush()
    expect(bucket.putCount).toBe(1)

    release()
    await Promise.all([pageA.__flushAssetDiskCacheForTest(), pageB.__flushAssetDiskCacheForTest()])

    const afterConcurrent = await measureStoredAssetBytes(bucket)
    expect(afterConcurrent.keys).toEqual([uD])
    expect(afterConcurrent.totalBytes).toBe(60)
    expect(afterConcurrent.totalBytes).toBeLessThanOrEqual(100)
  })

  it('navigator.locks 不可用（无法跨页协调）时保守跳过共享持久写入，已有缓存仍可只读命中', async () => {
    const uExisting = 'https://assets.wotbtools.com/v/11_9/map/readonly/existing.glb'
    const uSkipped = 'https://assets.wotbtools.com/v/11_9/map/readonly/skipped.glb'
    const bucket = await storage.open('wotb-assets-v1:11_9') as MemoryCache
    bucket.store.set(uExisting, new Response(new Uint8Array([7, 8]), {
      status: 200, headers: { 'Content-Length': '2' },
    }))

    vi.stubGlobal('navigator', {})
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array(60).fill(5), {
      status: 200, headers: { 'Content-Length': '60' },
    }))

    // 已有条目可安全只读返回
    const hit = await fetchWithAssetDiskCache(uExisting, undefined, fetchImpl, { maxBytes: 100, maxEntries: 10 })
    expect(new Uint8Array(await hit.arrayBuffer())).toEqual(new Uint8Array([7, 8]))
    expect(fetchImpl).not.toHaveBeenCalled()

    // 未命中请求走网络返回，但不写入共享桶
    const miss = await fetchWithAssetDiskCache(uSkipped, undefined, fetchImpl, { maxBytes: 100, maxEntries: 10 })
    expect((await miss.arrayBuffer()).byteLength).toBe(60)
    await __flushAssetDiskCacheForTest()
    expect(bucket.store.has(uSkipped)).toBe(false)
  })
})
