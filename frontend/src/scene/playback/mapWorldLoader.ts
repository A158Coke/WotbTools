import * as THREE from 'three'
import type { Texture } from 'three'
import { parsePlaybackGltf } from './playbackGltf.js'
import { mapStaticUrl, resolveMapKey } from '../replaySource.js'
import { isKnownMissingOptionalAsset, markOptionalAssetMissing } from '../replayMapAssets.js'
import { loadMapBases, basesForVariant } from '../mapBaseGeometry.js'
import { loadTerrain, groundLayerKeys, setupGroundTextures } from '../groundPass.js'
import { buildDecalMeshes, type DecalDoc } from './deferredDecals.js'
import { loadMapGrass } from './mapWorldGrass.js'
import { assembleMapScenery } from './mapAssets.js'
import { ASSET_CONCURRENCY, createAssetSlots, mapLimit } from './util.js'
import { assetProvider } from '../assetProvider.js'
import { replayLab } from '../../testing/bridge.js'
import { mapObserver } from '../../testing/scenarios/mapObserver.js'
import { createLoadProgress, readAssetBuffer, withAssetProgress } from '../loadProgress.js'
import { disposeTexture } from '../materialDispose.js'
import { decodeTextureFromResponse } from '../textureDecode.js'
import { anyAbortSignal, createTimeoutSignal } from './abortSignal.js'
import { getLoadDiagnostics } from './loadDiagnostics.js'
import type { MapWorldDeps, MapWorldLoadState, HeightMetaSurface } from './mapWorldLoadState.js'
import type { MapLightingData } from '../mapLighting.js'

export type MapWorldLoaderState = Pick<MapWorldLoadState, 'mapPlane' | 'terrainMesh' | 'mapScenery' | 'decalGroup' | 'decalAtlas' | 'grassLayer' | 'grassProtoScene' | 'terrainRefineMask' | 'destruct' | 'destructPickList' | 'meshOwner' | 'mapTexture' | 'mapMetaInfo' | 'heightField' | 'heightMeta' | 'waterTexDispose' | 'occlGrid' | 'annotationSurfaceGrid' | 'groundLayers' | 'currentMapKey' | 'currentMapBases' | 'envTexture' | 'envMultiplier' | 'animLayerMats' | 'waterMeshes' | 'waterLevel' | 'groundMesh' | 'WORLD_CENTER'>
const OPTIONAL_JSON_TIMEOUT_MS = 10_000
const OPTIONAL_TEX_TIMEOUT_MS = 12_000
const PROGRESS_WEIGHTS = { map: 1, terrain: 1.5, ground: 2, scenery: 6 } as const
const errorMessage = (e: unknown) => { const err = e as { message?: unknown }; return err && err.message ? err.message : e }
const debugWindow = (typeof window !== 'undefined' ? window : {}) as Window & { __terrain?: THREE.Mesh | null; __gdbg?: { layers: boolean; texs: string[]; meta: boolean; sizeM: number | null }; __destructStage?: string }
const loadTerrainTyped = loadTerrain as (a: { binUrl: string | null; metaUrl: string | null; fetchFn: (u: string) => Promise<Response>; stale: () => boolean; onDiagnostics?: ((d: Record<string, unknown>) => void) | null }) => { field: Float32Array | null; meta: HeightMetaSurface | null; metaStatus: number | null; binStatus: number | null }
const cancelBody = (resp: Response | null | undefined) => { try { void resp?.body?.cancel?.().catch(() => {}) } catch { /* ignore */ } }

