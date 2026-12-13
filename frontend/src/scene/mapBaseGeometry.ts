import { mapBases } from '../data/mapBases.js'
import { SUPREMACY_BASE_IDS } from '../utils/baseStatus.js'
import { assetProvider } from './assetProvider.js'
import type { MapBasesEntry } from './playback/bases.js'

type Fields = Record<string, unknown>
function record(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function point(p: unknown): p is Fields {
  return record(p) && Number.isFinite(p.x) && Number.isFinite(p.y)
    && (p.radius == null || (typeof p.radius === 'number' && Number.isFinite(p.radius) && p.radius > 0))
}

function validGroups(group: unknown): boolean {
  if (!record(group) || !Array.isArray(group.supremacy) || !Array.isArray(group.assault)) return false
  const ids = new Set<string>()
  for (const p of group.supremacy) {
    if (!point(p) || typeof p.baseId !== 'string' || !SUPREMACY_BASE_IDS.includes(p.baseId) || ids.has(p.baseId)) return false
    ids.add(p.baseId)
  }
  return group.assault.every(point)
}

function validGeometry(doc: unknown): doc is MapBasesEntry {
  if (!record(doc) || !validGroups(doc)) return false
  return doc.variants === undefined || (record(doc.variants) && Object.values(doc.variants).every(validGroups))
}

export function bundledMapBases(key: string | null): MapBasesEntry | null {
  if (!key || !Object.prototype.hasOwnProperty.call(mapBases, key)) return null
  return mapBases[key as keyof typeof mapBases]
}

export function basesForVariant(entry: MapBasesEntry | null | undefined, variant: string | null | undefined): MapBasesEntry | null {
  if (variant && entry?.variants && Object.prototype.hasOwnProperty.call(entry.variants, variant)) return entry.variants[variant]
  return entry ?? null
}

// A mounted preview owns one result for its controls, 2D pane and all 3D rebuilds.
// Drop it on navigation. Standalone replay loads remain scoped to the scene signal.
const previews = new Map<string, Promise<MapBasesEntry | null>>()

export async function loadMapBases(key: string | null, signal: AbortSignal, preview = false): Promise<MapBasesEntry | null> {
  const fallback = bundledMapBases(key)
  if (!key || !/^[a-zA-Z0-9_-]+$/.test(key) || signal.aborted) return fallback
  const path = '/map/' + key + '/bases.json'
  try {
    const url = assetProvider.url(path)
    if (!preview) {
      const shared = previews.get(url)
      if (shared) return shared
    }
    const result = assetProvider.json<unknown>(path, { signal, timeoutMs: 5000 })
      .then(doc => validGeometry(doc) ? doc : fallback)
      .catch(() => fallback)
    if (preview) {
      previews.set(url, result)
      signal.addEventListener('abort', () => {
        if (previews.get(url) === result) previews.delete(url)
      }, { once: true })
    }
    return result
  } catch {
    return fallback
  }
}
