import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import * as THREE from 'three'

const urls = vi.hoisted(() => ({ map: {} as Record<string, string> }))
vi.mock('../replaySource.js', () => ({
  mapStaticUrl: (type: string) => urls.map[type] ?? null,
  resolveMapKey: vi.fn(async () => 'malinovka'),
}))
const provider = vi.hoisted(() => ({
  fetch: vi.fn(async (url: string) => new Response(null, { status: url.endsWith('.glb') ? 200 : 404 })),
  json: vi.fn(async () => null),
  bytes: vi.fn(async () => new ArrayBuffer(0)),
  configured: () => true,
  url: (path: string) => 'https://assets.test/v/dataset' + path,
}))
vi.mock('../assetProvider.js', () => ({ assetProvider: provider }))
const gltfMock = vi.hoisted(() => ({ mode: 'idle' as 'idle' | 'load-scene', scene: null as THREE.Object3D | null }))
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    register() { return this }
    parse(_bytes: ArrayBuffer, _path: string, onLoad: (g: { scene: THREE.Object3D }) => void, onError: (e: unknown) => void) {
      if (gltfMock.mode === 'load-scene') onLoad({ scene: gltfMock.scene ?? new THREE.Group() })
      else onError?.(new Error('stub: no scenery'))
    }
  },
}))
vi.mock('../groundPass.js', async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>
  return {
    ...actual,
    loadTerrain: vi.fn(async () => ({ field: null, meta: null, metaStatus: 404, binStatus: 404 })),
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

import { assembleMapScenery } from './mapAssets.js'
import type { MapAssemblyContext } from './mapAssets.js'
import { createMapWorld } from './mapWorld.js'
import type { MapWorldDeps } from './mapWorld.js'
import { createVehicleRuntime } from './vehicleRuntime.js'
import type { VehicleRuntimeDeps } from './vehicleRuntime.js'
import { treeFrame } from '../destructibles.js'
import { fallMatrix } from '../sceneryInstancing.js'
import { createPerf } from './perf.ts'
import { installRenderLoop } from './renderLoop.js'
import { installSessionRuntime } from './sessionRuntime.js'
import { configureSunShadow } from './sunShadow.js'

beforeEach(() => {
  urls.map = {}
  asmMock.impl = null
  gltfMock.mode = 'idle'
  gltfMock.scene = null
  provider.fetch.mockReset().mockImplementation(async () => new Response(new Uint8Array(4)))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('assembleMapScenery：矩阵冻结 + 合批摘除 + D_ 隐藏（行为）', () => {
  it.each([false, true])('静态布景冻结，独立损毁批次按本场换模事件参与绘制（有事件=%s）', async (canActivate) => {
    const geo = new THREE.BoxGeometry(1, 1, 1)
    const mat = new THREE.MeshBasicMaterial()
    const scene = new THREE.Group()
    const originals: THREE.Mesh[] = []
    for (const [name, x, z] of [['tree_001', 10, 10], ['tree_002', 20, 10], ['tree_003', -30, 10]] as const) {
      const m = new THREE.Mesh(geo, mat)
      m.name = name
      m.position.set(x, 0, z)
      scene.add(m)
      originals.push(m)
    }
    const dMat = new THREE.MeshBasicMaterial()
    const dNode = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), dMat)
    dNode.name = 'D_tree_001'
    dNode.position.set(10, 300, 0)
    scene.add(dNode)
    const ctx: MapAssemblyContext = {
      DATA: {
        meta: { map_id: 6 }, destructible_areas: [{ eid: 42, x: 10, z: 300 }],
        destructible_events: canActivate ? [{ clock: 20, area_eid: 42, prop: 2, slot: 1, fall_dir: 0, body_len: 0, args: [] }] : [],
      },
      Q: { anisotropy: 1 },
      DEBUG: false,
      groundLayers: null,
      camera: null,
      renderer: { capabilities: { getMaxAnisotropy: () => 8 } } as MapAssemblyContext['renderer'],
      scene: new THREE.Scene(),
      heightField: null,
      terrainSpan: 600,
      stale: () => false,
      disposeObject3D: vi.fn(),
      noteAsset: vi.fn(),
      sampleHeight: () => 0,
      onSceneryMounted: vi.fn(),
      onRefineMaskBuilt: vi.fn(),
      destructDocPromise: Promise.resolve({ instances: [{ id: 'tree', pos: [10, 300], serverId: { cell: [0, 3], slot: 1 } }] }),
    }
    const result = await assembleMapScenery({ scene } as never, ctx)
    expect(result.stale).toBe(false)
    const mapScenery = result.writes.mapScenery as THREE.Group

    for (const o of originals) expect(o.parent).toBeNull()
    expect(dNode.parent).toBeNull()
    const instanced = gltfSceneInstanced(scene)
    expect(instanced.length).toBeGreaterThanOrEqual(2)
    expect(mapScenery.parent).toBe(ctx.scene)

    expect(mapScenery.matrixAutoUpdate).toBe(false)
    expect((scene as THREE.Object3D).matrixAutoUpdate).toBe(false)
    for (const im of instanced) expect(im.matrixAutoUpdate).toBe(false)

    const dBatch = instanced.find((im) => hasHiddenInstance(im))!
    expect(dBatch.visible).toBe(canActivate)
    const occlValues = [...(result.writes.occlGrid as Map<string, unknown[]>).values()].flat()
    expect(occlValues).not.toContain(dBatch)
    const visibleBatch = instanced.find((im) => !hasHiddenInstance(im))!
    expect(visibleBatch.visible).toBe(true)
    expect(occlValues).toContain(visibleBatch)
  })

  it('大遮挡物足印按 AABB 全枚举登记进 occlGrid（包围球足印 5×5 格，非对角线格不漏）', async () => {
    const geo = new THREE.BoxGeometry(40, 10, 40)
    const mat = new THREE.MeshBasicMaterial()
    const scene = new THREE.Group()
    const building = new THREE.Mesh(geo, mat)
    building.name = 'building_001'
    building.position.set(20, 5, 20)
    scene.add(building)
    const ctx: MapAssemblyContext = {
      DATA: { meta: { map_id: 6 }, destructible_areas: [], destructible_events: [] },
      Q: { anisotropy: 1 }, DEBUG: false, groundLayers: null, camera: null,
      renderer: { capabilities: { getMaxAnisotropy: () => 8 } } as MapAssemblyContext['renderer'],
      scene: new THREE.Scene(), heightField: null, terrainSpan: 600,
      stale: () => false, disposeObject3D: vi.fn(), noteAsset: vi.fn(), sampleHeight: () => 0,
      onSceneryMounted: vi.fn(), onRefineMaskBuilt: vi.fn(), destructDocPromise: Promise.resolve(null),
    }
    const result = await assembleMapScenery({ scene } as never, ctx)
    const occl = result.writes.occlGrid as Map<string, unknown[]>
    const keys = [...occl.keys()]
    expect(keys.length).toBe(25)
    expect(keys).toContain('0,1')
    expect(keys).toContain('2,1')
    for (const list of occl.values()) expect(list).toContain((scene.children[0] as never))
  })
})

function gltfSceneInstanced(scene: THREE.Object3D): THREE.InstancedMesh[] {
  const out: THREE.InstancedMesh[] = []
  scene.traverse((o) => { if ((o as THREE.InstancedMesh).isInstancedMesh) out.push(o as THREE.InstancedMesh) })
  return out
}
function hasHiddenInstance(im: THREE.InstancedMesh): boolean {
  const m = new THREE.Matrix4()
  for (let i = 0; i < im.count; i++) {
    im.getMatrixAt(i, m)
    if (m.elements[13] < -1e5) return true
  }
  return false
}

describe('updateDestructibles：逐实例矩阵倒伏 + 倒带复位 + needsUpdate 按帧合并（行为）', () => {
  it('restores intact and broken slots together at the exact checkpoint time', async () => {
    const intact = new THREE.Matrix4().makeTranslation(5, 1, 2)
    const broken = new THREE.Matrix4().makeTranslation(6, 2, 3)
    const states = [{ prop: 1, clock: 10 }, { prop: 1, clock: 20 }]
    const { handle, mesh } = makeWorldWithDestruct(states)
    Object.assign(states[0], { intactSlots: [{ mesh, idx: 0, base: intact }],
      deadSlots: [{ mesh, idx: 1, base: broken }] })
    await handle.loadMapImage()
    for (const [time, cursor] of [[21, 2], [10, 1], [9, 0], [10, 1]]) {
      handle.restoreDestruction(time, cursor)
      handle.updateDestructibles(time)
      expect(handle.destruct()?.ptr).toBe(cursor)
      const visible = new THREE.Matrix4(), hidden = new THREE.Matrix4()
      mesh.getMatrixAt(cursor ? 1 : 0, visible)
      mesh.getMatrixAt(cursor ? 0 : 1, hidden)
      expect(visible.equals(cursor ? broken : intact)).toBe(true)
      expect(hidden.elements[13]).toBeLessThan(-1e5)
    }
  })

  function makeWorldWithDestruct(states: unknown[]) {
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), states.length)
    const { handle, deps } = makeMapWorld()
    asmMock.impl = async () => ({
      stale: false,
      writes: { mapScenery: new THREE.Group(), occlGrid: new Map(), annotationSurfaceGrid: null, destructPickList: [], meshOwner: new Map(), destruct: { states, ptr: 0, lastT: -1 }, animLayerMats: [] },
    })
    urls.map = { scenery: 'http://assets/scenery.glb', destructibles: 'http://assets/destructibles.json' }
    gltfMock.mode = 'load-scene'
    return { handle, deps, mesh }
  }

  function makeMapWorld() {
    const scene = new THREE.Scene()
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
      getCamera: () => new THREE.PerspectiveCamera(),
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
    }
    const perfHandle = createPerf({ now: () => 0 })
    const handle = createMapWorld(deps)
    return { handle, deps }
  }

  it('50 棵树同帧倒伏：逐实例 fallMatrix 写入（倒带恢复直立），同批次 needsUpdate 只置一次', async () => {
    const N = 50
    const base = (i: number) => new THREE.Matrix4().makeTranslation(i * 2, 0, 0)
    const states = Array.from({ length: N }, (_, i) => ({
      key: 't' + i, clock: 10, prop: 3, fallDir: 0, inst: { id: i, pos: [i * 2, 0] },
      slots: [{ mesh: null as unknown as THREE.InstancedMesh, idx: i, base: base(i) }],
      pivotPos: { x: i * 2, y: 0, z: 0 }, fallQuat: { w: 1 }, upright: true,
      heightM: 12, stopRad: Math.PI / 2, settled: false,
    }))
    const { handle, mesh } = makeWorldWithDestruct(states)
    for (const st of states as Array<{ slots: Array<{ mesh: THREE.InstancedMesh }> }>) st.slots[0].mesh = mesh
    await handle.loadMapImage()

    let nu = false
    const setSpy = vi.fn((v: boolean) => { nu = v })
    Object.defineProperty(mesh.instanceMatrix, 'needsUpdate', { configurable: true, get: () => nu, set: setSpy })

    handle.updateDestructibles(11)
    expect(setSpy).toHaveBeenCalledTimes(1)
    expect(nu).toBe(true)
    const st0 = states[0] as { pivotPos: { x: number; y: number; z: number }; fallQuat: { w: number }; stopRad: number; heightM: number; clock: number }
    const frame = treeFrame(st0 as never, true, 11)!
    expect(frame).toBeTruthy()
    const axis = new THREE.Vector3(frame.axis[0], frame.axis[1], frame.axis[2])
    const expected = fallMatrix(base(0), st0.pivotPos.x, st0.pivotPos.y, st0.pivotPos.z, axis, frame.angle, new THREE.Matrix4())
    const applied = new THREE.Matrix4()
    mesh.getMatrixAt(0, applied)
    for (let k = 0; k < 16; k++) expect(applied.elements[k]).toBeCloseTo(expected.elements[k], 5)
    expect(st0.fallQuat.w).not.toBe(1)
    expect((handle.destruct() as { animating: boolean }).animating).toBe(true)

    handle.updateDestructibles(5)
    expect(setSpy).toHaveBeenCalledTimes(2)
    const back = new THREE.Matrix4()
    mesh.getMatrixAt(0, back)
    expect(back.equals(base(0))).toBe(true)
    expect((states[0] as { fallQuat: { w: number } }).fallQuat.w).toBe(1)
    expect((handle.destruct() as { ptr: number }).ptr).toBe(0)
  })
})

