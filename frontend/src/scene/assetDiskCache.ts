const CACHE_PREFIX = 'wotb-assets-v1:'
const LOCK_PREFIX = 'wotb-asset-disk-cache:'
const META_KEY = 'https://__wotb_asset_cache_meta__.invalid/index.json'
const MAX_CACHE_BYTES = 512 * 1024 * 1024
const MAX_CACHE_ENTRIES = 160
const MAX_UNKNOWN_MEASURE_BYTES = 16 * 1024 * 1024
const MAX_PENDING_CACHE_BODIES = 4
const MAX_PENDING_CACHE_BYTES = 64 * 1024 * 1024
const VERSIONED_ASSET_RE = /\/v\/([a-z0-9._-]+)\/.+\.(?:glb|webp|bin|png)$/i
const SAFE_NS_RE = /^(?:[a-z0-9._-]{1,16}:)?[a-z0-9._-]{1,128}$/i

interface CacheIndexEntry { bytes: number; lastUsedAt: number; etag?: string }
interface BucketSnapshot { index: Map<string, CacheIndexEntry>; verifiable: boolean; dirty: boolean }
interface CacheTarget { cacheName: string; key: string }
interface LockManagerLike {
  request<T>(
    name: string,
    options: { mode?: 'exclusive' | 'shared' },
    callback: () => Promise<T> | T,
  ): Promise<T>
}
export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>

let currentNamespace: string | null = null
let namespaceGen = 0
let cacheStorageDisabled = false
let lastTouchMs = 0
const writeQueueByCache = new Map<string, Promise<void>>()
const inflightPersists = new Set<Promise<void>>()
const pendingCacheBodies = new Map<Response, number>()

function nextTouchMs(index?: Map<string, CacheIndexEntry>): number {
  let floor = Math.max(Date.now(), lastTouchMs + 1)
  if (index) {
    for (const entry of index.values()) {
      if (entry.lastUsedAt >= floor) floor = entry.lastUsedAt + 1
    }
  }
  lastTouchMs = floor
  return lastTouchMs
}

function isBucketNamespaceCurrent(cacheName: string): boolean {
  if (!cacheName.startsWith(CACHE_PREFIX)) return false
  const rest = cacheName.slice(CACHE_PREFIX.length)
  if (!currentNamespace) return !rest.includes(':')
  return rest.endsWith(`:${currentNamespace}`)
}

