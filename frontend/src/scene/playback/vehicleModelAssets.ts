import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { neutralizeDefaultMetalness, dropDuplicateGunMasks } from '../glbRig.js'
import { assetProvider } from '../assetProvider.js'
import type { GlbStaticData } from './glbParts.js'
import type { GlbCacheEntry, SuspensionJson, VehicleRuntimeDeps } from './vehicleRuntimeTypes.js'

export function createVehicleModelAssets(deps: VehicleRuntimeDeps) {
  let glbCache = new Map<number, Promise<GlbCacheEntry | null>>()
  let trackDamageCache = new Map<number, Promise<THREE.Object3D | null>>()

  const parseModel = (bytes: Uint8Array) => new Promise<THREE.Object3D | null>((resolve) =>
    new GLTFLoader().parse(bytes.buffer as ArrayBuffer, '', gltf => resolve(gltf.scene), () => resolve(null)))

  function loadTrackDamage(tankId: number): Promise<THREE.Object3D | null> {
    const cached = trackDamageCache.get(tankId)
    if (cached) return cached
    const promise = assetProvider.bytes(`/glb/${tankId}/track_damage.glb`).then(parseModel).then(model => {
      if (model) neutralizeDefaultMetalness(model)
      return model
    }).catch(() => null)
    trackDamageCache.set(tankId, promise)
    return promise
  }

  async function loadGlb(tankId: number): Promise<GlbCacheEntry | null> {
    const cache = glbCache;
    if (cache.has(tankId)) return cache.get(tankId)!;
    const p = (async (): Promise<GlbCacheEntry | null> => {
      try {
        const [glbBytes, sd, susp] = await Promise.all([
          assetProvider.bytes(`/glb/${tankId}/model.glb`),
          assetProvider.json<GlbStaticData | null>(`/tank/${tankId}.json`).catch(() => null),
          assetProvider.json<SuspensionJson | null>(`/suspension/${tankId}.json`).catch(() => null),
        ]);
        const model = await parseModel(glbBytes);
        if (!model) {
          console.warn('[playback] 坦克 GLB 解析返回空 tank_id=' + tankId)
          return null
        }
        model.scale.setScalar(1);
        neutralizeDefaultMetalness(model);
        dropDuplicateGunMasks(model);
        return { template: model, sd, susp };
      } catch (e) {
        console.warn('[playback] 坦克 GLB 加载失败 tank_id=' + tankId + ':', e)
        return null
      }
    })();
    cache.set(tankId, p);
    p.then((entry) => { if (!entry) cache.delete(tankId); }).catch(() => cache.delete(tankId));
    return p;
  }

  function disposeCache() {
    for (const p of glbCache.values()) {
      p.then((entry) => { if (entry && entry.template) deps.disposeObject3D(entry.template) }).catch(() => {})
    }
    glbCache = new Map()
    for (const promise of trackDamageCache.values()) {
      promise.then(model => { if (model) deps.disposeObject3D(model) }).catch(() => {})
    }
    trackDamageCache = new Map()
  }
  return { loadGlb, loadTrackDamage, disposeCache }
}
