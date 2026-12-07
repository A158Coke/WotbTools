import * as THREE from 'three'
import type { Texture } from 'three'
import { parsePlaybackGltf } from './playbackGltf.js'
import { mapStaticUrl, resolveMapKey } from '../replaySource.js'
import { mapBases } from '../../data/mapBases.js'
import { basesForVariant, type MapBasesEntry } from './bases.js'
import { loadTerrain, groundLayerKeys, setupGroundTextures } from '../groundPass.js'
import { buildDecalMeshes, type DecalDoc } from './deferredDecals.js'
import { loadMapGrass } from './mapWorldGrass.js'
import { assembleMapScenery } from './mapAssets.js'
import { ASSET_CONCURRENCY, createAssetSlots, mapLimit } from './util.js'
import { assetProvider } from '../assetProvider.js'
import { combineAbortSignals } from '../../utils/abortSignal.js'
import { createLoadProgress, readAssetBuffer } from '../loadProgress.js'
import type { MapWorldDeps, MapWorldLoadState, HeightMetaSurface } from './mapWorldLoadState.js'
import type { MapLightingData } from '../mapLighting.js'

export type MapWorldLoaderState = Pick<MapWorldLoadState, 'mapPlane' | 'terrainMesh' | 'mapScenery' | 'decalGroup' | 'decalAtlas' | 'grassLayer' | 'grassProtoScene' | 'terrainRefineMask' | 'destruct' | 'destructPickList' | 'meshOwner' | 'mapTexture' | 'mapMetaInfo' | 'heightField' | 'heightMeta' | 'waterTexDispose' | 'occlGrid' | 'annotationSurfaceGrid' | 'groundLayers' | 'currentMapKey' | 'currentMapBases' | 'envTexture' | 'envMultiplier' | 'animLayerMats' | 'waterMeshes' | 'waterLevel' | 'groundMesh' | 'WORLD_CENTER'>
const errorMessage = (e: unknown) => { const err = e as { message?: unknown }; return err && err.message ? err.message : e }
const debugWindow = (typeof window !== 'undefined' ? window : {}) as Window & { __terrain?: THREE.Mesh | null; __gdbg?: { layers: boolean; texs: string[]; meta: boolean; sizeM: number | null }; __destructStage?: string }
const loadTerrainTyped = loadTerrain as (a: { binUrl: string | null; metaUrl: string | null; fetchFn: (u: string) => Promise<Response>; stale: () => boolean; onDiagnostics?: ((d: Record<string, unknown>) => void) | null }) => { field: Float32Array | null; meta: HeightMetaSurface | null; metaStatus: number | null; binStatus: number | null }
export function createMapWorldLoader(deps: MapWorldDeps, st: MapWorldLoaderState, hooks: { resetTerrainLifecycle: () => void; invalidateTerrainLod: () => void; applyMapLighting: (data: MapLightingData | null) => void; rebuildGround: () => void; terrainSpanOf: () => number; maybeRebuildTerrainLod: () => void; sampleHeight: (x: number, z: number) => number
  configureDynamicFog: (track: unknown, lighting: unknown) => void
  bindDynamicFog: (root: THREE.Object3D) => void
}) {
  const store = deps.store
  const { resetTerrainLifecycle, invalidateTerrainLod, applyMapLighting, rebuildGround, terrainSpanOf, maybeRebuildTerrainLod, sampleHeight, configureDynamicFog, bindDynamicFog } = hooks
  let current: AbortController | null = null
  const slots = createAssetSlots(ASSET_CONCURRENCY)
  function cancelLoad() { current?.abort(); current = null }

  async function loadMapImage(parentSignal = deps.assetSignal?.(), onProgress?: (stage: 'map-assets' | 'texture-decode' | 'scenery-build') => void) {
    cancelLoad()
    configureDynamicFog(null, null)
    current = new AbortController()
    const combined = parentSignal ? combineAbortSignals([current.signal, parentSignal]) : null
    const signal = combined ? combined.signal : current.signal
    let pendingDestruct: Promise<unknown> | null = null
    try {
      if (signal.aborted) return
    let decoding = 0
    const heartbeat = () => { if (!stale()) onProgress?.(decoding ? 'texture-decode' : 'map-assets') }
    const fetchAsset = (url: string) => {
      signal.throwIfAborted()
      heartbeat()
      return assetProvider.fetch(url, { signal })
    }
    const loadTexture = (blob: Blob) => slots.run(signal, async () => {
      const url = URL.createObjectURL(blob)
      decoding++
      heartbeat()
      try { return await new THREE.TextureLoader().loadAsync(url) }
      finally { URL.revokeObjectURL(url); decoding--; heartbeat() }
    }, texture => texture.dispose())
    const fetchGltf = async (url: string, onBytes?: (loaded: number, total: number) => void) => {
      const response = await fetchAsset(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const bytes = await readAssetBuffer(response, (loaded, total) => {
        if (!stale()) { onBytes?.(loaded, total); heartbeat() }
      })
      signal.throwIfAborted()
      const base = THREE.LoaderUtils.extractUrlBase(response.url || url)
      const gltf = await parsePlaybackGltf(bytes, base, signal, heartbeat)
      if (!gltf.scene) throw new Error('GLTF scene missing')
      return gltf
    }
    const DEBUG = deps.debug
    const perf = deps.perf()
    if (DEBUG) debugWindow.__destructStage = 'map-load';
    const epoch = deps.sessionEpoch();
    const diagnosticEpoch = perf?.epoch;
    const stale = () => signal.aborted || deps.destroyed() || epoch !== deps.sessionEpoch();
    const scene = deps.getScene()
    if (st.mapPlane) { scene?.remove(st.mapPlane); st.mapPlane = null; }
    if (st.terrainMesh) { scene?.remove(st.terrainMesh); st.terrainMesh = null; if (DEBUG) debugWindow.__terrain = null; }
    if (st.mapScenery) { scene?.remove(st.mapScenery); st.mapScenery = null; }
    if (st.decalGroup) { scene?.remove(st.decalGroup.group); st.decalGroup.dispose(); st.decalGroup = null; }
    if (st.decalAtlas) { st.decalAtlas.dispose(); st.decalAtlas = null; }
    if (st.grassLayer) { scene?.remove(st.grassLayer.group); st.grassLayer.dispose(); st.grassLayer = null; }
    if (st.grassProtoScene) { deps.disposeObject3D(st.grassProtoScene); st.grassProtoScene = null; }
    st.terrainRefineMask = null;
    st.destruct = null;
    st.destructPickList = null;
    st.meshOwner = null;
    st.mapTexture = null; st.mapMetaInfo = null; st.heightField = null; st.heightMeta = null;
    if (st.waterTexDispose) { st.waterTexDispose.dispose(); st.waterTexDispose = null; }
    invalidateTerrainLod();
    resetTerrainLifecycle();
    st.occlGrid = null;
    st.annotationSurfaceGrid = null;
    st.groundLayers = null;
    const DATA_ = deps.getData()
    if (!DATA_ || !scene) return
    const Q = deps.quality()
    const mid = DATA_.meta.map_id || 0;
    const mapq = mid ? ('id=' + mid) : ('name=' + encodeURIComponent(DATA_.meta.map_name || ''));
    const resolvedKey = await resolveMapKey(mapq).catch(() => null);
    if (stale()) return;
    st.currentMapKey = resolvedKey;
    store.mapKey = resolvedKey;
    const mapBasesTable = mapBases as Record<string, unknown>;
    st.currentMapBases = resolvedKey ? (mapBasesTable[resolvedKey] || null) : null;
    const progress = createLoadProgress((snap) => { if (!stale()) store.assetProgress = snap.fraction; });
    const assetIssues: unknown[] = [];
    store.assetIssues = assetIssues;
    store.assetDegraded = false;
    const noteAsset = (key: string, status: string, detail: unknown = '', { optional = false }: { optional?: boolean } = {}) => {
      if (stale()) return;
      const issue = { key, status, detail: String(detail || '') };
      assetIssues.push(issue);
      store.assetIssues = assetIssues.slice();
      if (!optional) store.assetDegraded = true;
      console.warn(`[map-assets] ${key}: ${status}${detail ? ' — ' + detail : ''}`);
    };
    const mapUrlPlanned = mapStaticUrl('map', undefined, resolvedKey);
    if (mapUrlPlanned) progress.expect('map');
    if (mapStaticUrl('terrain', undefined, resolvedKey)) progress.expect('terrain');
    if (Q.groundLayers && mapStaticUrl('groundmeta', undefined, resolvedKey)) progress.expect('ground');
    if (Q.scenery && mapStaticUrl('scenery', undefined, resolvedKey)) progress.expect('scenery');
    try {
      const mapUrl = mapStaticUrl('map', undefined, resolvedKey);
      if (!mapUrl) {
        if (perf) for (const stage of ['map.fetch', 'map.body', 'map.texture-decode-aggregate']) perf.event({ stage, status: 'skipped' }, diagnosticEpoch);
        noteAsset('map', 'missing-url', resolvedKey ? 'ground.webp URL 为空' : '未解析到资产索引 key');
      } else {
        const mapFetchAt = perf ? performance.now() : 0;
        const resp = await fetchAsset(mapUrl);
        if (perf && !stale()) perf.event({ stage: 'map.fetch', durationMs: performance.now() - mapFetchAt, status: resp.ok ? 'complete' : 'fallback' }, diagnosticEpoch);
        if (stale()) return;
        if (!resp.ok) {
          if (perf) for (const stage of ['map.body', 'map.texture-decode-aggregate']) perf.event({ stage, status: 'skipped' }, diagnosticEpoch);
          noteAsset('map', `http-${resp.status}`, 'ground.webp 获取失败');
        } else {
          const meta = JSON.parse(resp.headers.get('X-Map-Meta') || '{}');
          const mapBodyAt = perf ? performance.now() : 0;
          const blob = await resp.blob();
          if (perf && !stale()) perf.event({ stage: 'map.body', durationMs: performance.now() - mapBodyAt }, diagnosticEpoch);
          if (stale()) return;
          const mapDecodeAt = perf ? performance.now() : 0;
          const texture = await loadTexture(blob);
          if (perf && !stale()) perf.event({ stage: 'map.texture-decode-aggregate', durationMs: performance.now() - mapDecodeAt }, diagnosticEpoch);
          if (stale()) { texture?.dispose(); return; }
          st.mapMetaInfo = meta;
          st.mapTexture = texture;
          st.mapTexture!.colorSpace = THREE.SRGBColorSpace;
          st.mapTexture!.anisotropy = Math.min(Q.anisotropy, deps.getRenderer()?.capabilities.getMaxAnisotropy() ?? 1);
          if (st.mapMetaInfo!.flip_x) { st.mapTexture!.wrapS = THREE.RepeatWrapping; st.mapTexture!.repeat.x = -1; st.mapTexture!.offset.x = 1; }
        }
      }
    } catch (e) { if (perf && !stale()) perf.event({ stage: 'map.load', status: 'fallback' }, diagnosticEpoch); noteAsset('map', 'failed', errorMessage(e)); }
    if (stale()) return;
    progress.complete('map');
    let fogLighting: unknown;
    try {
      const lmUrl = mapStaticUrl('lighting', undefined, resolvedKey);
      if (lmUrl) {
        const lresp = await fetchAsset(lmUrl);
        if (stale()) return;
        if (lresp.ok) {
          const L = await lresp.json() as MapLightingData | null;
          if (stale()) return;
          fogLighting = L?.fog;
          applyMapLighting(L);
        } else {
          noteAsset('lighting', `http-${lresp.status}`, '保留兜底灯光');
        }
      }
    } catch (e) { noteAsset('lighting', 'failed', errorMessage(e)); }
    try {
      const decalUrl = mapStaticUrl('decals', undefined, resolvedKey);
      if (decalUrl) {
        const dresp = await fetchAsset(decalUrl);
        if (stale()) return;
        if (dresp.ok) {
          const doc = await dresp.json() as DecalDoc | null;
          if (stale()) return;
          if (doc && Array.isArray(doc.decals) && doc.decals.length && doc.textures) {
            const texPath = doc.decals[0]?.texture;
            const texFile = texPath ? doc.textures[texPath] : undefined;
            if (texFile) {
              const texUrl = assetProvider.url(`/map/${resolvedKey}/${texFile}`);
              const texResp = await fetchAsset(texUrl);
              if (stale()) return;
              if (texResp.ok) {
                const blob = await texResp.blob();
                if (stale()) return;
                const atlas = await loadTexture(blob);
                if (stale()) { atlas.dispose(); return; }
                atlas.colorSpace = THREE.NoColorSpace;
                atlas.flipY = false;
                const built = buildDecalMeshes(doc, atlas);
                built.group.rotation.order = 'YXZ';
                built.group.rotation.set(-Math.PI / 2, Math.PI, 0);
                scene.add(built.group);
                st.decalGroup = built;
                st.decalAtlas = atlas;
              } else {
                noteAsset('decals', `tex-http-${texResp.status}`, '贴花图集获取失败（无贴花层）');
              }
            }
          }
        } else {
          noteAsset('decals', `http-${dresp.status}`, '无贴花数据', { optional: true });
        }
      }
    } catch (e) { noteAsset('decals', 'failed', errorMessage(e), { optional: true }); }
    try {
      const iblUrl = mapStaticUrl('ibl', undefined, resolvedKey);
      if (iblUrl) {
        const iresp = await fetchAsset(iblUrl);
        if (stale()) return;
        if (iresp.ok) {
          const blob = await iresp.blob();
          if (stale()) return;
          const tex = await loadTexture(blob);
          if (stale()) { tex?.dispose(); return; }
          tex!.mapping = THREE.EquirectangularReflectionMapping;
          tex!.colorSpace = THREE.SRGBColorSpace;
          st.envTexture = tex!;
          if (scene) {
            scene.environment = tex;
            scene.environmentIntensity = st.envMultiplier;
          }
        } else {
          noteAsset('ibl', `http-${iresp.status}`, '不设环境贴图', { optional: true });
        }
      }
    } catch (e) { noteAsset('ibl', 'failed', errorMessage(e), { optional: true }); }
    try {
      const { field, meta: tmeta, metaStatus, binStatus } = await loadTerrainTyped({
        binUrl: mapStaticUrl('terrain', undefined, resolvedKey),
        metaUrl: mapStaticUrl('terrain-meta', undefined, resolvedKey),
        fetchFn: fetchAsset,
        stale,
        onDiagnostics: perf ? (event: Record<string, unknown>) => { if (!stale()) perf.event(event, diagnosticEpoch); } : undefined,
      });
      if (stale()) return;
      if (field && Number.isFinite(Number(tmeta?.size)) && tmeta?.terrainLayout !== undefined) {
        st.heightMeta = tmeta; st.heightField = field;
        deps.constrainFreeCameraAltitude();
      } else if (field) {
        noteAsset('terrain', 'incomplete-meta', '忽略高度场（回退 2D）');
      } else if (metaStatus === 404 && binStatus === 404) {
        noteAsset('terrain', 'missing', 'terrain.json + terrain.u16.bin 均 404（2D 回退）');
      } else {
        noteAsset('terrain', 'unavailable', `meta=${metaStatus} bin=${binStatus}（回退 2D）`);
      }
    } catch (e) { if (perf && !stale()) perf.event({ stage: 'terrain.load', status: 'fallback' }, diagnosticEpoch); noteAsset('terrain', 'failed', errorMessage(e)); }
    if (stale()) return;
    progress.complete('terrain');
    if (Q.groundLayers) try {
      const gmUrl = mapStaticUrl('groundmeta', undefined, resolvedKey);
      if (!gmUrl) {
        noteAsset('groundLayers', 'missing-url', '跳过分层地表（回退烘焙底图）', { optional: true });
      }
      else {
      const mresp = await fetchAsset(gmUrl);
      if (stale()) return;
      if (mresp.ok) {
        const L = await mresp.json();
        if (stale()) return;
        const need = groundLayerKeys(L);
        const texs: Record<string, Texture> = {};
        let texDone = 0;
        const loaded = await mapLimit(need, ASSET_CONCURRENCY, async (k) => {
          if (stale()) return false;
          let okOne = false;
          try {
            const texUrl = mapStaticUrl('groundtex', k, resolvedKey);
            if (texUrl) {
              const r = await fetchAsset(texUrl);
              if (stale()) return false;
              if (r.ok) {
                const blob = await r.blob();
                if (stale()) return false;
                const t = await loadTexture(blob);
                if (stale()) { t?.dispose(); }
                else { texs[k] = t!; okOne = true; }
              }
            }
          } catch { okOne = false; }
          progress.update('ground', ++texDone, need.length);
          return okOne;
        }, stale);
        if (stale()) {
          for (const k in texs) texs[k]?.dispose?.();
          return;
        }
        const ok = loaded.every(Boolean);
        if (!ok) noteAsset('groundLayers', 'incomplete', '部分分层纹理缺失（回退烘焙底图）');
        if (ok) {
          const ani = Math.min(Q.anisotropy, deps.getRenderer()?.capabilities.getMaxAnisotropy() ?? 1);
          setupGroundTextures(texs, ani);
          st.groundLayers = { layers: L, texs };
        } else {
          for (const k in texs) texs[k]?.dispose?.();
        }
      } else {
        noteAsset('groundLayers', `http-${mresp.status}`, 'ground.layers.json 获取失败（回退烘焙底图）', { optional: true });
      }
      }
    } catch (e) { noteAsset('groundLayers', 'failed', errorMessage(e), { optional: true }); }
    if (stale()) return;
    progress.complete('ground');
    if (DEBUG) debugWindow.__gdbg = { layers: !!st.groundLayers, texs: st.groundLayers ? Object.keys(st.groundLayers.texs) : [],
                                 meta: !!st.mapMetaInfo, sizeM: st.mapMetaInfo?.size_m ?? null };
    try {
      rebuildGround();
    } catch (e) {
      noteAsset('groundLayers', 'invalid', errorMessage(e));
      if (st.groundLayers) {
        for (const k in st.groundLayers.texs) st.groundLayers.texs[k]?.dispose?.();
        st.groundLayers = null;
      }
      try { rebuildGround(); } catch (e2) {
        console.warn('地面重建回退失败（保留 2D 底图）:', e2);
      }
    }
    if (Q.scenery) try {
      const destructUrl = mapStaticUrl('destructibles', undefined, resolvedKey);
      const destructDocPromise = destructUrl
        ? fetchAsset(destructUrl).then((r) => {
            if (!r.ok) noteAsset('destructibles', `http-${r.status}`, '可破坏物特性禁用', { optional: true });
            return r.ok ? r.json() : null;
          }).catch((e: unknown) => {
            noteAsset('destructibles', 'failed', errorMessage(e), { optional: true });
            return null;
          })
        : Promise.resolve(null);
      pendingDestruct = destructDocPromise;
      if (DEBUG) destructDocPromise.then((d) => { if (!stale()) debugWindow.__destructStage = d ? 'doc-ok' : 'doc-missing'; });
      const sceneryUrl = mapStaticUrl('scenery', undefined, resolvedKey);
      if (!sceneryUrl) {
        noteAsset('scenery', 'missing-url', '未配置资产面/未命中索引（无场景 GLB）');
      }
      else await slots.run(signal, async () => {
        const gltf = await fetchGltf(sceneryUrl, (loaded, total) => progress.update('scenery', loaded, total));
        if (stale()) {
          deps.disposeObject3D(gltf.scene);
          return;
        }
        onProgress?.('scenery-build');
        let mounted = false
        const asm = await assembleMapScenery(gltf, {
          DATA: DATA_, Q, DEBUG,
          camera: deps.getCamera(), renderer: deps.getRenderer()!, scene, controls: deps.getControls(), terrainMesh: st.terrainMesh,
          groundLayers: st.groundLayers, heightField: st.heightField, heightMeta: st.heightMeta, terrainSpan: terrainSpanOf(),
          stale, disposeObject3D: deps.disposeObject3D, noteAsset, sampleHeight,
          onRefineMaskBuilt: (mask) => { st.terrainRefineMask = mask; invalidateTerrainLod(); maybeRebuildTerrainLod(); },
          onSceneryMounted: (group, waterTex) => { mounted = true; st.mapScenery = group; if (waterTex) st.waterTexDispose = waterTex; },
          destructDocPromise,
        }).catch(error => {
          if (!mounted) deps.disposeObject3D(gltf.scene, new Set(Object.values(st.groundLayers?.texs ?? {})))
          throw error
        });
        if (asm.stale || stale()) return;
        heartbeat();
        const w = asm.writes;
        if ('waterTexDispose' in w) st.waterTexDispose = w.waterTexDispose!;
        if ('animLayerMats' in w) st.animLayerMats = w.animLayerMats!;
        if ('variantLabel' in w) {
          const entry = resolvedKey ? (mapBasesTable[resolvedKey] as MapBasesEntry | null) : null;
          st.currentMapBases = basesForVariant(entry, w.variantLabel);
        }
        if ('mapScenery' in w) st.mapScenery = w.mapScenery!;
        configureDynamicFog(gltf.scene.userData.dynamicFog, fogLighting);
        if ('waterMeshes' in w) st.waterMeshes = w.waterMeshes || [];
        if ('waterLevel' in w) st.waterLevel = w.waterLevel ?? null;
        if ('terrainRefineMask' in w) st.terrainRefineMask = w.terrainRefineMask;
        if ('occlGrid' in w) st.occlGrid = w.occlGrid!;
        if ('annotationSurfaceGrid' in w) st.annotationSurfaceGrid = w.annotationSurfaceGrid;
        st.destructPickList = w.destructPickList!;
        st.meshOwner = w.meshOwner!;
        st.destruct = w.destruct!;
      });
    } catch (e) {
      if (stale()) return;
      console.warn('场景模型加载失败（忽略）:', e);
      noteAsset('scenery', 'failed', errorMessage(e));
    }
    if (stale()) return;
    const grassBudget = deps.grassInstanceBudget();
    if (grassBudget > 0) {
      const grassLoad = loadMapGrass(deps, { fetchAsset,
        loadGltf: url => slots.run(signal, () => fetchGltf(url), gltf => deps.disposeObject3D(gltf.scene)), grassBudget, resolvedKey, stale, scene, sampleHeight, hasHeightField: () => !!st.heightField,
        noteAsset, publish: (layer, prototype) => {
          st.grassLayer = layer;
          st.grassProtoScene = prototype;
          st.animLayerMats.push(...layer.materials);
          bindDynamicFog(layer.group);
        } });
      if (grassLoad) await grassLoad;
    }
    if (stale()) return;
    progress.complete('scenery');
    } finally {
      if (combined) {
        if (pendingDestruct) void pendingDestruct.finally(() => combined.dispose());
        else combined.dispose();
      }
    }
  }
  return { loadMapImage, cancelLoad, assetCounts: slots.counts }
}
