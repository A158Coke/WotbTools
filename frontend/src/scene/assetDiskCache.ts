const CACHE_PREFIX = 'wotb-assets-v1:'
const META_KEY = 'https://__wotb_asset_cache_meta__.invalid/index.json'
const MAX_CACHE_BYTES = 512 * 1024 * 1024
const MAX_CACHE_ENTRIES = 160
const MAX_UNKNOWN_MEASURE_BYTES = 16 * 1024 * 1024
const VERSIONED_ASSET_RE = /\/v\/([a-z0-9._-]+)\/.+\.(?:glb|webp|bin|png)$/i
const SAFE_NS_RE = /^[a-z0-9._-]{1,64}$/i
const PERSIST_DEBOUNCE_MS = 1000

interface CacheIndexEntry { bytes: number; lastUsedAt: number; etag?: string }
interface BucketState { index: Map<string, CacheIndexEntry>; verifiable: boolean }
interface CacheTarget { cacheName: string; key: string }
export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>

let currentNamespace: string | null = null
let cacheStorageDisabled = false
let lastTouchMs = 0
const bucketByCache = new Map<string, BucketState>()
const writeQueueByCache = new Map<string, Promise<void>>()
const inflightPersists = new Set<Promise<void>>()
const persistTimers = new Map<string, ReturnType<typeof setTimeout>>()

function nextTouchMs(): number {
  const now = Date.now()
  lastTouchMs = now > lastTouchMs ? now : lastTouchMs + 1
  return lastTouchMs
}

function isBucketNamespaceCurrent(cacheName: string): boolean {
  if (!cacheName.startsWith(CACHE_PREFIX)) return false
  const rest = cacheName.slice(CACHE_PREFIX.length)
  if (!currentNamespace) return !rest.includes(':')
  return rest.endsWith(`:${currentNamespace}`)
}

function clearPersistTimer(cacheName: string): void {
  const timer = persistTimers.get(cacheName)
  if (!timer) return
  clearTimeout(timer)
  persistTimers.delete(cacheName)
}

function enqueueBucketWrite(cacheName: string, task: () => Promise<void>): Promise<void> {
  const prev = writeQueueByCache.get(cacheName) ?? Promise.resolve()
  const next = prev.catch(() => {}).then(task)
  const tracked = next.finally(() => {
    if (writeQueueByCache.get(cacheName) === tracked) writeQueueByCache.delete(cacheName)
  })
  writeQueueByCache.set(cacheName, tracked)
  return tracked
}

function getCacheStorage(): CacheStorage | null {
  if (cacheStorageDisabled) return null
  try {
    const storage = globalThis.caches
    return storage && typeof storage.open === 'function' ? storage : null
  } catch {
    cacheStorageDisabled = true
    return null
  }
}

export function setAssetCacheNamespace(ns: string | null | undefined): void {
  const normalized = typeof ns === 'string' && SAFE_NS_RE.test(ns.trim()) ? ns.trim() : null
  if (normalized === currentNamespace) return
  currentNamespace = normalized
  const storage = getCacheStorage()
  if (!storage || typeof storage.keys !== 'function' || !normalized) return
  void storage.keys().then((names) => {
    const suffix = `:${normalized}`
    return Promise.all(names
      .filter((name) => name.startsWith(CACHE_PREFIX) && !name.endsWith(suffix))
      .map((name) => {
        clearPersistTimer(name)
        bucketByCache.delete(name)
        writeQueueByCache.delete(name)
        return storage.delete(name).catch(() => false)
      }))
  }).catch(() => {})
}

export function parseCacheableAssetTarget(url: string): CacheTarget | null {
  if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) return null
  let parsed: URL
  try { parsed = new URL(url) } catch { return null }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  const match = VERSIONED_ASSET_RE.exec(parsed.pathname)
  if (!match) return null
  const datasetId = match[1]
  const cacheName = currentNamespace ? `${CACHE_PREFIX}${datasetId}:${currentNamespace}` : `${CACHE_PREFIX}${datasetId}`
  return { cacheName, key: parsed.href }
}

