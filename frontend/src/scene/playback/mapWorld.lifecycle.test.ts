import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import * as THREE from 'three'

const urls = vi.hoisted(() => ({ map: {} as Record<string, string> }))
vi.mock('../replaySource.js', () => ({
  mapStaticUrl: (type: string) => urls.map[type] ?? null,
  resolveMapKey: vi.fn(async () => 'malinovka'),
}))
const provider = vi.hoisted(() => ({
  fetch: vi.fn(),
  json: vi.fn(async () => null),
  bytes: vi.fn(async () => new ArrayBuffer(0)),
  configured: () => true,
}))
vi.mock('../assetProvider.js', () => ({ assetProvider: provider }))
const gltfMock = vi.hoisted(() => ({ mode: 'idle' as 'idle' | 'load-scene' }))
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    register() { return this }
    parse(_bytes: ArrayBuffer, _path: string, onLoad: (g: { scene: THREE.Object3D }) => void, onError: (e: unknown) => void) {
      if (gltfMock.mode === 'load-scene') onLoad({ scene: new THREE.Group() })
      else onError?.(new Error('stub: no scenery'))
    }
  },
}))
const terrainLoad = vi.hoisted(() => vi.fn(async (_options: {
  fetchFn(url: string): Promise<Response>; stale(): boolean
}) => ({ field: new Float32Array(64).fill(2), meta: { size: 8, span: 600, terrainLayout: 2 },
  metaStatus: 200, binStatus: 200 })))
vi.mock('../groundPass.js', async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>
  return {
    ...actual,
    loadTerrain: terrainLoad,
    buildGroundGeometry: vi.fn(() => new THREE.BufferGeometry()),
    makeGroundMaterial: vi.fn(() => new THREE.MeshBasicMaterial()),
    groundLayerKeys: vi.fn(() => []),
    setupGroundTextures: vi.fn(),
  }
})
const asmMock = vi.hoisted(() => ({ impl: null as null | ((gltf: unknown, ctx: unknown) => Promise<{ stale: boolean; writes: Record<string, unknown> }>) }))
vi.mock('./mapAssets.js', async (importOriginal) => {
  const actual = await importOriginal() as { assembleMapScenery: (g: unknown, c: unknown) => Promise<{ stale: boolean; writes: Record<string, unknown> }> }
  return {
    assembleMapScenery: (gltf: unknown, ctx: unknown) =>
      asmMock.impl ? asmMock.impl(gltf, ctx) : actual.assembleMapScenery(gltf, ctx),
  }
})

import { createPerf } from './perf.ts'
import { disposeObject3D } from '../materialDispose.ts'
import { clearOptionalAssetMissingCache } from '../replayMapAssets.ts'
import { createMapWorld } from './mapWorld.js'
import { installMapMotion, mapMotionFor } from './mapMotion.js'
import type { MapWorldDeps } from './mapWorld.js'
import { assembleMapScenery } from './mapAssets.js'
import type { MapAssemblyContext } from './mapAssets.js'

function makeDeps(overrides: Partial<MapWorldDeps> = {}) {
  const perfHandle = createPerf({ now: () => 0 })
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 4000)
  const deps: MapWorldDeps = {
    store: { mapKey: null, assetProgress: null, assetIssues: [], assetDegraded: false },
    debug: false,
    perf: () => perfHandle,
    sessionEpoch: () => 1,
    destroyed: () => false,
    getData: () => ({ meta: { map_id: 6 }, vehicles: [] }),
    quality: () => ({ anisotropy: 1, scenery: true, groundLayers: false }),
    grassInstanceBudget: () => 0,
    getScene: () => scene,
    getCamera: () => camera,
    getRenderer: () => null,
    getControls: () => ({ target: new THREE.Vector3() }),
    invalidate: vi.fn(),
    disposeObject3D: vi.fn(),
    constrainFreeCameraAltitude: vi.fn(),
    regroundBases: vi.fn(),
    regroundSpawns: vi.fn(),
    rebuildAnnotationProjection: vi.fn(),
    lightingTargets: () => ({ renderer: null, scene: null, sunLight: null, hemiLight: null, debug: false }),
    buildWorldCameraPlacement: vi.fn(),
    scopedHiddenEid: () => 0,
    reprojectAnnotationHeights: vi.fn(),
    onTerrainReground: vi.fn(),
    onLightingApplied: vi.fn(),
    ...overrides,
  }
  return { deps, scene, camera }
}

