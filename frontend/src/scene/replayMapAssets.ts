import { assetProvider } from './assetProvider.js'
import { createTimeoutSignal } from './playback/abortSignal.js'
import type { Map2dIndex, Map2dBounds } from '../data/map2dOverlay.js'

const INDEX_FETCH_TIMEOUT_MS = 20_000
const OPTIONAL_MISSING_CACHE_MAX = 512

let mapIndexPromise: Promise<{ maps?: Record<string, { key: string }> } | null> | null = null
const mapIndexMissWarned = new Set<string>()
const optionalMissingAssets = new Set<string>()

function optionalAssetScopedKey(key: string): string {
  let scope = '__default__'
  try {
    if (assetProvider.configured()) scope = assetProvider.url('') || '__default__'
  } catch { /* assetBase 不可用或特性受限时退回默认域 */ }
  return `${scope}::${key}`
}

export function isKnownMissingOptionalAsset(key: string): boolean {
  return optionalMissingAssets.has(optionalAssetScopedKey(key))
}

export function markOptionalAssetMissing(key: string): void {
  const scoped = optionalAssetScopedKey(key)
  if (optionalMissingAssets.has(scoped)) return
  if (optionalMissingAssets.size >= OPTIONAL_MISSING_CACHE_MAX) {
    const oldest = optionalMissingAssets.values().next().value
    if (oldest !== undefined) optionalMissingAssets.delete(oldest)
  }
  optionalMissingAssets.add(scoped)
}

export function clearOptionalAssetMissingCache(): void {
  optionalMissingAssets.clear()
}

function waitWithSignal<T>(task: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  if (!signal) return task
  if (signal.aborted) return Promise.resolve(null)
  return new Promise<T | null>((resolve) => {
    const onAbort = () => resolve(null)
    signal.addEventListener('abort', onAbort, { once: true })
    task.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value) },
      () => { signal.removeEventListener('abort', onAbort); resolve(null) },
    )
  })
}

function fetchIndexWithTimeout<T>(
  label: string,
  load: (init: { signal: AbortSignal; timeoutMs: number }) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const timeout = createTimeoutSignal(timeoutMs, new DOMException(`Index timeout: ${label}`, 'TimeoutError'))
  let onTimeout!: () => void
  const raced = new Promise<never>((_, reject) => {
    onTimeout = () => reject(timeout.signal.reason)
    timeout.signal.addEventListener('abort', onTimeout, { once: true })
  })
  return Promise.race([
    load({ signal: timeout.signal, timeoutMs }),
    raced,
  ]).finally(() => {
    timeout.signal.removeEventListener('abort', onTimeout)
    timeout.dispose()
  })
}

export function loadMapIndex(signal?: AbortSignal, timeoutMs = INDEX_FETCH_TIMEOUT_MS) {
  if (!assetProvider.configured() || signal?.aborted) return Promise.resolve(null)
  if (!mapIndexPromise) {
    const pending = fetchIndexWithTimeout('map-index', (init) => assetProvider.json<{ maps?: Record<string, { key: string }> }>('/index.json', init), timeoutMs)
      .catch((e: unknown) => {
        if (mapIndexPromise === pending) mapIndexPromise = null
        console.warn('地图资产索引加载失败（本场地图回退占位网格；下次加载重试）:', e)
        return null
      })
    mapIndexPromise = pending
  }
  return waitWithSignal(mapIndexPromise, signal)
}

export async function resolveMapKey(mapq: string, signal?: AbortSignal) {
  const id = new URLSearchParams(mapq).get('id')
  const idx = assetProvider.configured() ? await loadMapIndex(signal) : null
  if (signal?.aborted) return null
  const hit = idx && idx.maps && idx.maps[String(id)]
  if (idx && !hit && id && !mapIndexMissWarned.has(String(id))) {
    mapIndexMissWarned.add(String(id))
    console.warn('地图不在资产索引中（资产包过期或缺该地图？）: id=' + id)
  }
  return hit ? hit.key : null
}

export function __resetMapIndexForTest() {
  mapIndexPromise = null
  mapIndexMissWarned.clear()
  optionalMissingAssets.clear()
}