function getLockManager(): LockManagerLike | null {
  try {
    const locks = (globalThis.navigator as { locks?: LockManagerLike } | undefined)?.locks
    return locks && typeof locks.request === 'function' ? locks : null
  } catch {
    return null
  }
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

function withBucketExclusiveLock(cacheName: string, task: () => Promise<void>): Promise<void> {
  const locks = getLockManager()
  if (!locks) return Promise.resolve()
  return enqueueBucketWrite(cacheName, async () => {
    try {
      await locks.request(`${LOCK_PREFIX}${cacheName}`, { mode: 'exclusive' }, task)
    } catch { /* fail-closed when cross-page lock cannot be acquired */ }
  })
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

function normalizeAssetCacheNamespace(ns: string | null | undefined): string | null {
  if (typeof ns !== 'string') return null
  const trimmed = ns.trim()
  if (!trimmed || !SAFE_NS_RE.test(trimmed)) return null
  // Production content_digest uses `sha256:<64 hex>` (71 chars with colon).
  // Replace the separator colon with `-` so `:` stays reserved for `${datasetId}:${namespace}`.
  return trimmed.replace(':', '-').toLowerCase()
}

export function setAssetCacheNamespace(ns: string | null | undefined): void {
  const normalized = normalizeAssetCacheNamespace(ns)
  if (normalized === currentNamespace) return
  currentNamespace = normalized
  const gen = ++namespaceGen
  const storage = getCacheStorage()
  if (!storage || typeof storage.keys !== 'function' || !normalized) return
  void storage.keys().then((names) => {
    if (gen !== namespaceGen || currentNamespace !== normalized) return
    const suffix = `:${normalized}`
    return Promise.all(names
      .filter((name) => name.startsWith(CACHE_PREFIX) && !name.endsWith(suffix))
      .map((name) => {
        if (gen !== namespaceGen || currentNamespace !== normalized) return false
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

function pendingCacheBytes(): number {
  let bytes = 0
  for (const size of pendingCacheBodies.values()) bytes += size
  return bytes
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

async function persistMetaNow(cacheName: string, cache: Cache, index: Map<string, CacheIndexEntry>): Promise<void> {
  if (!isBucketNamespaceCurrent(cacheName)) return
  const obj: Record<string, CacheIndexEntry> = {}
  for (const [k, v] of index.entries()) obj[k] = v
  await cache.put(META_KEY, new Response(JSON.stringify(obj), {
    headers: { 'Content-Type': 'application/json' },
  })).catch(() => {})
}

async function readLiveBucketSnapshot(cache: Cache): Promise<BucketSnapshot> {
  const metaMap = await readPersistedMeta(cache)
  if (typeof cache.keys !== 'function') {
    return { index: new Map(), verifiable: false, dirty: false }
  }

  let realRequests: readonly Request[]
  try {
    realRequests = await cache.keys()
  } catch {
    return { index: new Map(), verifiable: false, dirty: false }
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
      if (!removed) return { index, verifiable: false, dirty }
      dirty = true
      continue
    }
    if (!resp) continue
    const bytes = estimateResponseBytes(resp)
    const etag = resp.headers?.get('ETag') || undefined
    cancelResponseQuietly(resp)
    if (bytes <= 0) {
      const removed = await cache.delete(key).catch(() => false)
      if (!removed) return { index, verifiable: false, dirty }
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
  return { index, verifiable: true, dirty }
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
          void reader.cancel().catch(() => {})
          return null
        }
        chunks.push(value)
      }
    } catch {
      void reader.cancel().catch(() => {})
      return null
    } finally {
      reader.releaseLock()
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
    const snapshot = await readLiveBucketSnapshot(cache)
    if (!snapshot.verifiable) {
      cancelResponseQuietly(copy)
      return
    }
    const { index } = snapshot
    const fits = await evictForBudget(cache, index, key, bytes, maxBytes, maxEntries)
    if (!fits) {
      cancelResponseQuietly(copy)
      if (snapshot.dirty) await persistMetaNow(cacheName, cache, index)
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
        await persistMetaNow(cacheName, cache, index)
      }
      return
    }
    index.set(key, { bytes, lastUsedAt: nextTouchMs(index), etag: copy.headers?.get('ETag') || undefined })
    await persistMetaNow(cacheName, cache, index)
  } catch { /* zero side-effect fallback */ }
}

function trackPersist(promise: Promise<void>): void {
  inflightPersists.add(promise)
  void promise.finally(() => { inflightPersists.delete(promise) })
}

async function storeInCache(
  cacheName: string, cache: Cache, key: string, copy: Response,
  rawBytes: number, reservedBytes: number, maxBytes: number, maxEntries: number,
): Promise<void> {
  try {
    if (rawBytes > 0) {
      await withBucketExclusiveLock(cacheName, () => commitInBucket(
        cacheName, cache, key, copy, rawBytes, maxBytes, maxEntries,
      ))
      return
    }
    const measured = await readBoundedBody(copy, reservedBytes)
    if (!measured) return
    const headers = new Headers(copy.headers)
    headers.set('X-File-Size', String(measured.bytes))
    const boundedResp = new Response(measured.body, {
      status: copy.status,
      statusText: copy.statusText,
      headers,
    })
    await withBucketExclusiveLock(cacheName, () => commitInBucket(
      cacheName, cache, key, boundedResp, measured.bytes, maxBytes, maxEntries,
    ))
  } catch { /* use the original network response when persistence fails */ }
  finally {
    if (!copy.bodyUsed) cancelResponseQuietly(copy)
    pendingCacheBodies.delete(copy)
  }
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
      if (getLockManager()) {
        const cacheRef = cache
        trackPersist(withBucketExclusiveLock(target.cacheName, async () => {
          if (!isBucketNamespaceCurrent(target.cacheName)) return
          const snapshot = await readLiveBucketSnapshot(cacheRef)
          if (!snapshot.verifiable) return
          const entry = snapshot.index.get(target.key)
          if (!entry) return
          entry.lastUsedAt = nextTouchMs(snapshot.index)
          await persistMetaNow(target.cacheName, cacheRef, snapshot.index)
        }))
      }
      return hit
    }
  } catch { cache = null }

  const response = await fetchImpl(url, init)
  const cc = response.headers?.get('Cache-Control') || ''
  if (!cache || !getLockManager() || !response.ok || response.status !== 200 || response.type === 'opaque'
    || typeof response.clone !== 'function' || /\bno-store\b/i.test(cc)) {
    return response
  }
  const rawBytes = estimateResponseBytes(response)
  if (rawBytes > maxBytes || maxBytes <= 0 || maxEntries <= 0) return response
  // A queued clone can buffer the entire body while playback reads its branch.
  // Admit it before cloning, including writes waiting for another tab or dataset.
  const reservedBytes = rawBytes || Math.min(maxBytes, maxUnknownBytes)
  if (reservedBytes <= 0 || pendingCacheBodies.size >= MAX_PENDING_CACHE_BODIES
    || reservedBytes + pendingCacheBytes() > MAX_PENDING_CACHE_BYTES) return response
  let copy: Response
  try { copy = response.clone() } catch { return response }
  pendingCacheBodies.set(copy, reservedBytes)
  trackPersist(storeInCache(target.cacheName, cache, target.key, copy, rawBytes, reservedBytes, maxBytes, maxEntries))
  return response
}

export async function __flushAssetDiskCacheForTest(): Promise<void> {
  while (inflightPersists.size > 0 || writeQueueByCache.size > 0) {
    await Promise.allSettled([...inflightPersists, ...writeQueueByCache.values()])
  }
}

export function __resetAssetDiskCacheForTest(): void {
  currentNamespace = null
  namespaceGen = 0
  cacheStorageDisabled = false
  lastTouchMs = 0
  writeQueueByCache.clear()
  inflightPersists.clear()
  pendingCacheBodies.clear()
}
