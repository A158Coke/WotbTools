import type { Mesh, Object3D } from 'three'
import { parsePlaybackGltf } from './playbackGltf.js'
import { neutralizeDefaultMetalness, dropDuplicateGunMasks } from '../glbRig.js'
import { assetProvider } from '../assetProvider.js'
import { fetchSuspensionJsonCached, fetchTankJsonCached } from '../agentData.js'
import { anyAbortSignal, createTimeoutSignal } from './abortSignal.js'
import { loadGunEffectIndex, type GunEffectIndex } from './gunEffectAssets.js'
import { ASSET_CONCURRENCY, createAssetSlots } from './util.js'
import type { GlbStaticData } from './glbParts.js'
import type { GlbCacheEntry, SuspensionJson, VehicleRuntimeDeps } from './vehicleRuntimeTypes.js'

export const MAX_VEHICLE_TEMPLATES = 28
export const MAX_TRACK_TEMPLATES = 16
const MAX_MISSING_TRACK_KEYS = 128

function configureVehicleMeshShadows(model: Object3D) {
  model.traverse(node => {
    const mesh = node as Mesh
    if (!mesh.isMesh) return
    mesh.castShadow = true
    mesh.receiveShadow = true
  })
}

function templateKey(tankId: number, file: string): string {
  try {
    if (typeof assetProvider.url === 'function') {
      const resolved = assetProvider.url(`/glb/${tankId}/${file}`)
      if (resolved) return resolved
    }
  } catch { /* assetBase 未配置时退回逻辑路径 */ }
  return `${tankId}:${file}`
}

function isHttp404(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /\bHTTP\s*404\b/i.test(message) || /^\s*404\b/.test(message)
}

function touchLru<V>(map: Map<string, V>, key: string): V | undefined {
  if (!map.has(key)) return undefined
  const value = map.get(key)!
  map.delete(key)
  map.set(key, value)
  return value
}

function evictLru<V>(map: Map<string, V>, max: number, onEvict: (value: V) => void) {
  while (map.size > max) {
    const oldestKey = map.keys().next().value
    if (oldestKey === undefined) break
    const oldestValue = map.get(oldestKey)!
    map.delete(oldestKey)
    onEvict(oldestValue)
  }
}

interface SessionAssetScope {
  controller: AbortController
  inflightGlb: Map<string, Promise<GlbCacheEntry | null>>
  inflightTrack: Map<string, Promise<Object3D | null>>
  gunIndex: Promise<GunEffectIndex | null> | null
}

function createSessionScope(): SessionAssetScope {
  return {
    controller: new AbortController(),
    inflightGlb: new Map(),
    inflightTrack: new Map(),
    gunIndex: null,
  }
}

