import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { neutralizeDefaultMetalness, dropDuplicateGunMasks } from '../glbRig.js'
import { assetProvider } from '../assetProvider.js'
import { ASSET_CONCURRENCY, createAssetSlots } from './util.js'
import type { GlbStaticData } from './glbParts.js'
import type { GlbCacheEntry, SuspensionJson, VehicleRuntimeDeps } from './vehicleRuntimeTypes.js'

function createModelCache() {
  return { controller: new AbortController(), templates: 0, entries: new Map<number, Promise<GlbCacheEntry | null>>() }
}

export function createVehicleModelAssets(deps: VehicleRuntimeDeps) {
  const slots = createAssetSlots(ASSET_CONCURRENCY)
  let current = createModelCache()

  function reportIssue(tankId: number, status: string, detail: unknown) {
    const key = 'vehicle-' + tankId
    const issues = (deps.store.assetIssues ?? []).filter(issue => issue.key !== key)
    deps.store.assetIssues = [...issues, { key, status, detail: String(detail).slice(0, 200) }]
    deps.store.assetDegraded = true
    if (deps.store.loadStage === 'ready') deps.store.loadStage = 'degraded'
  }

  const discard = (entry: GlbCacheEntry | null) => { if (entry) deps.disposeObject3D(entry.template) }

  function loadGlb(tankId: number, cache = current, signal = cache.controller.signal, onProgress?: () => void): Promise<GlbCacheEntry | null> {
    if (signal.aborted || cache !== current) return Promise.resolve(null)
    const cached = cache.entries.get(tankId)
    if (cached) return cached
    const load = slots.run(signal, async () => {
      const modelPath = `/glb/${tankId}/model.glb`
      const metadata = new AbortController()
      const init = { signal: AbortSignal.any([signal, metadata.signal]) }
      const [modelBytes, staticData, suspension] = await Promise.allSettled([
        assetProvider.bytes(modelPath, { signal }, onProgress).catch(error => { metadata.abort(); throw error }),
        assetProvider.json<GlbStaticData | null>(`/tank/${tankId}.json`, init),
        assetProvider.json<SuspensionJson | null>(`/suspension/${tankId}.json`, init),
      ])
      signal.throwIfAborted()
      if (modelBytes.status === 'rejected') throw modelBytes.reason
      const bytes = modelBytes.value
      const sd = staticData.status === 'fulfilled' ? staticData.value : null
      const susp = suspension.status === 'fulfilled' ? suspension.value : null
      const base = THREE.LoaderUtils.extractUrlBase(assetProvider.url(modelPath))
      const model = await new Promise<THREE.Object3D>((resolve, reject) =>
        new GLTFLoader().parse(bytes.buffer as ArrayBuffer, base, (g) => resolve(g.scene), reject))
      try {
        if (!signal.aborted) {
          model.scale.setScalar(1)
          neutralizeDefaultMetalness(model)
          dropDuplicateGunMasks(model)
        }
        return { template: model, sd, susp }
      } catch (error) {
        deps.disposeObject3D(model)
        throw error
      }
    }, discard).catch(error => {
      if (!signal.aborted && deps.store.glbOn) {
        console.warn('[playback] 坦克 GLB 加载失败 tank_id=' + tankId + ':', error)
        reportIssue(tankId, 'failed', error)
      }
      return null
    })
    cache.entries.set(tankId, load)
    void load.then(entry => {
      if (cache.entries.get(tankId) !== load) return
      if (entry) cache.templates++
      else cache.entries.delete(tankId)
    })
    return load
  }

  function disposeCache() {
    const old = current
    current = createModelCache()
    old.controller.abort()
    for (const promise of old.entries.values()) void promise.then(discard)
    old.entries.clear()
  }
  return { loadGlb, capture: () => current, disposeCache, reportIssue, counts: () => ({ ...slots.counts(), templates: current.templates }) }
}