export function mapCoverUrl(mapKey: string | null | undefined) {
  if (!mapKey || !assetProvider.configured()) return null
  return assetProvider.url(`/cover/${mapKey}.webp`)
}

export function map2dCanonicalUrl(mapKey: string | null | undefined) {
  if (!mapKey || !assetProvider.configured()) return null
  return assetProvider.url(`/map2d/${mapKey}.webp`)
}

let map2dIndexPromise: Promise<Map2dIndex | null> | null = null

export function loadMap2dIndex(signal?: AbortSignal, timeoutMs = INDEX_FETCH_TIMEOUT_MS) {
  if (!assetProvider.configured() || signal?.aborted) return Promise.resolve(null)
  if (!map2dIndexPromise) {
    const pending = fetchIndexWithTimeout('map2d-index', (init) => assetProvider.json<Map2dIndex>('/map2d/index.json', init), timeoutMs)
      .catch((e: unknown) => {
        if (map2dIndexPromise === pending) map2dIndexPromise = null
        console.warn('map2d 索引加载失败（预览 2D 底图 fail-closed）:', e)
        return null
      })
    map2dIndexPromise = pending
  }
  return waitWithSignal(map2dIndexPromise, signal)
}

export function __resetMap2dIndexForTest() {
  map2dIndexPromise = null
}

async function sha256Hex(buffer: ArrayBuffer) {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('crypto.subtle 不可用（需要安全上下文）')
  }
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function resolveMap2dBasemap(
  mapKey: string | null | undefined,
  expectedBounds: Map2dBounds | null | undefined,
  fetchImpl: ((url: string) => Promise<Response>) | null = null,
) {
  const key = String(mapKey || '')
  if (!key) return { error: 'entry' }
  const url = map2dCanonicalUrl(key)
  if (!url) return { error: 'offline' }
  const index = await loadMap2dIndex()
  const { isValidIndex, geometryMatches } = await import('../data/map2dOverlay.js')
  if (!isValidIndex(index)) return { error: 'index' }
  const entry = index?.maps?.[String(key)]
  if (!entry) return { error: 'entry' }
  if (!geometryMatches(entry, expectedBounds)) return { error: 'geometry' }
  const doFetch = fetchImpl || ((u: string) => assetProvider.fetch(u))
  let buffer: ArrayBuffer
  try {
    const resp = await doFetch(url)
    if (!resp || !resp.ok) {
      void resp?.body?.cancel?.().catch(() => {})
      return { error: 'integrity', detail: `http ${resp && resp.status}` }
    }
    buffer = await resp.arrayBuffer()
  } catch (e) {
    return { error: 'integrity', detail: String(e && (e as Error).message || e) }
  }
  let sha
  try {
    sha = await sha256Hex(buffer)
  } catch (e) {
    return { error: 'integrity', detail: String(e && (e as Error).message || e) }
  }
  if (sha !== entry.sha256) return { error: 'integrity', detail: 'sha256 mismatch' }
  return {
    bytes: buffer,
    sha256: sha,
    width: entry.width,
    height: entry.height,
    worldBounds: entry.worldBounds,
    orientation: entry.orientation,
  }
}

export function mapStaticUrl(kind: string, layer: string | null | undefined, mapKey: string | null | undefined) {
  if (!mapKey || !assetProvider.configured()) return null
  const f = (name: string) => assetProvider.url(`/map/${mapKey}/${name}`)
  switch (kind) {
    case 'map': return f('ground.webp')
    case 'terrain': return f('terrain.u16.bin')
    case 'terrain-meta': return f('terrain.json')
    case 'scenery': return f('scenery.glb')
    case 'lighting': return f('lighting.json')
    case 'ibl': return f('ibl.webp')
    case 'destructibles': return f('destructibles.json')
    case 'decals': return f('decals.json')
    case 'grass': return f('grass.json')
    case 'grassbin': return f('grass.bin')
    case 'grassproto': return f('grass.glb')
    case 'groundmeta': return f('ground.layers.json')
    case 'groundtex': return f(`ground/${layer}.webp`)
  }
  return null
}