function estimateResponseBytes(response: Response): number {
  const raw = response.headers?.get('X-File-Size') || response.headers?.get('Content-Length')
  const parsed = raw ? Number(raw) : 0
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

function shouldSkipCacheByInit(init?: RequestInit): boolean {
  if (!init) return false
  if (init.method && init.method.toUpperCase() !== 'GET') return true
  return init.cache === 'no-store' || init.cache === 'reload'
}

async function readPersistedMeta(cache: Cache): Promise<Map<string, CacheIndexEntry>> {
  const map = new Map<string, CacheIndexEntry>()
  try {
    const metaResp = await cache.match(META_KEY)
    if (metaResp && metaResp.ok) {
      const parsed = await metaResp.json() as Record<string, CacheIndexEntry> | null
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (k !== META_KEY && v && typeof v.bytes === 'number' && typeof v.lastUsedAt === 'number') {
            map.set(k, { bytes: Math.max(0, v.bytes), lastUsedAt: v.lastUsedAt, etag: v.etag })
          }
        }
      }
    }
  } catch { /* ignore corrupt metadata */ }
  return map
}

async function loadBucketState(cacheName: string, cache: Cache): Promise<BucketState> {
  const existing = bucketByCache.get(cacheName)
  if (existing) return existing

  const metaMap = await readPersistedMeta(cache)
  if (typeof cache.keys !== 'function') {
    const state: BucketState = { index: new Map(), verifiable: false }
    bucketByCache.set(cacheName, state)
    return state
  }

  let realRequests: readonly Request[]
  try {
    realRequests = await cache.keys()
  } catch {
    const state: BucketState = { index: new Map(), verifiable: false }
    bucketByCache.set(cacheName, state)
    return state
  }

  const index = new Map<string, CacheIndexEntry>()
  let dirty = false
  for (const req of realRequests) {
    const key = typeof req === 'string' ? req : req?.url
    if (!key || key === META_KEY) continue
    let resp: Response | undefined
    try {
      resp = await cache.match(key)
    } catch {
      const removed = await cache.delete(key).catch(() => false)
      if (!removed) {
        const state: BucketState = { index, verifiable: false }
        bucketByCache.set(cacheName, state)
        return state
      }
      dirty = true
      continue
    }
    if (!resp) continue
    const bytes = estimateResponseBytes(resp)
    const etag = resp.headers?.get('ETag') || undefined
    cancelResponseQuietly(resp)
    if (bytes <= 0) {
      const removed = await cache.delete(key).catch(() => false)
      if (!removed) {
        const state: BucketState = { index, verifiable: false }
        bucketByCache.set(cacheName, state)
        return state
      }
      dirty = true
      continue
    }
    const prevMeta = metaMap.get(key)
    index.set(key, {
      bytes,
      lastUsedAt: prevMeta?.lastUsedAt ?? 0,
      etag: prevMeta?.etag ?? etag,
    })
    if (!prevMeta || prevMeta.bytes !== bytes) dirty = true
  }
  if (!dirty && metaMap.size !== index.size) dirty = true

  const state: BucketState = { index, verifiable: true }
  bucketByCache.set(cacheName, state)
  if (dirty) schedulePersist(cacheName, cache, index)
  return state
}

function schedulePersist(cacheName: string, cache: Cache, index: Map<string, CacheIndexEntry>): void {
  if (persistTimers.has(cacheName)) return
  const timer = setTimeout(() => {
    persistTimers.delete(cacheName)
    if (!isBucketNamespaceCurrent(cacheName)) return
    const obj: Record<string, CacheIndexEntry> = {}
    for (const [k, v] of index.entries()) obj[k] = v
    void cache.put(META_KEY, new Response(JSON.stringify(obj), {
      headers: { 'Content-Type': 'application/json' },
    })).catch(() => {})
  }, PERSIST_DEBOUNCE_MS)
  persistTimers.set(cacheName, timer)
}