describe('poseGlb：逐帧姿态不强制全树 updateMatrixWorld（renderer 根遍历已传播）', () => {
  it('poseGlbRig 写位姿/炮塔矩阵但不调用 updateMatrixWorld', () => {
    const kf = { t: [0, 10], pos: [0, 0, 0, 5, 0, 0], yaw: [0, 0.5], pitch: [0, 0], roll: [0, 0] }
    const v = {
      def: { eid: 1, account_id: 1, tank_id: 10001, team: 1, death_t: null, pos: [0, 0, 0, 0, 0, 0], pose_kf: kf },
      group: new THREE.Group(),
      turretG: new THREE.Group(),
      gunPivot: new THREE.Group(),
      meshHull: new THREE.Mesh(),
      hullGroup: new THREE.Group(),
      detachedTurrets: [],
      proxyVisual: null,
      glbVisual: null,
      labelAnchor: new THREE.Vector3(),
      trail: null,
      tread: null,
      treadMesh: null,
      glb: new THREE.Group(),
      glbParts: (() => {
        const gun = new THREE.Group()
        gun.name = 'gun_01'
        const mask = new THREE.Group()
        mask.name = 'gun_01_mask'
        return {
          hullGroup: new THREE.Group(),
          turretNode: null,
          gunNodes: [gun, mask],
          recoilNodes: [gun],
          tP: [0, 1, 0], gP: [0, 2, 1],
          poseT: new THREE.Matrix4(), poseG: new THREE.Matrix4(),
        }
      })(),
    } as never
    const deps: VehicleRuntimeDeps = {
      store: { glbOn: false, lastKnownOn: false },
      destroyed: () => false,
      sessionGen: () => 0,
      getScene: () => new THREE.Scene(),
      getT: () => 5,
      getData: () => ({ vehicles: [], detached_turrets: [] }) as never,
      teamColor: () => 0xff0000,
      quality: () => ({}),
      classIconsVisible: () => false,
      showMarkerStatus: () => false,
      invalidate: vi.fn(),
      visibleAt: () => true,
      sceneLifeAt: () => null,
      sampleHeight: () => 0,
      treadAttachVehicle: vi.fn(),
      disposeObject3D: vi.fn(),
      poseGrid: {} as never,
      visByEid: () => new Map(),
      contactShadows: () => null,
      scopedHiddenEid: () => 0,
    }
    const rt = createVehicleRuntime(deps)
    const worldSpy = vi.spyOn(THREE.Object3D.prototype, 'updateMatrixWorld')
    rt.poseGlbRig(v, 5, new THREE.Vector3(1, 0, 2))
    expect(worldSpy).not.toHaveBeenCalled()
    expect((v as unknown as { glb: THREE.Group }).glb.position.equals(new THREE.Vector3(1, 0, 2))).toBe(true)
    expect((v as unknown as { glbParts: { poseT: THREE.Matrix4 } }).glbParts.poseT).not.toEqual(new THREE.Matrix4())
    worldSpy.mockRestore()

    const mounted = v as import('./vehicleRuntimeTypes.js').RuntimeVehicle
    const gunPose = mounted.glbParts!.poseG.clone()
    const turretPose = mounted.glbParts!.poseT.clone()
    const maskPose = mounted.glbParts!.gunNodes[1].matrix.clone()
    const base = new THREE.Vector3().setFromMatrixPosition(gunPose)
    const axis = new THREE.Vector3(0, 1, 0).transformDirection(gunPose)
    mounted.gunFireTimes = [4.9]
    mounted.gunRecoil = [.33, .1, .8]
    rt.poseGlbRig(v, 5, new THREE.Vector3(1, 0, 2))
    const recoiled = new THREE.Vector3().setFromMatrixPosition(mounted.glbParts!.poseG)
    expect(recoiled.distanceTo(base.addScaledVector(axis, -.33))).toBeCloseTo(0)
    expect(mounted.glbParts!.poseT).toEqual(turretPose)
    // 炮盾只跟俯仰/炮塔，不随炮管后坐平移。
    expect(mounted.glbParts!.gunNodes[1].matrix).toEqual(maskPose)
    mounted.gunFireTimes = [5.1]
    rt.poseGlbRig(v, 5, new THREE.Vector3(1, 0, 2))
    expect(mounted.glbParts!.poseG).toEqual(gunPose)
  })
})