export function createMapWorldLoader(deps: MapWorldDeps, st: MapWorldLoaderState, hooks: {
  resetTerrainLifecycle: () => void; invalidateTerrainLod: () => void; clearMapAssets: () => void
  applyMapLighting: (data: MapLightingData | null) => void; rebuildGround: () => void
  terrainSpanOf: () => number; maybeRebuildTerrainLod: () => void; sampleHeight: (x: number, z: number) => number
  configureDynamicFog: (track: unknown, lighting: unknown) => void; bindDynamicFog: (root: THREE.Object3D) => void
}) {
  const store = deps.store
  const { clearMapAssets, applyMapLighting, rebuildGround, terrainSpanOf, maybeRebuildTerrainLod, sampleHeight, configureDynamicFog, bindDynamicFog, invalidateTerrainLod } = hooks
  let current: AbortController | null = null
  let disposeCombinedSignal: (() => void) | null = null
  const slots = createAssetSlots(ASSET_CONCURRENCY)
  function cancelLoad() {
    current?.abort(); current = null
    disposeCombinedSignal?.(); disposeCombinedSignal = null
  }

  async function loadMapImage(
    parentSignal = deps.assetSignal?.(),
    onProgress?: (stage?: 'map-assets' | 'texture-decode' | 'scenery-build') => void,
  ) {
    cancelLoad()
    configureDynamicFog(null, null)
    current = new AbortController()
    const combinedSignal = anyAbortSignal([current.signal, parentSignal])
    disposeCombinedSignal = combinedSignal.dispose
    const signal = combinedSignal.signal
    const observation = import.meta.env.MODE === 'windows-testing'
      ? mapObserver?.world(store, signal, deps.sessionEpoch(), st, slots.counts) : undefined
    const diag = getLoadDiagnostics(parentSignal)
    let sceneryConsumed = false
    let sceneryGltfPromise: Promise<{ gltf: Awaited<ReturnType<typeof parsePlaybackGltf>> | null; error: unknown }> | null = null
    try {
      if (signal.aborted) return
      const DEBUG = deps.debug
      const perf = replayLab?.loadTimings(parentSignal, deps.perf()) ?? deps.perf()
      if (DEBUG) debugWindow.__destructStage = 'map-load'
      const epoch = deps.sessionEpoch()
      const diagnosticEpoch = perf?.epoch
      const stale = () => signal.aborted || deps.destroyed() || epoch !== deps.sessionEpoch()
      // 纯心跳续期：只续期 watchdog，不篡改 loadStage、不清空 store.assetProgress。
      const touchProgress = () => { if (!stale()) { diag?.touch(); onProgress?.() } }
      const fetchAsset = (url: string, reqSignal: AbortSignal = signal) => {
        reqSignal.throwIfAborted(); touchProgress()
        return assetProvider.fetch(url, { signal: reqSignal })
      }
      const decodeTexture = (
        resp: Response, urlHint: string,
        opts: { flipY?: boolean; signal?: AbortSignal; trackKey?: string; onBytes?: (loaded: number, total: number) => void } = {},
      ) => {
        const reqSignal = opts.signal ?? signal
        return slots.run(reqSignal, () => decodeTextureFromResponse(resp, urlHint, {
          flipY: opts.flipY ?? true, signal: reqSignal,
          onBytes: (loaded, total) => {
            if (stale()) return
            touchProgress(); opts.onBytes?.(loaded, total)
            if (opts.trackKey) diag?.updateBytes(opts.trackKey, loaded, total)
          },
        }), texture => disposeTexture(texture))
      }
      const withOptionalTimeout = async <T>(
        kind: string, url: string, timeoutMs: number,
        run: (optSignal: AbortSignal, trackKey: string | undefined) => Promise<T>,
      ): Promise<T> => {
        const timeout = createTimeoutSignal(timeoutMs, new DOMException(`Optional timeout: ${kind}`, 'TimeoutError'))
        const merged = anyAbortSignal([signal, timeout.signal])
        const trackKey = diag?.track(kind, url)
        try { return await run(merged.signal, trackKey) }
        finally { if (trackKey) diag?.finish(trackKey); merged.dispose(); timeout.dispose() }
      }
      const fetchGltf = async (url: string, onBytes?: (loaded: number, total: number) => void) => {
        const trackKey = diag?.track('map.scenery', url)
        try {
          const response = await fetchAsset(url)
          if (!response.ok) { cancelBody(response); throw new Error(`HTTP ${response.status}`) }
          const bytes = await readAssetBuffer(response, (loaded, total) => {
            if (!stale()) { onBytes?.(loaded, total); touchProgress(); if (trackKey) diag?.updateBytes(trackKey, loaded, total) }
          }, signal)
          signal.throwIfAborted()
          const parsed = replayLab?.parse(response, 'scenery.gltf')
          let success = false
          try {
            const gltf = await parsePlaybackGltf(bytes, THREE.LoaderUtils.extractUrlBase(response.url || url), signal, touchProgress)
            if (!gltf.scene) throw new Error('GLTF scene missing')
            success = true
            return gltf
          } finally { parsed?.(success) }
        } finally { if (trackKey) diag?.finish(trackKey) }
      }

      const scene = deps.getScene()
      clearMapAssets()
      const DATA_ = deps.getData()
      if (!DATA_ || !scene) return
      const Q = deps.quality()
      const mid = DATA_.meta.map_id || 0
      const mapq = mid ? ('id=' + mid) : ('name=' + encodeURIComponent(DATA_.meta.map_name || ''))
      const resolvedKey = await resolveMapKey(mapq, signal).catch(() => null)
      if (stale()) return
      st.currentMapKey = resolvedKey; store.mapKey = resolvedKey
      const basesPromise = loadMapBases(resolvedKey, signal)
      const progress = createLoadProgress((snap) => { if (!stale()) store.assetProgress = snap.fraction }, PROGRESS_WEIGHTS)
      const assetIssues: unknown[] = []
      store.assetIssues = assetIssues
      store.assetDegraded = false
      const noteAsset = (key: string, status: string, detail: unknown = '', { optional = false }: { optional?: boolean } = {}) => {
        if (stale()) return
        assetIssues.push({ key, status, detail: String(detail || '') })
        store.assetIssues = assetIssues.slice()
        if (!optional) store.assetDegraded = true
        console.warn(`[map-assets] ${key}: ${status}${detail ? ' — ' + detail : ''}`)
      }

      const mapUrl = mapStaticUrl('map', undefined, resolvedKey);
      const terrainUrl = mapStaticUrl('terrain', undefined, resolvedKey)
      const terrainMetaUrl = mapStaticUrl('terrain-meta', undefined, resolvedKey)
      const groundMetaUrl = Q.groundLayers ? mapStaticUrl('groundmeta', undefined, resolvedKey) : null
      const sceneryUrl = Q.scenery ? mapStaticUrl('scenery', undefined, resolvedKey) : null
      const deferMapTexture = Boolean(Q.groundLayers && groundMetaUrl)
      if (mapUrl && !deferMapTexture) progress.expect('map')
      if (terrainUrl) progress.expect('terrain')
      if (groundMetaUrl) progress.expect('ground')
      if (sceneryUrl) progress.expect('scenery')

      let mapTextureLoaded = false
      const loadMapTexture = async () => {
        if (mapTextureLoaded) return
        mapTextureLoaded = true
        try {
          if (!mapUrl) {
            if (perf) for (const stage of ['map.fetch', 'map.body', 'map.texture-decode-aggregate']) perf.event({ stage, status: 'skipped' }, diagnosticEpoch)
            noteAsset('map', 'missing-url', resolvedKey ? 'ground.webp URL 为空' : '未解析到资产索引 key')
          } else {
            const trackKey = diag?.track('map.ground', mapUrl)
            try {
              const mapFetchAt = perf ? performance.now() : 0
              const resp = await fetchAsset(mapUrl)
              if (perf && !stale()) perf.event({ stage: 'map.fetch', durationMs: performance.now() - mapFetchAt, status: resp.ok ? 'complete' : 'fallback' }, diagnosticEpoch)
              if (stale()) { cancelBody(resp); return }
              if (!resp.ok) {
                cancelBody(resp)
                if (perf) for (const stage of ['map.body', 'map.texture-decode-aggregate']) perf.event({ stage, status: 'skipped' }, diagnosticEpoch)
                noteAsset('map', `http-${resp.status}`, 'ground.webp 获取失败')
              } else {
                const meta = JSON.parse(resp.headers?.get('X-Map-Meta') || '{}')
                const mapDecodeAt = perf ? performance.now() : 0
                const texture = await decodeTexture(resp, mapUrl, { flipY: true, trackKey, onBytes: (loaded, total) => progress.update('map', loaded, total) })
                if (perf && !stale()) {
                  perf.event({ stage: 'map.body', durationMs: null, status: 'not-separately-measured' }, diagnosticEpoch)
                  perf.event({ stage: 'map.texture-decode-aggregate', durationMs: performance.now() - mapDecodeAt }, diagnosticEpoch)
                }
                if (stale()) { disposeTexture(texture); return }
                st.mapMetaInfo = meta; st.mapTexture = texture
                st.mapTexture.colorSpace = THREE.SRGBColorSpace
                st.mapTexture.anisotropy = Math.min(Q.anisotropy, deps.getRenderer()?.capabilities.getMaxAnisotropy() ?? 1)
                if (st.mapMetaInfo!.flip_x) { st.mapTexture.wrapS = THREE.RepeatWrapping; st.mapTexture.repeat.x = -1; st.mapTexture.offset.x = 1 }
              }
            } finally { if (trackKey) diag?.finish(trackKey) }
          }
        } catch (e) { if (perf && !stale()) perf.event({ stage: 'map.load', status: 'fallback' }, diagnosticEpoch); noteAsset('map', 'failed', errorMessage(e)) }
        if (!stale()) progress.complete('map')
      }

      // 0ms 并发启动主干 scenery.glb + 可选支路（各带独立短超时）。
      if (sceneryUrl) {
        sceneryGltfPromise = slots.run(
          signal, () => fetchGltf(sceneryUrl, (loaded, total) => progress.update('scenery', loaded, total)),
          gltf => deps.disposeObject3D(gltf.scene),
        ).then(
          (gltf) => (stale() ? (deps.disposeObject3D(gltf.scene), { gltf: null, error: null }) : { gltf, error: null }),
          (error) => ({ gltf: null, error }),
        )
      }

      const destructUrl = Q.scenery ? mapStaticUrl('destructibles', undefined, resolvedKey) : null
      const destructDocPromise = destructUrl
        ? withOptionalTimeout('map.destructibles', destructUrl, OPTIONAL_JSON_TIMEOUT_MS, async (optSignal) => {
            const r = await fetchAsset(destructUrl, optSignal)
            if (!r.ok) { cancelBody(r); noteAsset('destructibles', `http-${r.status}`, '可破坏物特性禁用', { optional: true }); return null }
            return await r.json()
          }).catch((e: unknown) => { noteAsset('destructibles', 'failed', errorMessage(e), { optional: true }); return null })
        : Promise.resolve(null)
      if (DEBUG && Q.scenery) destructDocPromise.then((d) => { if (!stale()) debugWindow.__destructStage = d ? 'doc-ok' : 'doc-missing' })

      const lmUrl = mapStaticUrl('lighting', undefined, resolvedKey)
      const lightingPromise: Promise<unknown> = lmUrl
        ? withOptionalTimeout('map.lighting', lmUrl, OPTIONAL_JSON_TIMEOUT_MS, async (optSignal) => {
            const lresp = await fetchAsset(lmUrl, optSignal)
            if (stale()) { cancelBody(lresp); return undefined }
            if (lresp.ok) {
              const L = await lresp.json() as MapLightingData | null
              if (stale()) return undefined
              applyMapLighting(L)
              if (st.envTexture && scene) scene.environmentIntensity = st.envMultiplier
              return L?.fog
            }
            cancelBody(lresp); noteAsset('lighting', `http-${lresp.status}`, '保留兜底灯光')
            return undefined
          }).catch((e: unknown) => { noteAsset('lighting', 'failed', errorMessage(e)); return undefined })
        : Promise.resolve(undefined)

      const decalUrl = mapStaticUrl('decals', undefined, resolvedKey)
      const decalMissKey = resolvedKey ? `decals:${resolvedKey}` : null
      const decalsPromise: Promise<void> = decalUrl && (!decalMissKey || !isKnownMissingOptionalAsset(decalMissKey))
        ? withOptionalTimeout('map.decals', decalUrl, OPTIONAL_JSON_TIMEOUT_MS, async (optSignal) => {
            const dresp = await fetchAsset(decalUrl, optSignal)
            if (stale()) { cancelBody(dresp); return }
            if (!dresp.ok) {
              cancelBody(dresp)
              if (dresp.status === 404 && decalMissKey) { markOptionalAssetMissing(decalMissKey); return }
              noteAsset('decals', `http-${dresp.status}`, '无贴花数据', { optional: true }); return
            }
            const doc = await dresp.json() as DecalDoc | null
            if (stale() || !doc || !Array.isArray(doc.decals) || !doc.decals.length || !doc.textures) return
            const texPath = doc.decals[0]?.texture
            const texFile = texPath ? doc.textures[texPath] : undefined
            if (!texFile) return
            const texUrl = assetProvider.url(`/map/${resolvedKey}/${texFile}`)
            const texResp = await fetchAsset(texUrl, optSignal)
            if (stale()) { cancelBody(texResp); return }
            if (!texResp.ok) { cancelBody(texResp); noteAsset('decals', `tex-http-${texResp.status}`, '贴花图集获取失败（无贴花层）'); return }
            const atlas = await decodeTexture(texResp, texUrl, { flipY: false, signal: optSignal })
            if (stale()) { disposeTexture(atlas); return }
            atlas.colorSpace = THREE.NoColorSpace; atlas.flipY = false
            const built = buildDecalMeshes(doc, atlas)
            built.group.rotation.order = 'YXZ'; built.group.rotation.set(-Math.PI / 2, Math.PI, 0)
            scene.add(built.group); st.decalGroup = built; st.decalAtlas = atlas
          }).catch((e: unknown) => { noteAsset('decals', 'failed', errorMessage(e), { optional: true }) })
        : Promise.resolve()

      const iblUrl = mapStaticUrl('ibl', undefined, resolvedKey)
      const iblMissKey = resolvedKey ? `ibl:${resolvedKey}` : null
      const iblPromise: Promise<void> = iblUrl && (!iblMissKey || !isKnownMissingOptionalAsset(iblMissKey))
        ? withOptionalTimeout('map.ibl', iblUrl, OPTIONAL_TEX_TIMEOUT_MS, async (optSignal, trackKey) => {
            const iresp = await fetchAsset(iblUrl, optSignal)
            if (stale()) { cancelBody(iresp); return }
            if (!iresp.ok) {
              cancelBody(iresp)
              if (iresp.status === 404 && iblMissKey) { markOptionalAssetMissing(iblMissKey); return }
              noteAsset('ibl', `http-${iresp.status}`, '不设环境贴图', { optional: true }); return
            }
            const tex = await decodeTexture(iresp, iblUrl, { flipY: true, signal: optSignal, trackKey })
            if (stale()) { disposeTexture(tex); return }
            tex.mapping = THREE.EquirectangularReflectionMapping; tex.colorSpace = THREE.SRGBColorSpace
            st.envTexture = tex; scene.environment = tex; scene.environmentIntensity = st.envMultiplier
          }).catch((e: unknown) => { noteAsset('ibl', 'failed', errorMessage(e), { optional: true }) })
        : Promise.resolve()

      const eagerMapPromise = !deferMapTexture ? loadMapTexture() : Promise.resolve()
      observation?.track(eagerMapPromise, basesPromise, lightingPromise, decalsPromise, iblPromise, destructDocPromise)

      const terrainTrackKeys: string[] = []
      try {
        const { field, meta: tmeta, metaStatus, binStatus } = await loadTerrainTyped({
          binUrl: terrainUrl, metaUrl: terrainMetaUrl,
          fetchFn: async (u: string) => {
            const tk = diag?.track('map.terrain', u)
            if (tk) terrainTrackKeys.push(tk)
            const r = await fetchAsset(u)
            if (!r) { if (tk) diag?.finish(tk); return r }
            if (!r.ok) { cancelBody(r); if (tk) diag?.finish(tk); return r }
            if (!r.body) return r
            return withAssetProgress(r, (loaded, total) => {
              if (stale()) return
              touchProgress()
              if (u.includes('terrain')) progress.update('terrain', loaded, total)
              if (tk) diag?.updateBytes(tk, loaded, total)
            }, signal)
          },
          stale,
          onDiagnostics: perf ? (event: Record<string, unknown>) => { if (!stale()) perf.event(event, diagnosticEpoch) } : undefined,
        })
        if (stale()) return
        if (field && Number.isFinite(Number(tmeta?.size)) && tmeta?.terrainLayout !== undefined) {
          st.heightMeta = tmeta; st.heightField = field; deps.constrainFreeCameraAltitude()
        } else if (field) noteAsset('terrain', 'incomplete-meta', '忽略高度场（回退 2D）')
        else if (metaStatus === 404 && binStatus === 404) noteAsset('terrain', 'missing', 'terrain.json + terrain.u16.bin 均 404（2D 回退）')
        else noteAsset('terrain', 'unavailable', `meta=${metaStatus} bin=${binStatus}（回退 2D）`)
      } catch (e) { if (perf && !stale()) perf.event({ stage: 'terrain.load', status: 'fallback' }, diagnosticEpoch); noteAsset('terrain', 'failed', errorMessage(e)) }
      finally { for (const tk of terrainTrackKeys) diag?.finish(tk) }
      if (stale()) return
      observation?.terrain()
      progress.complete('terrain')

      if (Q.groundLayers) try {
        if (!groundMetaUrl) {
          noteAsset('groundLayers', 'missing-url', '跳过分层地表（回退烘焙底图）', { optional: true })
        } else {
          const mresp = await fetchAsset(groundMetaUrl)
          if (stale()) { cancelBody(mresp); return }
          if (mresp.ok) {
            const L = await mresp.json()
            if (stale()) return
            const need = groundLayerKeys(L);
            const texs: Record<string, Texture> = {}
            let texDone = 0
            const loaded = await mapLimit(need, ASSET_CONCURRENCY, async (k) => {
              if (stale()) return false
              let okOne = false
              const texUrl = mapStaticUrl('groundtex', k, resolvedKey)
              const tk = texUrl ? diag?.track('map.groundLayer', texUrl) : undefined
              try {
                if (texUrl) {
                  const r = await fetchAsset(texUrl)
                  if (stale()) { cancelBody(r); return false }
                  if (r.ok) {
                    const t = await decodeTexture(r, texUrl, { flipY: true, trackKey: tk })
                    if (stale()) disposeTexture(t); else { texs[k] = t; okOne = true }
                  } else cancelBody(r)
                }
              } catch { okOne = false }
              finally { if (tk) diag?.finish(tk) }
              progress.update('ground', ++texDone, need.length)
              return okOne
            }, stale)
            if (stale()) { for (const k in texs) disposeTexture(texs[k]); return }
            const ok = loaded.every(Boolean)
            if (!ok) noteAsset('groundLayers', 'incomplete', '部分分层纹理缺失（回退烘焙底图）')
            if (ok) {
              const ani = Math.min(Q.anisotropy, deps.getRenderer()?.capabilities.getMaxAnisotropy() ?? 1);
              setupGroundTextures(texs, ani);
              st.groundLayers = { layers: L, texs };
            } else for (const k in texs) disposeTexture(texs[k])
          } else { cancelBody(mresp); noteAsset('groundLayers', `http-${mresp.status}`, 'ground.layers.json 获取失败（回退烘焙底图）', { optional: true }) }
        }
      } catch (e) { noteAsset('groundLayers', 'failed', errorMessage(e), { optional: true }) }
      if (stale()) return
      progress.complete('ground')
      await eagerMapPromise
      if (stale()) return
      if (deferMapTexture && (!st.groundLayers || !st.heightField)) {
        await loadMapTexture()
        if (stale()) return
      } else if (deferMapTexture && perf) {
        for (const stage of ['map.fetch', 'map.body', 'map.texture-decode-aggregate']) perf.event({ stage, status: 'skipped' }, diagnosticEpoch)
      }
      if (DEBUG) debugWindow.__gdbg = { layers: !!st.groundLayers, texs: st.groundLayers ? Object.keys(st.groundLayers.texs) : [], meta: !!st.mapMetaInfo, sizeM: st.mapMetaInfo?.size_m ?? null }
      try { rebuildGround() } catch (e) {
        noteAsset('groundLayers', 'invalid', errorMessage(e))
        if (st.groundLayers) { for (const k in st.groundLayers.texs) disposeTexture(st.groundLayers.texs[k]); st.groundLayers = null }
        if (deferMapTexture && !st.mapTexture && mapUrl) await loadMapTexture()
        if (stale()) return
        try { rebuildGround() } catch (e2) { console.warn('地面重建回退失败（保留 2D 底图）:', e2) }
      }

      const [fogLighting, geometry] = await Promise.all([lightingPromise, basesPromise])
      if (stale()) return
      st.currentMapBases = geometry
      if (Q.scenery) try {
        if (!sceneryUrl || !sceneryGltfPromise) noteAsset('scenery', 'missing-url', '未配置资产面/未命中索引（无场景 GLB）')
        else {
          const outcome = await sceneryGltfPromise
          sceneryConsumed = true
          if (outcome.error) throw outcome.error
          const gltf = outcome.gltf
          if (!gltf || stale()) { if (gltf) deps.disposeObject3D(gltf.scene); return }
          diag?.setSubstage('scenery-build'); onProgress?.('scenery-build')
          let mounted = false
          const asm = await assembleMapScenery(gltf, {
            DATA: DATA_, Q, DEBUG,
            camera: deps.getCamera(), renderer: deps.getRenderer()!, scene, controls: deps.getControls(), terrainMesh: st.terrainMesh,
            groundLayers: st.groundLayers, heightField: st.heightField, heightMeta: st.heightMeta, terrainSpan: terrainSpanOf(),
            stale, disposeObject3D: deps.disposeObject3D, noteAsset, sampleHeight, onProgress: touchProgress,
            onBeforeMount: (group) => { configureDynamicFog(gltf.scene.userData.dynamicFog, fogLighting); bindDynamicFog(group) },
            onRefineMaskBuilt: (mask) => { st.terrainRefineMask = mask; invalidateTerrainLod(); maybeRebuildTerrainLod() },
            onSceneryMounted: (group, waterTex) => { mounted = true; st.mapScenery = group; if (waterTex) st.waterTexDispose = waterTex },
            destructDocPromise,
          }).catch(error => {
            if (!mounted) deps.disposeObject3D(gltf.scene, new Set(Object.values(st.groundLayers?.texs ?? {})))
            throw error
          })
          if (asm.stale || stale()) return
          touchProgress()
          const w = asm.writes
          if ('waterTexDispose' in w) st.waterTexDispose = w.waterTexDispose!
          if ('animLayerMats' in w) st.animLayerMats = w.animLayerMats!
          if ('variantLabel' in w) st.currentMapBases = basesForVariant(geometry, w.variantLabel)
          if ('mapScenery' in w) st.mapScenery = w.mapScenery!
          configureDynamicFog(gltf.scene.userData.dynamicFog, fogLighting)
          if ('waterMeshes' in w) st.waterMeshes = w.waterMeshes || []
          if ('waterLevel' in w) st.waterLevel = w.waterLevel ?? null
          if ('terrainRefineMask' in w) st.terrainRefineMask = w.terrainRefineMask
          if ('occlGrid' in w) st.occlGrid = w.occlGrid!
          if ('annotationSurfaceGrid' in w) st.annotationSurfaceGrid = w.annotationSurfaceGrid
          st.destructPickList = w.destructPickList!; st.meshOwner = w.meshOwner!; st.destruct = w.destruct!
        }
      } catch (e) { if (stale()) return; console.warn('场景模型加载失败（忽略）:', e); noteAsset('scenery', 'failed', errorMessage(e)) }

      await Promise.all([decalsPromise, iblPromise])
      if (stale()) return
      const grassBudget = deps.grassInstanceBudget()
      if (grassBudget > 0) {
        const grassLoad = loadMapGrass(deps, {
          fetchAsset: (u) => fetchAsset(u),
          loadGltf: url => slots.run(signal, () => fetchGltf(url), gltf => deps.disposeObject3D(gltf.scene)),
          grassBudget, resolvedKey, stale, scene, sampleHeight, hasHeightField: () => !!st.heightField,
          noteAsset, publish: (layer, prototype) => {
            st.grassLayer = layer; st.grassProtoScene = prototype
            st.animLayerMats.push(...layer.materials); bindDynamicFog(layer.group)
          },
        })
        if (grassLoad) await grassLoad
      }
      if (stale()) return
      observation?.scenery()
      progress.complete('scenery')
    } finally {
      observation?.done()
      if (!sceneryConsumed && sceneryGltfPromise) {
        void sceneryGltfPromise.then((res) => { if (!sceneryConsumed && res.gltf) deps.disposeObject3D(res.gltf.scene) })
      }
    }
  }
  return { loadMapImage, cancelLoad, assetCounts: slots.counts }
}