function cancelResponseQuietly(response: Response): void {
  try { void response.body?.cancel?.().catch(() => {}) } catch { /* ignore */ }
}

async function readBoundedBody(response: Response, limit: number): Promise<{ body: ArrayBuffer; bytes: number } | null> {
  if (limit <= 0) {
    cancelResponseQuietly(response)
    return null
  }
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        total += value.byteLength
        if (total > limit) {
          await reader.cancel().catch(() => {})
          return null
        }
        chunks.push(value)
      }
    } catch {
      await reader.cancel().catch(() => {})
      return null
    }
    if (total === 0) return null
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return { body: merged.buffer, bytes: total }
  }
  try {
    const buf = await response.arrayBuffer()
    if (buf.byteLength === 0 || buf.byteLength > limit) return null
    return { body: buf, bytes: buf.byteLength }
  } catch {
    return null
  }
}

function totalIndexBytes(index: Map<string, CacheIndexEntry>): number {
  let sum = 0
  for (const entry of index.values()) sum += entry.bytes
  return sum
}

async function evictForBudget(
  cache: Cache, index: Map<string, CacheIndexEntry>,
  incomingKey: string, incomingBytes: number, maxBytes: number, maxEntries: number,
): Promise<boolean> {
  const existing = index.get(incomingKey)
  const deltaBytes = existing ? incomingBytes - existing.bytes : incomingBytes
  const deltaEntries = existing ? 0 : 1
  let total = totalIndexBytes(index)
  if (total + deltaBytes <= maxBytes && index.size + deltaEntries <= maxEntries) return true
  const ordered = [...index.entries()]
    .filter(([k]) => k !== incomingKey)
    .sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt)
  for (const [key, entry] of ordered) {
    if (total + deltaBytes <= maxBytes && index.size + deltaEntries <= maxEntries) break
    const deleted = await cache.delete(key).catch(() => false)
    if (!deleted) {
      const stillExists = await cache.match(key).then((r) => {
        if (r) cancelResponseQuietly(r)
        return Boolean(r)
      }).catch(() => true)
      if (stillExists) continue
    }
    index.delete(key)
    total -= entry.bytes
  }
  return total + deltaBytes <= maxBytes && index.size + deltaEntries <= maxEntries
}

async function commitInBucket(
  cacheName: string, cache: Cache, key: string, copy: Response,
  bytes: number, maxBytes: number, maxEntries: number,
): Promise<void> {
  if (!isBucketNamespaceCurrent(cacheName) || bytes <= 0 || bytes > maxBytes || maxEntries <= 0) {
    cancelResponseQuietly(copy)
    return
  }
  try {
    const state = await loadBucketState(cacheName, cache)
    if (!state.verifiable) {
      cancelResponseQuietly(copy)
      return
    }
    const { index } = state
    const fits = await evictForBudget(cache, index, key, bytes, maxBytes, maxEntries)
    if (!fits) {
      cancelResponseQuietly(copy)
      schedulePersist(cacheName, cache, index)
      return
    }
    try {
      await cache.put(key, copy)
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'QuotaExceededError') {
        const half = Math.max(1, Math.ceil(index.size / 2))
        const oldest = [...index.entries()].sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt).slice(0, half)
        for (const [oldKey] of oldest) {
          const deleted = await cache.delete(oldKey).catch(() => false)
          if (deleted) index.delete(oldKey)
        }
        schedulePersist(cacheName, cache, index)
      }
      return
    }
    index.set(key, { bytes, lastUsedAt: nextTouchMs(), etag: copy.headers?.get('ETag') || undefined })
    schedulePersist(cacheName, cache, index)
  } catch { /* zero side-effect fallback */ }
}

function trackPersist(promise: Promise<void>): void {
  inflightPersists.add(promise)
  void promise.finally(() => { inflightPersists.delete(promise) })
}

