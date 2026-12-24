import { routeAssetUrl } from './assetRoute.js'
import { isAndroidRuntime } from '../platform/runtime.js'
import { replayLab, scenarioLab } from '../testing/bridge.js'
import { Feature } from '../app/featureCapabilities.js'
import { useFeatureGate } from '../composables/useFeatureGate.js'
import { assetBase } from './assetBase.js'
import { fetchWithAssetDiskCache } from './assetDiskCache.js'
import { readAssetBuffer } from './loadProgress.js'
import { anyAbortSignal, createTimeoutSignal } from './playback/abortSignal.js'

function requireBase(): string {
  if (isAndroidRuntime() && !useFeatureGate().requireFeature(Feature.PLAYBACK_3D)) {
    throw new Error('NETWORK_ERROR')
  }
  const base = assetBase()
  if (!base) {
    throw new Error(
      '资产源未配置：追加 ?assets=<remote-asset-base-url>（坦克数据/GLB/封面/地图资产均来自该 origin）',
    )
  }
  return base
}

function cancelBodyQuietly(response: Response | null | undefined): void {
  try {
    void response?.body?.cancel?.().catch(() => {})
  } catch {
    /* ignore */
  }
}

export type AssetPath = string

export interface AssetFetchInit extends RequestInit {
  timeoutMs?: number
  skipDiskCache?: boolean
}

function prepareRequestInit(init?: AssetFetchInit): {
  cleanInit: RequestInit | undefined
  signal: AbortSignal | undefined
  skipDiskCache: boolean
  dispose: () => void
} {
  if (!init) {
    return { cleanInit: undefined, signal: undefined, skipDiskCache: false, dispose: () => {} }
  }
  const { timeoutMs, skipDiskCache = false, ...rest } = init
  const hasTimeout = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
  if (!hasTimeout) {
    const cleanInit = Object.keys(rest).length ? rest : undefined
    return { cleanInit, signal: rest.signal ?? undefined, skipDiskCache, dispose: () => {} }
  }
  const timeout = createTimeoutSignal(timeoutMs)
  const combined = anyAbortSignal([rest.signal, timeout.signal])
  return {
    cleanInit: { ...rest, signal: combined.signal },
    signal: combined.signal,
    skipDiskCache,
    dispose: () => {
      combined.dispose()
      timeout.dispose()
    },
  }
}

function doFetch(url: string, cleanInit: RequestInit | undefined, skipDiskCache: boolean): Promise<Response> {
  if (replayLab) return replayLab.asset(url, cleanInit, options => fetchAsset(url, options, skipDiskCache))
  if (import.meta.env.MODE === 'windows-testing' && scenarioLab) cleanInit = scenarioLab.trace(cleanInit)
  return fetchAsset(url, cleanInit, skipDiskCache)
}

function fetchAsset(url: string, cleanInit: RequestInit | undefined, skipDiskCache: boolean): Promise<Response> {
  if (skipDiskCache) return fetch(url, cleanInit)
  return fetchWithAssetDiskCache(url, cleanInit, (u, i) => fetch(u, i))
}

export const assetProvider = {
  // Cache identity only. Reading it must not request feature access or require a configured origin.
  datasetKey: assetBase,
  fetch(url: string, init?: AssetFetchInit): Promise<Response> {
    requireBase()
    const { cleanInit, skipDiskCache, dispose } = prepareRequestInit(init)
    return doFetch(routeAssetUrl(url), cleanInit, skipDiskCache).finally(dispose)
  },
  url(path: AssetPath): string {
    return routeAssetUrl(requireBase() + path)
  },

  imageUrl(path: AssetPath): string | null {
    const base = assetBase()
    if (!base) return null
    if (isAndroidRuntime() && !useFeatureGate().isAvailable(Feature.PLAYBACK_3D)) return null
    return routeAssetUrl(base + path)
  },

  async bytes(
    path: AssetPath,
    init?: AssetFetchInit,
    onBytes?: (loaded: number, total: number) => void,
  ): Promise<Uint8Array> {
    const url = this.url(path)
    const { cleanInit, signal, skipDiskCache, dispose } = prepareRequestInit(init)
    try {
      const resp = await doFetch(url, cleanInit, skipDiskCache)
      if (!resp.ok) {
        cancelBodyQuietly(resp)
        throw new Error(`asset ${path}: HTTP ${resp.status}`)
      }
      return new Uint8Array(await readAssetBuffer(resp, onBytes, signal))
    } finally {
      dispose()
    }
  },

  async json<T = Record<string, unknown>>(path: AssetPath, init?: AssetFetchInit): Promise<T> {
    const url = this.url(path)
    const { cleanInit, skipDiskCache, dispose } = prepareRequestInit(init)
    try {
      const resp = await doFetch(url, cleanInit, skipDiskCache)
      if (!resp.ok) {
        cancelBodyQuietly(resp)
        throw new Error(`asset ${path}: HTTP ${resp.status}`)
      }
      try {
        return await resp.json() as T
      } catch (err) {
        cancelBodyQuietly(resp)
        throw err
      }
    } finally {
      dispose()
    }
  },

  configured(): boolean {
    return !!assetBase()
  },
}