function makeWorld(overrides: Partial<MapWorldDeps> = {}) {
  const { deps, scene, camera } = makeDeps(overrides)
  const handle = createMapWorld(deps)
  return { handle, deps, scene, camera }
}

beforeEach(() => {
  urls.map = {}
  asmMock.impl = null
  gltfMock.mode = 'idle'
  terrainLoad.mockClear()
  provider.fetch.mockReset()
  clearOptionalAssetMissingCache()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

it('routes terrain fetches through the asset provider with the owning session cancellation signal', async () => {
  const controller = new AbortController()
  const { handle } = makeWorld({ assetSignal: () => controller.signal })
  await handle.loadMapImage()
  expect(terrainLoad).toHaveBeenCalled()
  const [options] = terrainLoad.mock.lastCall!
  await options.fetchFn('/map/plant/terrain.u16.bin')
  const request = provider.fetch.mock.lastCall!
  expect(request[0]).toBe('/map/plant/terrain.u16.bin')
  const signal = request[1]?.signal
  expect(signal?.aborted).toBe(false)
  controller.abort()
  expect(signal?.aborted).toBe(true)
  expect(options.stale()).toBe(true)
})

describe('mapWorld dispose（会话 teardown 资源卫生）', () => {
  it('dispose 释放 meshOwner / destructPickList / destruct：getter 归 null，宿主布景随场景摘除', async () => {
    const { handle, deps, scene } = makeWorld()
    const group = new THREE.Group()
    asmMock.impl = async (_gltf, ctx) => {
      (ctx as { scene: THREE.Scene }).scene.add(group)
      return {
        stale: false,
        writes: {
          mapScenery: group,
          occlGrid: new Map(),
          annotationSurfaceGrid: null,
          destructPickList: [{ id: 1 }],
          meshOwner: new Map([['mesh:k', { inst: { id: 1 } }]]),
          destruct: { states: [], ptr: 0, lastT: -1 },
          animLayerMats: [],
        },
      }
    }
    urls.map = { scenery: 'http://assets/scenery.glb', destructibles: 'http://assets/destructibles.json' }
    gltfMock.mode = 'load-scene'
    provider.fetch.mockImplementation(async (url: string) => url.endsWith('.glb')
      ? new Response(new Uint8Array([1])) : Response.json({ instances: [{ id: 1, pos: [10, 10, 0] }] }))
    await handle.loadMapImage()
    expect(handle.meshOwner()).not.toBeNull()
    expect(handle.destruct()).not.toBeNull()
    expect(handle.destructPickList()).not.toBeNull()
    expect(handle.mapScenery()).toBe(group)
    const branch = new THREE.Group()
    branch.name = 'branch'
    branch.userData.mapVisibilityTarget = true
    group.add(branch)
    group.userData.mapVisibility = [{ node: 'branch', at: 2, before: true, after: false }]
    installMapMotion(group, { scene: group })
    const oldFrame = mapMotionFor(group)!
    handle.dispose()
    expect(mapMotionFor(group)).toBeUndefined()
    oldFrame(3, 3)
    expect(branch.visible).toBe(true)
    expect(handle.meshOwner()).toBeNull()
    expect(handle.destruct()).toBeNull()
    expect(handle.destructPickList()).toBeNull()
    expect(handle.mapScenery()).toBeNull()
    expect(handle.occlGrid()).toBeNull()
    expect(deps.disposeObject3D).toHaveBeenCalledWith(group, expect.any(Set))
    expect(scene.children.length).toBe(0)
  })
})

describe('assembleMapScenery 会话失效复查（每个 await 之后）', () => {
  const minimalGltf = () => ({ scene: new THREE.Group(), parser: { associations: new Map() } })

  function makeCtx(extra: Partial<MapAssemblyContext> = {}) {
    const scene = new THREE.Scene()
    let staleFlag = false
    const ctx: MapAssemblyContext = {
      DATA: { meta: { map_id: 6 }, destructible_areas: [], destructible_events: [] },
      Q: { anisotropy: 1 },
      DEBUG: false,
      groundLayers: null,
      camera: null,
      renderer: { capabilities: { getMaxAnisotropy: () => 8 } } as MapAssemblyContext['renderer'],
      scene,
      heightField: null,
      terrainSpan: 600,
      stale: () => staleFlag,
      disposeObject3D: vi.fn(),
      noteAsset: vi.fn(),
      sampleHeight: () => 0,
      onSceneryMounted: vi.fn(),
      onRefineMaskBuilt: vi.fn(),
      destructDocPromise: Promise.resolve(null),
      ...extra,
    }
    return { ctx, scene, setStale: (v: boolean) => { staleFlag = v } }
  }

  it('纹理依赖 await 之后、共享状态写入之前复查 stale：就地 dispose 四个对象且共享同一 released 集合，不发布 writes', async () => {
    const { ctx, setStale } = makeCtx()
    const gltf = minimalGltf()
    const pending = assembleMapScenery(gltf as never, ctx)
    setStale(true)
    const result = await pending
    expect(result.stale).toBe(true)
    expect(result.writes).toEqual({})
    expect(ctx.disposeObject3D).toHaveBeenCalledTimes(4)
    expect(ctx.disposeObject3D).toHaveBeenCalledWith(gltf.scene, expect.any(Set))
    const sets = vi.mocked(ctx.disposeObject3D).mock.calls.map((c) => c[1])
    expect(new Set(sets).size).toBe(1)
    expect('mapScenery' in result.writes).toBe(false)
    expect('occlGrid' in result.writes).toBe(false)
  })

  it('切场后停止 extras 纹理派发，已完成的 callback-only 纹理并入原 GLTF 的释放集合', async () => {
    const textures = Array.from({ length: 6 }, () => new THREE.Texture())
    const disposes = textures.map((t) => vi.spyOn(t, 'dispose'))
    const resolvers: Array<(t: THREE.Texture) => void> = []
    const getDependency = vi.fn().mockImplementation((_type: string, idx: number) => {
      if (idx <= 5) return new Promise<THREE.Texture>((resolve) => { resolvers.push(resolve) })
      return Promise.resolve(textures[5])
    })
    const gltf = { scene: new THREE.Group(), parser: {
      json: {
        materials: [
          { extras: { maskTexture: 1, lightmap: 2 } },
          { extras: { maskTexture: 3, lightmap: 4 } },
          { extras: { maskTexture: 5, lightmap: 6 } },
        ],
      },
      getDependency,
    } }
    const { ctx, setStale } = makeCtx({ disposeObject3D })
    const loading = assembleMapScenery(gltf, ctx)
    expect(getDependency).toHaveBeenCalledTimes(5)
    setStale(true)
    resolvers.forEach((finish, i) => finish(textures[i]))
    expect((await loading).stale).toBe(true)
    expect(getDependency).toHaveBeenCalledTimes(5)
    for (let i = 0; i < 5; i++) expect(disposes[i]).toHaveBeenCalledTimes(1)
    expect(disposes[5]).not.toHaveBeenCalled()
  })

  it('被剪枝异变体节点的独占资源立即 dispose，存活子树共享资源保持不被释放', async () => {
    const sharedGeo = new THREE.BoxGeometry(1, 1, 1)
    const sharedTex = new THREE.Texture()
    const sharedMat = new THREE.MeshBasicMaterial({ map: sharedTex })
    const deadGeo = new THREE.BoxGeometry(2, 2, 2)
    const deadTex = new THREE.Texture()
    const deadMat = new THREE.MeshBasicMaterial({ map: deadTex })
    const deadGeoDispose = vi.spyOn(deadGeo, 'dispose')
    const deadMatDispose = vi.spyOn(deadMat, 'dispose')
    const deadTexDispose = vi.spyOn(deadTex, 'dispose')
    const sharedGeoDispose = vi.spyOn(sharedGeo, 'dispose')
    const sharedTexDispose = vi.spyOn(sharedTex, 'dispose')

    const gltf = minimalGltf()
    gltf.scene.userData.variantByMapId = { 6: 'md1' }
    const liveMesh = new THREE.Mesh(sharedGeo, sharedMat)
    liveMesh.userData.mdVariant = 'md1'
    const foreignExclusive = new THREE.Mesh(deadGeo, deadMat)
    foreignExclusive.userData.mdVariant = 'md2'
    const foreignShared = new THREE.Mesh(sharedGeo, sharedMat)
    foreignShared.userData.mdVariant = 'md2'
    gltf.scene.add(liveMesh, foreignExclusive, foreignShared)

    const { ctx } = makeCtx({ disposeObject3D })
    const res = await assembleMapScenery(gltf as never, ctx)
    expect(res.stale).toBe(false)
    expect(deadGeoDispose).toHaveBeenCalledTimes(1)
    expect(deadMatDispose).toHaveBeenCalledTimes(1)
    expect(deadTexDispose).toHaveBeenCalledTimes(1)
    expect(sharedGeoDispose).not.toHaveBeenCalled()
    expect(sharedTexDispose).not.toHaveBeenCalled()
  })

  it('合批与阴影标记全部完成后再一次性加入 scene（onSceneryMounted 时已合批且无原始分散节点）', async () => {
    const gltf = minimalGltf()
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
    m.name = 'house_01'
    gltf.scene.add(m)
    let mountedParentAtHook: THREE.Object3D | null = null
    let origParentAtHook: THREE.Object3D | null = gltf.scene
    let instancedCountAtHook = 0
    const { ctx, scene } = makeCtx({
      onSceneryMounted: (group) => {
        mountedParentAtHook = group.parent
        origParentAtHook = m.parent
        group.traverse((o) => { if ((o as THREE.InstancedMesh).isInstancedMesh) instancedCountAtHook++ })
      },
    })
    await assembleMapScenery(gltf as never, ctx)
    expect(mountedParentAtHook).toBe(scene)
    expect(origParentAtHook).toBeNull()
    expect(instancedCountAtHook).toBeGreaterThanOrEqual(1)
  })

  it('keeps the wreck hidden from the first mount while the destruction index is pending', async () => {
    let resolveDoc!: (value: null) => void
    const destructDocPromise = new Promise<null>(resolve => { resolveDoc = resolve })
    const gltf = minimalGltf()
    const intact = new THREE.Group()
    const wreck = new THREE.Group()
    wreck.userData.mapInitiallyHidden = true
    gltf.scene.add(intact, wreck)
    const { ctx } = makeCtx({ destructDocPromise, onSceneryMounted: () => {
      expect(intact.visible).toBe(true)
      expect(wreck.visible).toBe(false)
      resolveDoc(null)
    } })
    expect((await assembleMapScenery(gltf as never, ctx)).stale).toBe(false)
  })

  it('destructDoc 晚 resolve + stale：只返回空 writes，不摘除已挂载宿主布景', async () => {
    let resolveDoc!: (d: unknown) => void
    const destructDocPromise = new Promise((res) => { resolveDoc = res })
    const { ctx, scene, setStale } = makeCtx({ destructDocPromise: destructDocPromise as never })
    const gltf = minimalGltf()
    const pending = assembleMapScenery(gltf as never, ctx)
    await new Promise((r) => setTimeout(r, 0))
    expect(ctx.onSceneryMounted).toHaveBeenCalledTimes(1)
    resolveDoc({ instances: [{ id: 1, pos: [10, 10, 0] }] })
    setStale(true)
    const result = await pending
    expect(result.stale).toBe(true)
    expect(result.writes).toEqual({})
    expect('meshOwner' in result.writes).toBe(false)
    expect('destructPickList' in result.writes).toBe(false)
    expect(scene.children.length).toBe(1)
    expect(ctx.disposeObject3D).not.toHaveBeenCalled()
  })
})

describe('maybeRebuildTerrainLod（地形 LOD 滞后与判据接线）', () => {
  async function readyWorld() {
    const { handle, deps, scene, camera } = makeWorld({
      quality: () => ({ anisotropy: 1, scenery: false, groundLayers: false }),
    })
    urls.map = { terrain: 'http://assets/terrain.u16.bin', 'terrain-meta': 'http://assets/terrain.json' }
    await handle.loadMapImage()
    expect(handle.terrainMesh()).not.toBeNull()
    expect(handle.heightField()).not.toBeNull()
    const c0 = handle.terrainCounters()
    expect(c0.terrainGeneration).toBe(1)
    expect(c0.terrainGeometriesCreated).toBe(1)
    expect(c0.terrainGeometriesDisposed).toBe(0)
    const initial = deps.perf()!.snapshot().events.filter((e: Record<string, unknown>) => e.stage === 'terrain-geometry')
    expect(initial).toHaveLength(1)
    expect(initial[0]).toMatchObject({ owner: 'mapWorldTerrain', mode: 'initial', generation: 1, oldGeneration: 0, created: 1, disposed: 0, reason: 'map-load' })
    expect(initial[0].swapMs).toBeGreaterThanOrEqual(0)
    const target = (deps.getControls() as { target: THREE.Vector3 }).target
    return { handle, deps, scene, camera, target }
  }

  it('原位旋转（视距恒等、侧向位移超阈）必须重建；滞回窗口内移动不重建', async () => {
    const { handle, deps, camera, target } = await readyWorld()
    camera.position.set(200, 0, 0)
    handle.maybeRebuildTerrainLod(1000)
    const rebuilds0 = handle.terrainCounters().terrainRebuilds
    expect(rebuilds0).toBeGreaterThan(0)
    const geo0 = handle.terrainMesh()!.geometry
    expect(deps.constrainFreeCameraAltitude).toHaveBeenCalled()

    camera.position.set(0, 0, 200)
    handle.maybeRebuildTerrainLod(2000)
    expect(handle.terrainCounters().terrainRebuilds).toBe(rebuilds0 + 1)
    expect(handle.terrainMesh()!.geometry).not.toBe(geo0)
    const c1 = handle.terrainCounters()
    expect(c1.terrainGeneration).toBe(3)
    expect(c1.terrainGeometriesCreated).toBe(3)
    expect(c1.terrainGeometriesDisposed).toBe(2)
    const swaps = deps.perf()!.snapshot().events.filter((e: Record<string, unknown>) => e.stage === 'terrain-geometry' && e.mode === 'sync-fallback')
    expect(swaps).toHaveLength(2)
    expect(swaps[1]).toMatchObject({ owner: 'mapWorldTerrain', reason: 'lateral', generation: 3, oldGeneration: 2, created: 3, disposed: 2 })
    expect(swaps[0].swapMs).toBeGreaterThanOrEqual(0)

    const rebuilds1 = handle.terrainCounters().terrainRebuilds
    const geo1 = handle.terrainMesh()!.geometry
    camera.position.set(2, 0, 200)
    handle.maybeRebuildTerrainLod(2600)
    expect(handle.terrainCounters().terrainRebuilds).toBe(rebuilds1)
    expect(handle.terrainMesh()!.geometry).toBe(geo1)

    camera.position.set(2, 0, 205)
    handle.maybeRebuildTerrainLod(4000)
    expect(handle.terrainCounters().terrainRebuilds).toBe(rebuilds1)
    expect(target.length()).toBe(0)
  })

  it('perf reset 只清区间计数：当前几何身份保留，下一次换装从真实代次继续', async () => {
    const { handle, deps, camera } = await readyWorld()
    const before = handle.terrainCounters()
    expect(before.terrainGeneration).toBe(1)

    handle.resetTerrainCounters()
    const reset = handle.terrainCounters()
    expect(reset.terrainGeneration, 'reset 时地形仍在场景里，不得回到第 0 代').toBe(1)
    expect(reset.terrainVertices).toBe(before.terrainVertices)
    expect(reset.terrainIndices).toBe(before.terrainIndices)
    expect(reset.terrainGeometriesCreated).toBe(0)
    expect(reset.terrainGeometriesDisposed).toBe(0)
    expect(reset.terrainRebuilds).toBe(0)

    camera.position.set(200, 0, 0)
    handle.maybeRebuildTerrainLod(1000)
    const next = handle.terrainCounters()
    expect(next.terrainGeneration).toBe(2)
    expect(next.terrainGeometriesCreated).toBe(1)
    const swaps = deps.perf()!.snapshot().events.filter((e: Record<string, unknown>) => e.stage === 'terrain-geometry')
    expect(swaps.at(-1)).toMatchObject({ generation: 2, oldGeneration: 1, created: 1, disposed: 1 })
  })
})

describe('mapWorldLoader 并行瀑布、懒加载、404 负缓存与心跳解耦', () => {
  it('scenery.glb 与 terrain 在第 0ms 并发发起，不串行等待 terrain 完成', async () => {
    let releaseTerrain!: () => void
    const terrainGate = new Promise<void>((resolve) => { releaseTerrain = resolve })
    terrainLoad.mockImplementationOnce(async () => {
      await terrainGate
      return { field: new Float32Array(64).fill(1), meta: { size: 8, span: 600, terrainLayout: 2 }, metaStatus: 200, binStatus: 200 }
    })
    urls.map = {
      terrain: 'http://assets/terrain.u16.bin',
      'terrain-meta': 'http://assets/terrain.json',
      scenery: 'http://assets/scenery.glb',
    }
    gltfMock.mode = 'load-scene'
    provider.fetch.mockResolvedValue(new Response(new Uint8Array([1])))
    const { handle } = makeWorld()
    const loading = handle.loadMapImage()
    await vi.waitFor(() => {
      expect(provider.fetch.mock.calls.some((c) => c[0] === 'http://assets/scenery.glb')).toBe(true)
    })
    releaseTerrain()
    await loading
  })

  it('Ultra/High (groundLayers=true) 成功时跳过前置 ground.webp；失败时按需回退请求', async () => {
    urls.map = {
      map: 'http://assets/ground.webp',
      terrain: 'http://assets/terrain.u16.bin',
      'terrain-meta': 'http://assets/terrain.json',
      groundmeta: 'http://assets/ground.layers.json',
    }
    provider.fetch.mockImplementation(async (u: string) => {
      if (u.endsWith('ground.layers.json')) return Response.json({ height_blend: false })
      return new Response(new Uint8Array([1]), { status: 200 })
    })
    const { handle } = makeWorld({ quality: () => ({ anisotropy: 1, scenery: false, groundLayers: true }) })
    await handle.loadMapImage()
    expect(provider.fetch.mock.calls.some((c) => c[0] === 'http://assets/ground.webp')).toBe(false)

    // groundLayers 404 时按需回退拉取 ground.webp
    provider.fetch.mockReset().mockImplementation(async (u: string) => {
      if (u.endsWith('ground.layers.json')) return new Response(null, { status: 404 })
      return new Response(null, { status: 404 })
    })
    await handle.loadMapImage()
    expect(provider.fetch.mock.calls.some((c) => c[0] === 'http://assets/ground.webp')).toBe(true)
  })

  it('decals.json 首次 404 记入负缓存且不污染 assetIssues，二次同图零请求', async () => {
    urls.map = { decals: 'http://assets/decals.json' }
    provider.fetch.mockResolvedValue(new Response(null, { status: 404 }))
    const { handle, deps } = makeWorld({ quality: () => ({ anisotropy: 1, scenery: false, groundLayers: false }) })
    await handle.loadMapImage()
    expect(provider.fetch.mock.calls.filter((c) => c[0] === 'http://assets/decals.json')).toHaveLength(1)
    expect((deps.store.assetIssues as Array<{ key: string }>).some((i) => i.key === 'decals')).toBe(false)

    provider.fetch.mockClear()
    await handle.loadMapImage()
    expect(provider.fetch.mock.calls.filter((c) => c[0] === 'http://assets/decals.json')).toHaveLength(0)
  })

  it('可选支路 lighting.json 挂起时短超时自动降级，绝不拖死主加载 120s', async () => {
    vi.useFakeTimers()
    try {
      urls.map = { lighting: 'http://assets/lighting.json' }
      provider.fetch.mockImplementation((_u: string, init?: { signal?: AbortSignal }) => new Promise((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(init.signal?.reason ?? new DOMException('Timeout', 'TimeoutError')), { once: true })
      }))
      const { handle } = makeWorld({ quality: () => ({ anisotropy: 1, scenery: false, groundLayers: false }) })
      const load = handle.loadMapImage()
      await vi.advanceTimersByTimeAsync(11_000)
      await load
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('纯心跳不篡改阶段也不从 scenery-build 倒退回 map-assets', async () => {
    urls.map = { scenery: 'http://assets/scenery.glb' }
    gltfMock.mode = 'load-scene'
    provider.fetch.mockResolvedValue(new Response(new Uint8Array([1, 2, 3])))
    const stages: Array<string | undefined> = []
    const { handle } = makeWorld()
    await handle.loadMapImage(undefined, (stage) => { stages.push(stage) })
    const nonUndefined = stages.filter((s): s is string => s !== undefined)
    expect(nonUndefined).not.toContain('texture-decode')
    expect(nonUndefined).toEqual(['scenery-build'])
    expect(stages.includes(undefined)).toBe(true)
  })

  it('重入 loadMapImage 时完整释放旧 mapScenery 与 terrainMesh，rebuildGround 保护当前纹理', async () => {
    urls.map = {
      terrain: 'http://assets/terrain.u16.bin',
      'terrain-meta': 'http://assets/terrain.json',
      scenery: 'http://assets/scenery.glb',
    }
    gltfMock.mode = 'load-scene'
    provider.fetch.mockResolvedValue(new Response(new Uint8Array([1])))
    const { handle, deps } = makeWorld({
      getRenderer: () => ({ capabilities: { getMaxAnisotropy: () => 8 } } as never),
    })
    await handle.loadMapImage()
    const firstTerrain = handle.terrainMesh()
    const firstScenery = handle.mapScenery()
    expect(firstTerrain).not.toBeNull()
    expect(firstScenery).not.toBeNull()

    handle.rebuildGround()
    expect(deps.disposeObject3D).toHaveBeenCalledWith(firstTerrain, expect.any(Set))

    vi.mocked(deps.disposeObject3D).mockClear()
    await handle.loadMapImage()
    expect(deps.disposeObject3D).toHaveBeenCalledWith(firstScenery, expect.any(Set))
  })
})