export function createVehicleModelAssets(deps: VehicleRuntimeDeps) {
  const slots = createAssetSlots(ASSET_CONCURRENCY)
  // Optional sidecars must never occupy the slots the intact vehicle models need.
  const trackSlots = createAssetSlots(2)
  const vehicleTemplates = new Map<string, GlbCacheEntry>()
  const trackTemplates = new Map<string, Object3D>()
  const missingTrackDamage = new Set<string>()
  let cacheEpoch = 0
  let current = createSessionScope()

  function reportIssue(tankId: number, status: string, detail: unknown) {
    const key = 'vehicle-' + tankId
    const issues = (deps.store.assetIssues ?? []).filter(issue => issue.key !== key)
    deps.store.assetIssues = [...issues, { key, status, detail: String(detail).slice(0, 200) }]
    deps.store.assetDegraded = true
    if (deps.store.loadStage === 'ready') deps.store.loadStage = 'degraded'
  }

  const discard = (entry: GlbCacheEntry | null) => { if (entry) deps.disposeObject3D(entry.template) }
  const discardTrack = (model: Object3D | null) => { if (model) deps.disposeObject3D(model) }

  function recordMissingTrack(key: string) {
    missingTrackDamage.delete(key)
    missingTrackDamage.add(key)
    while (missingTrackDamage.size > MAX_MISSING_TRACK_KEYS) {
      const oldest = missingTrackDamage.keys().next().value
      if (oldest === undefined) break
      missingTrackDamage.delete(oldest)
    }
  }

  function loadGlb(tankId: number, session = current, signal = session.controller.signal, onProgress?: () => void): Promise<GlbCacheEntry | null> {
    if (signal.aborted || session !== current) return Promise.resolve(null)
    const key = templateKey(tankId, 'model.glb')
    const hit = touchLru(vehicleTemplates, key)
    if (hit) return Promise.resolve(hit)
    const pending = session.inflightGlb.get(key)
    if (pending) return pending

    const myEpoch = cacheEpoch
    const linked = anyAbortSignal(signal === session.controller.signal ? [signal] : [session.controller.signal, signal])
    const runSignal = linked.signal
    let load!: Promise<GlbCacheEntry | null>
    const clearInflight = () => {
      if (session.inflightGlb.get(key) === load) session.inflightGlb.delete(key)
    }
    runSignal.addEventListener('abort', clearInflight, { once: true })

    load = slots.run(runSignal, async () => {
      const metadata = new AbortController()
      const metaLinked = anyAbortSignal([runSignal, metadata.signal])
      let modelBytes: PromiseSettledResult<Uint8Array>
      let staticData: PromiseSettledResult<GlbStaticData | null>
      let suspension: PromiseSettledResult<SuspensionJson | null>
      try {
        ;[modelBytes, staticData, suspension] = await Promise.allSettled([
          assetProvider.bytes(`/glb/${tankId}/model.glb`, { signal: runSignal }, onProgress).catch(error => { metadata.abort(); throw error }),
          fetchTankJsonCached<GlbStaticData | null>(tankId, metaLinked.signal),
          fetchSuspensionJsonCached<SuspensionJson | null>(tankId, metaLinked.signal),
        ])
      } finally {
        metaLinked.dispose()
      }
      runSignal.throwIfAborted()
      if (modelBytes.status === 'rejected') throw modelBytes.reason
      const bytes = modelBytes.value
      const sd = staticData.status === 'fulfilled' ? staticData.value : null
      const susp = suspension.status === 'fulfilled' ? suspension.value : null
      const base = assetProvider.url(`/glb/${tankId}/`)
      const { scene: model } = await parsePlaybackGltf(bytes.buffer as ArrayBuffer, base, runSignal, onProgress)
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
    }, discard).then(entry => {
      if (!entry) return null
      if (myEpoch !== cacheEpoch || session !== current || runSignal.aborted) {
        discard(entry)
        return null
      }
      const existing = touchLru(vehicleTemplates, key)
      if (existing) {
        if (existing !== entry) discard(entry)
        return existing
      }
      vehicleTemplates.set(key, entry)
      evictLru(vehicleTemplates, MAX_VEHICLE_TEMPLATES, discard)
      return entry
    }, error => {
      if (!runSignal.aborted && deps.store.glbOn) {
        console.warn('[playback] 坦克 GLB 加载失败 tank_id=' + tankId + ':', error)
        reportIssue(tankId, 'failed', error)
      }
      return null
    }).finally(() => {
      runSignal.removeEventListener('abort', clearInflight)
      clearInflight()
      linked.dispose()
    })

    session.inflightGlb.set(key, load)
    return load
  }

  function loadTrackDamage(tankId: number, session: SessionAssetScope, signal: AbortSignal): Promise<Object3D | null> {
    if (signal.aborted || session !== current) return Promise.resolve(null)
    const key = templateKey(tankId, 'track_damage.glb')
    const hit = touchLru(trackTemplates, key)
    if (hit) return Promise.resolve(hit)
    if (missingTrackDamage.has(key)) return Promise.resolve(null)
    const pending = session.inflightTrack.get(key)
    if (pending) return pending

    const myEpoch = cacheEpoch
    const timeoutMs = deps.trackDamageTimeoutMs ?? 10_000
    const linked = anyAbortSignal(signal === session.controller.signal ? [signal] : [session.controller.signal, signal])
    const runSignal = linked.signal
    let timedOut = false
    let load!: Promise<Object3D | null>
    const clearInflight = () => {
      if (session.inflightTrack.get(key) === load) session.inflightTrack.delete(key)
    }
    runSignal.addEventListener('abort', clearInflight, { once: true })

    load = trackSlots.run(runSignal, async () => {
      // The budget starts once this load owns a slot, so a stuck request can never keep the
      // queue behind it waiting forever; the timeout only cancels this sidecar, not the session.
      const timeout = createTimeoutSignal(timeoutMs, new DOMException('Track damage timed out', 'TimeoutError'))
      const loadLinked = anyAbortSignal([runSignal, timeout.signal])
      try {
        const bytes = await assetProvider.bytes(`/glb/${tankId}/track_damage.glb`, { signal: loadLinked.signal })
        const base = assetProvider.url(`/glb/${tankId}/`)
        const { scene: model } = await parsePlaybackGltf(bytes.buffer as ArrayBuffer, base, loadLinked.signal)
        try {
          configureVehicleMeshShadows(model)
          neutralizeDefaultMetalness(model)
          return model
        } catch (error) {
          discardTrack(model)
          throw error
        }
      } catch (error) {
        if (timeout.signal.aborted) timedOut = true
        throw error
      } finally {
        loadLinked.dispose()
        timeout.dispose()
      }
    }, discardTrack).then(model => {
      if (!model) return null
      if (myEpoch !== cacheEpoch || session !== current || runSignal.aborted) {
        discardTrack(model)
        return null
      }
      const existing = touchLru(trackTemplates, key)
      if (existing) {
        if (existing !== model) discardTrack(model)
        return existing
      }
      trackTemplates.set(key, model)
      evictLru(trackTemplates, MAX_TRACK_TEMPLATES, discardTrack)
      return model
    }, error => {
      if (!runSignal.aborted && !timedOut && myEpoch === cacheEpoch && isHttp404(error)) {
        recordMissingTrack(key)
      }
      return null
    }).finally(() => {
      runSignal.removeEventListener('abort', clearInflight)
      clearInflight()
      linked.dispose()
    })

    session.inflightTrack.set(key, load)
    return load
  }

  function loadGunEffects(session: SessionAssetScope, signal: AbortSignal): Promise<GunEffectIndex | null> {
    if (signal.aborted || session !== current) return Promise.resolve(null)
    if (session.gunIndex) return session.gunIndex
    const linked = anyAbortSignal(signal === session.controller.signal ? [signal] : [session.controller.signal, signal])
    let req!: Promise<GunEffectIndex | null>
    const clear = () => { if (session.gunIndex === req) session.gunIndex = null }
    linked.signal.addEventListener('abort', clear, { once: true })
    req = loadGunEffectIndex(linked.signal).then(res => {
      if (!res) clear()
      return res
    }).finally(() => {
      linked.signal.removeEventListener('abort', clear)
      linked.dispose()
    })
    session.gunIndex = req
    return req
  }

  function resetSessionCache() {
    const old = current
    current = createSessionScope()
    old.controller.abort()
    old.inflightGlb.clear()
    old.inflightTrack.clear()
    old.gunIndex = null
    evictLru(vehicleTemplates, MAX_VEHICLE_TEMPLATES, discard)
    evictLru(trackTemplates, MAX_TRACK_TEMPLATES, discardTrack)
  }

  function disposeCache() {
    cacheEpoch++
    const old = current
    current = createSessionScope()
    old.controller.abort()
    old.inflightGlb.clear()
    old.inflightTrack.clear()
    old.gunIndex = null
    for (const entry of vehicleTemplates.values()) discard(entry)
    vehicleTemplates.clear()
    for (const model of trackTemplates.values()) discardTrack(model)
    trackTemplates.clear()
    missingTrackDamage.clear()
  }

  function counts() {
    const main = slots.counts()
    const track = trackSlots.counts()
    return {
      active: main.active + track.active,
      waiting: main.waiting + track.waiting,
      draining: main.draining + track.draining,
      templates: vehicleTemplates.size,
    }
  }

  return {
    loadGlb,
    loadTrackDamage,
    loadGunEffects,
    capture: () => current,
    resetSessionCache,
    disposeCache,
    reportIssue,
    counts,
  }
}