function storeInCache(
  cacheName: string, cache: Cache, key: string, copy: Response,
  rawBytes: number, maxBytes: number, maxEntries: number, maxUnknownBytes: number,
): void {
  if (rawBytes > 0) {
    trackPersist(enqueueBucketWrite(cacheName, () => commitInBucket(
      cacheName, cache, key, copy, rawBytes, maxBytes, maxEntries,
    )))
    return
  }
  const measureLimit = Math.min(maxBytes, maxUnknownBytes)
  trackPersist((async () => {
    const measured = await readBoundedBody(copy, measureLimit)
    if (!measured) return
    const headers = new Headers(copy.headers)
    headers.set('X-File-Size', String(measured.bytes))
    const boundedResp = new Response(measured.body, {
      status: copy.status,
      statusText: copy.statusText,
      headers,
    })
    await enqueueBucketWrite(cacheName, () => commitInBucket(
      cacheName, cache, key, boundedResp, measured.bytes, maxBytes, maxEntries,
    ))
  })().catch(() => {}))
}

export async function fetchWithAssetDiskCache(
  url: string, init: RequestInit | undefined, fetchImpl: FetchImpl,
  limits: { maxBytes?: number; maxEntries?: number; maxUnknownBytes?: number } = {},
): Promise<Response> {
  if (shouldSkipCacheByInit(init)) return fetchImpl(url, init)
  const target = parseCacheableAssetTarget(url)
  if (!target) return fetchImpl(url, init)
  const storage = getCacheStorage()
  if (!storage) return fetchImpl(url, init)
  const maxBytes = limits.maxBytes ?? MAX_CACHE_BYTES
  const maxEntries = limits.maxEntries ?? MAX_CACHE_ENTRIES
  const maxUnknownBytes = limits.maxUnknownBytes ?? MAX_UNKNOWN_MEASURE_BYTES

  let cache: Cache | null = null
  try {
    cache = await storage.open(target.cacheName)
    const hit = await cache.match(target.key)
    if (hit && hit.ok) {
      const existingState = bucketByCache.get(target.cacheName)
      const prev = existingState?.verifiable ? existingState.index.get(target.key) : undefined
      if (prev && existingState) {
        prev.lastUsedAt = nextTouchMs()
        schedulePersist(target.cacheName, cache, existingState.index)
      } else {
        const cacheRef = cache
        trackPersist(enqueueBucketWrite(target.cacheName, async () => {
          if (!isBucketNamespaceCurrent(target.cacheName)) return
          const state = await loadBucketState(target.cacheName, cacheRef)
          if (!state.verifiable) return
          const entry = state.index.get(target.key)
          if (!entry) return
          entry.lastUsedAt = nextTouchMs()
          schedulePersist(target.cacheName, cacheRef, state.index)
        }))
      }
      return hit
    }
  } catch { cache = null }

  const response = await fetchImpl(url, init)
  const cc = response.headers?.get('Cache-Control') || ''
  if (!cache || !response.ok || response.status !== 200 || response.type === 'opaque'
    || typeof response.clone !== 'function' || /\bno-store\b/i.test(cc)) {
    return response
  }
  const rawBytes = estimateResponseBytes(response)
  if (rawBytes > maxBytes || maxBytes <= 0 || maxEntries <= 0) return response
  let copy: Response
  try { copy = response.clone() } catch { return response }
  storeInCache(target.cacheName, cache, target.key, copy, rawBytes, maxBytes, maxEntries, maxUnknownBytes)
  return response
}

export async function __flushAssetDiskCacheForTest(): Promise<void> {
  while (inflightPersists.size > 0 || writeQueueByCache.size > 0) {
    await Promise.allSettled([...inflightPersists, ...writeQueueByCache.values()])
  }
}

export function __resetAssetDiskCacheForTest(): void {
  currentNamespace = null
  cacheStorageDisabled = false
  lastTouchMs = 0
  bucketByCache.clear()
  writeQueueByCache.clear()
  inflightPersists.clear()
  for (const timer of persistTimers.values()) clearTimeout(timer)
  persistTimers.clear()
}