describe('renderLoop 加载期停帧、软粒子 RT 自释放与首帧钩子；sessionRuntime 切场清理', () => {
  it('loading（非 first-frame）与 context lost 时硬门控不推进时间不渲染；软粒子归零释放 RT；首帧提交触发 onFirstFrameReady', () => {
    let contextLost = false
    const render = vi.fn()
    const rafStub = vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
    try {
      const store: Record<string, unknown> = {
        loading: true, loadStage: 'map-assets', mapReady: false, hasData: false,
        fps: 0, frameMs: 0, framePeakMs: 0,
      }
      const tryMarkFirstReadyFrame = vi.fn(() => { store.loadStage = 'ready' })
      const host: Record<string, unknown> = {
        destroyed: false, paused: false, rafId: 0,
        T: 10, END: 100, SPEED: 1, DATA: { periods: [] }, PLAYING: true,
        frameDirty: true, lastRenderAt: 0, followAnchor: null,
        PERF: false, DEBUG: false,
        container: { clientWidth: 100, clientHeight: 100 },
        renderer: {
          render, info: { autoReset: true, reset: vi.fn() },
          getContext: () => ({ isContextLost: () => contextLost }),
          getDrawingBufferSize: (v: THREE.Vector2) => v.set(64, 32),
          getRenderTarget: () => null, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
          setRenderTarget: vi.fn(), clear: vi.fn(), autoClear: true,
          shadowMap: { autoUpdate: false, needsUpdate: false },
        },
        clock: { getDelta: () => 0.05 },
        camera: new THREE.PerspectiveCamera(),
        scene: new THREE.Scene(),
        controls: { update: () => false, target: new THREE.Vector3(), enabled: true, minDistance: 0 },
        sunLight: null,
        store,
        mapWorld: { animLayerMats: () => [], mapScenery: () => null, dynamicFog: () => null, tickDynamicLights: () => {}, destruct: () => null, maybeRebuildTerrainLod: () => {} },
        cameraRuntime: { cam: () => 'free', cameraDriven: () => false, cameraBlend: () => false, fovRestore: () => false, flyMode: () => false, zoomTick: () => {}, renderArmorHighlight: () => {}, armorStats: () => ({}) },
        clampOrbitCameraToTerrain: () => {}, clampCameraTarget: () => {},
        labels: { updateLabels: () => {} }, updateBases: () => {}, tick: vi.fn(), setPlaying: vi.fn(),
        battle: { isActive: () => false, transients: { updateNow: () => {} }, updateBattleFx: () => {}, updateGunfire: () => {}, advanceWreckClock: () => {}, muzzleRoot: new THREE.Group() },
        vehicles: { frameTiming: () => {}, getVehicles: () => [] },
        session: {
          isReadySession: () => true,
          tryMarkFirstReadyFrame,
          handleFirstRenderError: () => false,
        },
        waterReflection: { update: vi.fn() },
      }
      const loop = installRenderLoop(host as never, () => host as never)
      const drawWithDepth = vi.spyOn(loop.mapParticleDepth, 'render')

      // 1. 加载中（map-assets）：完全停帧，不推进 T、不渲染
      loop.animate()
      expect(host.T).toBe(10)
      expect(render).not.toHaveBeenCalled()

      // 2. context lost：同样不推进 T、不渲染
      store.loading = false
      store.loadStage = 'ready'
      contextLost = true
      loop.animate()
      expect(host.T).toBe(10)
      expect(render).not.toHaveBeenCalled()

      // 3. first-frame 放行：渲染首帧、主绘制仅提交一次、提交后经 session.tryMarkFirstReadyFrame 完成首帧
      contextLost = false
      store.loading = true
      store.loadStage = 'first-frame'
      loop.animate()
      expect(render).toHaveBeenCalledTimes(1)
      expect(drawWithDepth).toHaveBeenCalledTimes(1)
      expect(tryMarkFirstReadyFrame).toHaveBeenCalledTimes(1)
    } finally {
      rafStub.unstubAllGlobals()
    }
  })

  it('teardownSession 释放 renderLists / 太阳阴影 / gpu pending / baseViews / debug 引用，disposeCore 清理车模缓存', () => {
    const renderListsDispose = vi.fn()
    const shadowMapDispose = vi.fn()
    const gpuPoll = vi.fn()
    const gpuDetach = vi.fn()
    const disposeCacheAll = vi.fn()
    const sunLight = new THREE.DirectionalLight()
    sunLight.castShadow = true
    ;(sunLight.shadow as unknown as { map: unknown }).map = { dispose: shadowMapDispose }
    const dbg: Record<string, unknown> = {
      __waterMats: ['m'], __destructDebug: () => ({}), __terrain: {}, __waterReflection: {},
      __grass: {}, __pbV: [], __ambient: { frames: 1 },
    }
    vi.stubGlobal('window', dbg)
    vi.stubGlobal('removeEventListener', vi.fn())
    try {
      const domElement = { removeEventListener: vi.fn(), remove: vi.fn() }
      const host: Record<string, unknown> = {
        DEBUG: true, destroyed: false, sunLight,
        renderer: {
          domElement, renderLists: { dispose: renderListsDispose },
          dispose: vi.fn(), forceContextLoss: vi.fn(),
        },
        store: {
          mapReady: true, recorderCameraStatus: 'ready', recorderViewAvailable: true, recorderModeUnknown: false,
          baseViews: [{ baseId: 'A' }], playbackSession: {}, hasData: true, killfeed: [], banner: null,
          pointsFriend: null, pointsEnemy: null, scoreFriend: 0, scoreEnemy: 0,
          hpFriend: 0, hpFriendMax: 0, hpEnemy: 0, hpEnemyMax: 0, hpFriendPct: 100, hpEnemyPct: 100,
          friendlyTeam: 1, roster: { team1: [], team2: [], unknown: [] },
        },
        POSE_GRID: { tStart: 1, samples: 2 },
        session: { bumpSessionGen: vi.fn(), setSessionMode: vi.fn() },
        cameraRuntime: { resetSessionState: vi.fn(), resetFollow: vi.fn(), detachListeners: vi.fn(), releaseCore: vi.fn(), onScenePointerDown: vi.fn(), onScenePointerUp: vi.fn() },
        contactShadowCtl: { dispose: vi.fn() },
        mapWorld: { resetMapLighting: vi.fn(), dispose: vi.fn() },
        battle: { dispose: vi.fn(), resetShotPtr: vi.fn() },
        pickReporter: { dispose: vi.fn() },
        waterReflection: { dispose: vi.fn() },
        mapParticleDepth: { dispose: vi.fn() },
        annotationScene: { clearSessionProjection: vi.fn(), cancelAnnotationGesture: vi.fn(), restoreTouches: vi.fn(), detach: vi.fn(), dispose: vi.fn() },
        clearBases: vi.fn(), clearSpawns: vi.fn(),
        tread: { dispose: vi.fn() },
        vehicles: { dispose: vi.fn(), disposeCacheAll },
        vehicleLife: { reset: vi.fn() },
        battleMarkers: { clear: vi.fn() },
        labels: { resetSessionState: vi.fn(), resetCursors: vi.fn(), resetRoster: vi.fn() },
        gpu: { poll: gpuPoll, detach: gpuDetach },
        perfProbe: { attachRenderer: vi.fn() },
        onResize: vi.fn(),
      }
      const runtime = installSessionRuntime(host as never, () => host as never)
      runtime.teardownSession()
      expect(renderListsDispose).toHaveBeenCalledTimes(1)
      expect(shadowMapDispose).toHaveBeenCalledTimes(1)
      expect(sunLight.castShadow).toBe(false)
      expect(gpuPoll).toHaveBeenCalledTimes(1)
      expect((host.store as { baseViews: unknown[] }).baseViews).toEqual([])
      expect(dbg.__waterMats).toBeUndefined()
      expect(dbg.__destructDebug).toBeUndefined()
      expect(dbg.__terrain).toBeUndefined()
      expect(dbg.__waterReflection).toBeDefined()
      expect(dbg.__grass).toBeUndefined()
      expect(dbg.__pbV).toBeUndefined()
      expect(dbg.__ambient).toBeUndefined()

      runtime.disposeCore()
      expect(disposeCacheAll).toHaveBeenCalledTimes(1)
      expect(gpuDetach).toHaveBeenCalledTimes(1)
      expect(dbg.__waterReflection).toBeDefined()

      host.destroyed = true
      runtime.disposeCore()
      expect(dbg.__waterReflection).toBeUndefined()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('暂停态焦点未变时，仅延迟几何失效（frameDirty）刷新太阳阴影，相机原地旋转不重绘阴影图', () => {
    const rafStub = vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
    try {
      const sunLight = new THREE.DirectionalLight(0xffffff, 1)
      sunLight.position.set(100, 120, 80)
      sunLight.target.position.set(0, 0, 0)
      const shadowMap = { enabled: false, type: 0, autoUpdate: false, needsUpdate: false }
      const renderer = {
        render: vi.fn(),
        info: { autoReset: true, reset: vi.fn() },
        getContext: () => ({ isContextLost: () => false }),
        getDrawingBufferSize: (v: THREE.Vector2) => v.set(64, 32),
        getRenderTarget: () => null, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
        setRenderTarget: vi.fn(), clear: vi.fn(), autoClear: true,
        shadowMap,
      }
      configureSunShadow(renderer as unknown as THREE.WebGLRenderer, sunLight, 'high', true)
      sunLight.shadow.map = {} as THREE.WebGLRenderTarget
      let cameraMoved = false
      const battleLayer = new THREE.ShaderMaterial({ uniforms: { uTime: { value: -1 } } })
      battleLayer.userData.startEvent = 'battleStart'
      const fog = { update: vi.fn() }
      const reflection = vi.fn()
      const store: Record<string, unknown> = {
        loading: false, loadStage: 'ready', mapReady: false, hasData: true,
        fps: 0, frameMs: 0, framePeakMs: 0,
      }
      const host: Record<string, unknown> = {
        destroyed: false, paused: false, rafId: 0,
        T: 10, END: 100, SPEED: 1, DATA: { periods: [{ period: 3, clock: 5, remaining_s: 400 }] }, PLAYING: false,
        frameDirty: true, lastRenderAt: 0, followAnchor: null,
        PERF: false, DEBUG: false,
        container: { clientWidth: 100, clientHeight: 100 },
        renderer,
        clock: { getDelta: () => 0.016 },
        camera: new THREE.PerspectiveCamera(),
        scene: new THREE.Scene(),
        controls: { update: () => cameraMoved, target: new THREE.Vector3(0, 0, 0), enabled: true, minDistance: 0 },
        sunLight,
        store,
        mapWorld: { animLayerMats: () => [battleLayer], mapScenery: () => null, dynamicFog: () => fog, tickDynamicLights: () => {}, destruct: () => null, maybeRebuildTerrainLod: () => {} },
        cameraRuntime: { cam: () => 'free', cameraDriven: () => false, cameraBlend: () => false, fovRestore: () => false, flyMode: () => false, zoomTick: () => {}, renderArmorHighlight: () => {}, armorStats: () => ({}) },
        clampOrbitCameraToTerrain: () => {}, clampCameraTarget: () => {},
        labels: { updateLabels: () => {} }, updateBases: () => {}, tick: vi.fn(), setPlaying: vi.fn(),
        battle: { isActive: () => false, transients: { updateNow: () => {} }, updateBattleFx: () => {}, updateGunfire: () => {}, advanceWreckClock: () => {}, muzzleRoot: new THREE.Group() },
        vehicles: { frameTiming: () => {}, getVehicles: () => [] },
        session: { isReadySession: () => true, tryMarkFirstReadyFrame: vi.fn(), handleFirstRenderError: () => false },
        waterReflection: { update: reflection },
      }
      const loop = installRenderLoop(host as never, () => host as never)

      // 首帧初始化焦点与阴影后清掉 needsUpdate
      loop.animate()
      expect(fog.update).toHaveBeenCalledExactlyOnceWith({ sceneSeconds: 10, battleSeconds: 5, remainingSeconds: 395 })
      expect(fog.update).toHaveBeenCalledBefore(reflection)
      expect(battleLayer.uniforms.uTime.value).toBe(5)
      expect(shadowMap.needsUpdate).toBe(true)
      shadowMap.needsUpdate = false
      expect(host.frameDirty).toBe(false)

      // 1. 仅绕同一焦点旋转相机（frameDirty=false, T 未变, target 未变）：不重绘太阳阴影图
      cameraMoved = true
      loop.animate()
      expect(fog.update).toHaveBeenCalledTimes(2)
      expect(fog.update).toHaveBeenLastCalledWith({ sceneSeconds: 10, battleSeconds: 5, remainingSeconds: 395 })
      expect(battleLayer.uniforms.uTime.value).toBe(5)
      expect(shadowMap.needsUpdate).toBe(false)

      // 2. 延迟几何变更（如受损履带挂入触发 invalidate() -> frameDirty=true）：立即刷新太阳阴影图
      cameraMoved = false
      host.frameDirty = true
      loop.animate()
      expect(shadowMap.needsUpdate).toBe(true)
      expect(host.frameDirty).toBe(false)
      loop.animate()
      expect(fog.update).toHaveBeenCalledTimes(3)
      // A new scene has no comparison texture yet. Only the full scene
      // may populate it. The next paused frame must refresh the water.
      sunLight.shadow.map = null
      const updateWater = vi.fn()
      host.requestWaterReflectionRefresh = updateWater
      Object.assign(host.mapWorld as object, { waterMeshes: () => [new THREE.Object3D()] })
      Object.assign(host, { invalidate: loop.invalidate })
      renderer.render.mockImplementationOnce(() => { sunLight.shadow.map = {} as THREE.WebGLRenderTarget })
      reflection.mockClear()
      host.frameDirty = true
      loop.animate()
      expect(reflection).not.toHaveBeenCalled()
      expect(updateWater).toHaveBeenCalledOnce()
      expect(host.frameDirty).toBe(true)
      loop.animate()
      expect(reflection).toHaveBeenCalledOnce()
      expect(host.frameDirty).toBe(false)
      battleLayer.dispose()
    } finally {
      rafStub.unstubAllGlobals()
    }
  })
})
