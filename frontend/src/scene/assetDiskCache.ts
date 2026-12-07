const CACHE_PREFIX = 'wotb-assets-v1:'
const META_KEY = 'https://__wotb_asset_cache_meta__.invalid/index.json'
const MAX_CACHE_BYTES = 512 * 1024 * 1024
const MAX_CACHE_ENTRIES = 160
const UNKNOWN_ENTRY_BYTES = 256 * 1024
const VERSIONED_ASSET_RE = /\/v\/([a-z0-9._-]+)\/.+\.(?:glb|webp|bin|png)$/i
const SAFE_NS_RE = /^[a-z0-9._-]{1,64}$/i
const PERSIST_DEBOUNCE_MS = 1000

interface CacheIndexEntry { bytes: number; lastUsedAt: number; etag?: string }
interface CacheTarget { cacheName: string; key: string }
export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>

let currentNamespace: string | null = null
let cacheStorageDisabled = false
const indexByCache = new Map<string, Map<string, CacheIndexEntry>>()
const indexLoadingByCache = new Map<string, Promise<Map<string, CacheIndexEntry>>>()
const persistTimers = new Map<string, ReturnType<typeof setTimeout>>()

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
        indexByCache.delete(name)
        indexLoadingByCache.delete(name)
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

function loadIndex(cacheName: string, cache: Cache): Promise<Map<string, CacheIndexEntry>> {
  const existing = indexByCache.get(cacheName)
  if (existing) return Promise.resolve(existing)
  const inflight = indexLoadingByCache.get(cacheName)
  if (inflight) return inflight
  const promise = (async () => {
    const map = new Map<string, CacheIndexEntry>()
    try {
      const metaResp = await cache.match(META_KEY)
      if (metaResp && metaResp.ok) {
        const parsed = await metaResp.json() as Record<string, CacheIndexEntry> | null
        if (parsed && typeof parsed === 'object') {
          for (const [k, v] of Object.entries(parsed)) {
            if (v && typeof v.bytes === 'number' && typeof v.lastUsedAt === 'number') {
              map.set(k, { bytes: Math.max(0, v.bytes), lastUsedAt: v.lastUsedAt, etag: v.etag })
            }
          }
        }
      }
    } catch { /* ignore corrupt metadata */ }
    indexByCache.set(cacheName, map)
    return map
  })().finally(() => {
    if (indexLoadingByCache.get(cacheName) === promise) indexLoadingByCache.delete(cacheName)
  })
  indexLoadingByCache.set(cacheName, promise)
  return promise
}

function schedulePersist(cacheName: string, cache: Cache, index: Map<string, CacheIndexEntry>): void {
  if (persistTimers.has(cacheName)) return
  const timer = setTimeout(() => {
    persistTimers.delete(cacheName)
    const obj: Record<string, CacheIndexEntry> = {}
    for (const [k, v] of index.entries()) obj[k] = v
    void cache.put(META_KEY, new Response(JSON.stringify(obj), {
      headers: { 'Content-Type': 'application/json' },
    })).catch(() => {})
  }, PERSIST_DEBOUNCE_MS)
  persistTimers.set(cacheName, timer)
}

function totalIndexBytes(index: Map<string, CacheIndexEntry>): number {
  let sum = 0
  for (const entry of index.values()) sum += entry.bytes
  return sum
}

async function evictForBudget(
  cache: Cache, index: Map<string, CacheIndexEntry>,
  incomingBytes: number, maxBytes: number, maxEntries: number,
): Promise<void> {
  let total = totalIndexBytes(index)
  if (total + incomingBytes <= maxBytes && index.size < maxEntries) return
  const ordered = [...index.entries()].sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt)
  for (const [key, entry] of ordered) {
    if (total + incomingBytes <= maxBytes && index.size < maxEntries) break
    index.delete(key)
    total -= entry.bytes
    await cache.delete(key).catch(() => false)
  }
}

async function storeInCache(
  cacheName: string, cache: Cache, key: string, copy: Response,
  bytes: number, maxBytes: number, maxEntries: number,
): Promise<void> {
  try {
    const index = await loadIndex(cacheName, cache)
    const prev = index.get(key)
    await evictForBudget(cache, index, prev ? Math.max(0, bytes - prev.bytes) : bytes, maxBytes, maxEntries)
    try {
      await cache.put(key, copy)
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'QuotaExceededError') {
        const half = Math.max(1, Math.ceil(index.size / 2))
        const oldest = [...index.entries()].sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt).slice(0, half)
        for (const [oldKey] of oldest) {
          index.delete(oldKey)
          await cache.delete(oldKey).catch(() => false)
        }
        schedulePersist(cacheName, cache, index)
      }
      return
    }
    index.set(key, { bytes, lastUsedAt: Date.now(), etag: copy.headers?.get('ETag') || undefined })
    schedulePersist(cacheName, cache, index)
  } catch { /* zero side-effect fallback */ }
}

export async function fetchWithAssetDiskCache(
  url: string, init: RequestInit | undefined, fetchImpl: FetchImpl,
  limits: { maxBytes?: number; maxEntries?: number } = {},
): Promise<Response> {
  if (shouldSkipCacheByInit(init)) return fetchImpl(url, init)
  const target = parseCacheableAssetTarget(url)
  if (!target) return fetchImpl(url, init)
  const storage = getCacheStorage()
  if (!storage) return fetchImpl(url, init)
  const maxBytes = limits.maxBytes ?? MAX_CACHE_BYTES
  const maxEntries = limits.maxEntries ?? MAX_CACHE_ENTRIES

  let cache: Cache | null = null
  try {
    cache = await storage.open(target.cacheName)
    const hit = await cache.match(target.key)
    if (hit && hit.ok) {
      const index = await loadIndex(target.cacheName, cache)
      const prev = index.get(target.key)
      index.set(target.key, {
        bytes: prev?.bytes ?? estimateResponseBytes(hit),
        lastUsedAt: Date.now(),
        etag: prev?.etag ?? (hit.headers?.get('ETag') || undefined),
      })
      schedulePersist(target.cacheName, cache, index)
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
  if (rawBytes > maxBytes) return response
  const bytes = rawBytes > 0 ? rawBytes : UNKNOWN_ENTRY_BYTES
  let copy: Response
  try { copy = response.clone() } catch { return response }
  void storeInCache(target.cacheName, cache, target.key, copy, bytes, maxBytes, maxEntries)
  return response
}

export function __resetAssetDiskCacheForTest(): void {
  currentNamespace = null
  cacheStorageDisabled = false
  indexByCache.clear()
  indexLoadingByCache.clear()
  for (const timer of persistTimers.values()) clearTimeout(timer)
  persistTimers.clear()
}
