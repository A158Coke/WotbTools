import type { Mesh, Object3D } from 'three'
import { parsePlaybackGltf } from './playbackGltf.js'
import { neutralizeDefaultMetalness, dropDuplicateGunMasks } from '../glbRig.js'
import { assetProvider } from '../assetProvider.js'
import { combineAbortSignals } from '../../utils/abortSignal.js'
import { ASSET_CONCURRENCY, createAssetSlots } from './util.js'
import type { GlbStaticData } from './glbParts.js'
import type { GlbCacheEntry, SuspensionJson, VehicleRuntimeDeps } from './vehicleRuntimeTypes.js'

function configureVehicleMeshShadows(model: Object3D) {
  model.traverse(node => {
    const mesh = node as Mesh
    if (!mesh.isMesh) return
    mesh.castShadow = true
    mesh.receiveShadow = true
  })
}

function createModelCache() {
  return {
    controller: new AbortController(),
    templates: 0,
    entries: new Map<number, Promise<GlbCacheEntry | null>>(),
    trackDamage: new Map<number, Promise<Object3D | null>>(),
  }
}

export function createVehicleModelAssets(deps: VehicleRuntimeDeps) {
  const slots = createAssetSlots(ASSET_CONCURRENCY)
  // Optional sidecars must never occupy the slots the intact vehicle models need.
  const trackSlots = createAssetSlots(2)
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
      const metadata = new AbortController()
      const metadataCombined = combineAbortSignals([signal, metadata.signal])
      const init = { signal: metadataCombined.signal }
      let modelBytes: PromiseSettledResult<Uint8Array>
      let staticData: PromiseSettledResult<GlbStaticData | null>
      let suspension: PromiseSettledResult<SuspensionJson | null>
      try {
        ;[modelBytes, staticData, suspension] = await Promise.allSettled([
          assetProvider.bytes(`/glb/${tankId}/model.glb`, { signal }, onProgress).catch(error => { metadata.abort(); throw error }),
          assetProvider.json<GlbStaticData | null>(`/tank/${tankId}.json`, init),
          assetProvider.json<SuspensionJson | null>(`/suspension/${tankId}.json`, init),
        ])
      } finally {
        metadataCombined.dispose()
      }
      signal.throwIfAborted()
      if (modelBytes.status === 'rejected') throw modelBytes.reason
      const bytes = modelBytes.value
      const sd = staticData.status === 'fulfilled' ? staticData.value : null
      const susp = suspension.status === 'fulfilled' ? suspension.value : null
      const base = assetProvider.url(`/glb/${tankId}/`)
      const { scene: model } = await parsePlaybackGltf(bytes.buffer as ArrayBuffer, base, signal, onProgress)
      try {
        model.scale.setScalar(1)
        configureVehicleMeshShadows(model)
        neutralizeDefaultMetalness(model)
        dropDuplicateGunMasks(model)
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

  const discardTrack = (model: Object3D | null) => { if (model) deps.disposeObject3D(model) }

  function loadTrackDamage(tankId: number, cache: ReturnType<typeof createModelCache>, signal: AbortSignal) {
    if (signal.aborted || cache !== current) return Promise.resolve(null)
    const cached = cache.trackDamage.get(tankId)
    if (cached) return cached
    const timeoutMs = deps.trackDamageTimeoutMs ?? 10_000
    let timedOut = false
    const load = trackSlots.run(signal, async () => {
      // The budget starts once this load owns a slot, so a stuck request can never keep the
      // queue behind it waiting forever; the timeout only cancels this sidecar, not the session.
      const timeout = new AbortController()
      const timer = setTimeout(() => {
        timedOut = true
        timeout.abort(new DOMException('Track damage timed out', 'TimeoutError'))
      }, timeoutMs)
      const loadCombined = combineAbortSignals([signal, timeout.signal])
      const loadSignal = loadCombined.signal
      try {
        const bytes = await assetProvider.bytes(`/glb/${tankId}/track_damage.glb`, { signal: loadSignal })
        const base = assetProvider.url(`/glb/${tankId}/`)
        const { scene: model } = await parsePlaybackGltf(bytes.buffer as ArrayBuffer, base, loadSignal)
        try {
          configureVehicleMeshShadows(model)
          neutralizeDefaultMetalness(model)
          return model
        } catch (error) {
          discardTrack(model)
          throw error
        }
      } finally {
        clearTimeout(timer)
        loadCombined.dispose()
      }
    }, discardTrack).catch(() => null)
    cache.trackDamage.set(tankId, load)
    void load.then(() => {
      if ((signal.aborted || timedOut) && cache.trackDamage.get(tankId) === load) cache.trackDamage.delete(tankId)
    })
    return load
  }

  function disposeCache() {
    const old = current
    current = createModelCache()
    old.controller.abort()
    for (const promise of old.entries.values()) void promise.then(discard)
    old.entries.clear()
    for (const promise of old.trackDamage.values()) void promise.then(discardTrack)
    old.trackDamage.clear()
  }
  return { loadGlb, loadTrackDamage, capture: () => current, disposeCache, reportIssue, counts: () => ({ ...slots.counts(), templates: current.templates }) }
}
