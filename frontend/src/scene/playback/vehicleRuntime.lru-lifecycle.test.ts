import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { disposeObject3D } from '../materialDispose.js'
import { SCOPED_HIDDEN_LAYER } from './cameraRuntime.js'

const SUSP = {
  wheels: [[1, 0.15, 0.15]],
  chains: { left: [[[-3, 0], [-1, 0], [1, 0], [3, 0]]], right: [[[-3, 0], [-1, 0], [1, 0], [3, 0]]] },
  wheels_reaction_speed: 5,
  track_bending: null,
}
const SD = {
  model_origins: { track: [1, 2, 3], turret: [10, 20, 30] },
  configs: [{ turret_index: 0, gun_index: 0, turret_local: 1, gun_local: 2 }],
}

const namedMesh = (name: string, geo = new THREE.BufferGeometry()) => {
  const m = new THREE.Mesh(geo)
  m.name = name
  return m
}

function makeTankScene(opts: { rightWheelMismatch?: boolean } = {}) {
  const root = new THREE.Group()
  root.add(namedMesh('hull'))
  const gun = new THREE.Group(); gun.name = 'gun_01'; gun.add(namedMesh('m_barrel'))
  const t1 = new THREE.Group(); t1.name = 'turret_01'; t1.add(gun)
  root.add(t1)
  for (const side of ['L', 'R'] as const) {
    const trackGeo = new THREE.BoxGeometry(0.8, 6.5, 0.75)
    trackGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(trackGeo.attributes.position.count * 2), 2))
    root.add(namedMesh(`chassis_track_${side}`, trackGeo))
    const wheels = side === 'R' && opts.rightWheelMismatch ? 2 : 1
    for (let i = 1; i <= wheels; i++) {
      root.add(namedMesh(`chassis_wheel_${side}_${String(i).padStart(2, '0')}`, new THREE.BoxGeometry(0.6, 1.0, 1.0)))
    }
  }
  return root
}

const gltfMock = vi.hoisted(() => ({ rightWheelMismatch: false }))
const provider = vi.hoisted(() => ({
  bytes: vi.fn(),
  json: vi.fn(),
  configured: () => true,
  url: (path: string) => 'https://assets.test/v/d1' + path,
}))
vi.mock('../assetProvider.js', () => ({ assetProvider: provider }))
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    register() { return this }
    parse(bytes: ArrayBuffer, _path: string, onLoad: (g: { scene: THREE.Object3D }) => void) {
      if (bytes && new Uint8Array(bytes)[0] === 1) {
        const scene = new THREE.Group()
        scene.add(namedMesh('chassis_track_crash_L'), namedMesh('chassis_track_crash_R'))
        onLoad({ scene })
        return
      }
      onLoad({ scene: makeTankScene({ rightWheelMismatch: gltfMock.rightWheelMismatch }) })
    }
  },
}))

import { clearReadonlyJsonCache } from '../agentData.js'
import { createVehicleRuntime, type VehicleRuntimeCreateDeps } from './vehicleRuntime.js'

function makeVehicles(tankIds: number[]) {
  const pos = Array.from({ length: 303 }, (_, i) => (i % 3 === 2 ? 0.2 * Math.floor(i / 3) : 0))
  const zeros = Array.from({ length: 101 }, () => 0)
  return tankIds.map((tankId, i) => ({
    eid: i + 1, account_id: i + 1, tank_id: tankId, team: 1, death_t: null,
    turret_local: 1, gun_local: 2,
    coverage: [0, 100], pos, hull_yaw: zeros, hull_pitch: zeros, hull_roll: zeros,
  }))
}

function makeDeps(data: Record<string, unknown>, overrides: Partial<VehicleRuntimeCreateDeps> = {}) {
  const scene = new THREE.Scene()
  const deps: VehicleRuntimeCreateDeps = {
    store: { glbOn: false, lastKnownOn: false },
    destroyed: () => false,
    sessionGen: () => 0,
    getScene: () => scene,
    getT: () => 2,
    getData: () => data as never,
    teamColor: () => 0xff0000,
    quality: () => ({ treadMarks: true }),
    classIconsVisible: () => false,
    showMarkerStatus: () => false,
    invalidate: vi.fn(),
    visibleAt: () => true,
    sceneLifeAt: () => null,
    sampleHeight: () => 0,
    treadAttachVehicle: vi.fn(),
    disposeObject3D: vi.fn(),
    poseGrid: { tStart: 0, samples: 101 } as never,
    visByEid: () => new Map(),
    contactShadows: () => null,
    scopedHiddenEid: () => 0,
    ...overrides,
  }
  return { deps, scene }
}

function defaultJsonRoutes() {
  provider.json.mockImplementation(async (path: string) => {
    if (path.startsWith('/tank/')) return SD
    if (path.startsWith('/suspension/')) return SUSP
    if (path === '/gun-effects/index.json') {
      return {
        schema: 1,
        vehicles: { 10001: { guns: { '1:2': 'heavy_gun' }, recoil: { gun_01: [0.3, 0.1, 0.8] } } },
        effects: { heavy_gun: { effect: 'muzzle_heavy.glb' } },
      }
    }
    return null
  })
}

beforeEach(() => {
  gltfMock.rightWheelMismatch = false
  provider.bytes.mockReset().mockImplementation(async (url: string) => new Uint8Array([url.endsWith('track_damage.glb') ? 1 : 0]))
  provider.json.mockReset()
  clearReadonlyJsonCache()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('vehicleRuntime 调度、取消、首帧延迟与阴影/图层契约', () => {
  it('applyGlbToggle 按 unique tank_id 去重调度，同车型不浪费并发槽', async () => {
    defaultJsonRoutes()
    const requested: string[] = []
    const pending = new Map<string, (v: Uint8Array) => void>()
    provider.bytes.mockImplementation((url: string) => {
      requested.push(url)
      return new Promise<Uint8Array>((resolve) => { pending.set(url, resolve) })
    })
    const data = { vehicles: makeVehicles([10001, 10001, 10001, 10001, 10002, 10003, 10004]), detached_turrets: [] }
    const { deps } = makeDeps(data)
    const rt = createVehicleRuntime(deps)
    rt.buildVehicles()

    const load = rt.applyGlbToggle(true)
    await vi.waitFor(() => expect(requested).toHaveLength(4))
    // 4 个并发槽全部给不同 tank_id，而不是 4 台 10001 占满全部槽位
    expect(new Set(requested)).toEqual(new Set([
      '/glb/10001/model.glb', '/glb/10002/model.glb', '/glb/10003/model.glb', '/glb/10004/model.glb',
    ]))
    for (const resolve of pending.values()) resolve(new Uint8Array([0]))
    await load
    const vs = rt.getVehicles()
    expect(vs.every((v) => v.glb != null)).toBe(true)
    expect(vs[0].glb).not.toBe(vs[1].glb)
    rt.disposeCacheAll()
  })

  it('applyGlbToggle(false) 与重入立即中止前一次在途请求', async () => {
    defaultJsonRoutes()
    const signals: AbortSignal[] = []
    provider.bytes.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal)
      return new Promise<Uint8Array>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      })
    })
    const { deps } = makeDeps({ vehicles: makeVehicles([10001]), detached_turrets: [] })
    const rt = createVehicleRuntime(deps)
    rt.buildVehicles()

    const first = rt.applyGlbToggle(true)
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    await rt.applyGlbToggle(false)
    await first
    expect(signals[0].aborted).toBe(true)
    rt.disposeCacheAll()
  })

  it('deferSecondaryAssets 开启时首帧前暂存 gunEffect/trackDamage，首帧后统一启动（tread 保持即时挂载）', async () => {
    defaultJsonRoutes()
    const onGunEffectResolved = vi.fn()
    const data = {
      vehicles: makeVehicles([10001]),
      detached_turrets: [],
      module_crew_states: [
        { clock: 1, vehicle_eid: 1, component_code: 34, component: 'right_track', state: 'critical_disabled' },
      ],
    }
    const { deps } = makeDeps(data, { deferSecondaryAssets: true, onGunEffectResolved })
    const rt = createVehicleRuntime(deps)
    rt.buildVehicles()
    await rt.applyGlbToggle(true)

    expect(deps.treadAttachVehicle).toHaveBeenCalledTimes(1)
    expect(onGunEffectResolved).not.toHaveBeenCalled()
    expect(provider.bytes.mock.calls.some(([u]) => String(u).endsWith('track_damage.glb'))).toBe(false)
    expect(provider.json.mock.calls.some(([u]) => u === '/gun-effects/index.json')).toBe(false)

    rt.onFirstFrameReady()
    await vi.waitFor(() => {
      expect(onGunEffectResolved).toHaveBeenCalledWith('muzzle_heavy.glb')
      expect(rt.getVehicles()[0].applyTrackDamage).toBeTypeOf('function')
    })

    // 切场前未首帧时：dispose 清空延迟队列，0 次启动重型旁路
    rt.dispose()
    onGunEffectResolved.mockClear()
    rt.buildVehicles()
    await rt.applyGlbToggle(true)
    rt.dispose()
    rt.onFirstFrameReady()
    await new Promise((r) => setTimeout(r, 20))
    expect(onGunEffectResolved).not.toHaveBeenCalled()
    rt.disposeCacheAll()
  })

  it('contactShadows.attachModel 排在 collectSuspensionParts 之后且关闭 GLB 时调用 detachModel', async () => {
    defaultJsonRoutes()
    let attachedTrackGeo: THREE.BufferGeometry | null = null
    const shadows = {
      syncSun: vi.fn(),
      setFootprint: vi.fn(),
      attachModel: vi.fn((_owner: object, model: THREE.Object3D) => {
        const mesh = model.getObjectByName('chassis_track_L') as THREE.Mesh | undefined
        attachedTrackGeo = mesh?.geometry ?? null
      }),
      detachModel: vi.fn(),
      update: vi.fn(),
      reground: vi.fn(),
      count: () => 0,
      silhouetteCount: () => 0,
      dispose: vi.fn(),
    }
    const { deps } = makeDeps({ vehicles: makeVehicles([10001]), detached_turrets: [] }, {
      contactShadows: () => shadows as never,
    })
    const rt = createVehicleRuntime(deps)
    rt.buildVehicles()
    await rt.applyGlbToggle(true)
    const [v] = rt.getVehicles()
    const clonedTrackGeo = v.suspParts!.sides.L!.tracks[0].parts[0].mesh.geometry
    expect(shadows.attachModel).toHaveBeenCalledTimes(1)
    expect(attachedTrackGeo).toBe(clonedTrackGeo)

    await rt.applyGlbToggle(false)
    expect(shadows.detachModel).toHaveBeenCalledExactlyOnceWith(v)
    rt.disposeCacheAll()
  })

  it('开镜态挂载 trackDamage alternate 时同步子树图层为 SCOPED_HIDDEN_LAYER', async () => {
    defaultJsonRoutes()
    const data = {
      vehicles: makeVehicles([10001]),
      detached_turrets: [],
      module_crew_states: [
        { clock: 1, vehicle_eid: 1, component_code: 34, component: 'right_track', state: 'critical_disabled' },
      ],
    }
    const { deps } = makeDeps(data, { scopedHiddenEid: () => 1 })
    const rt = createVehicleRuntime(deps)
    rt.buildVehicles()
    await rt.applyGlbToggle(true)
    const [v] = rt.getVehicles()
    await vi.waitFor(() => expect(v.applyTrackDamage).toBeTypeOf('function'))
    const crashL = v.glb!.getObjectByName('chassis_track_crash_L')!
    const crashR = v.glb!.getObjectByName('chassis_track_crash_R')!
    expect(crashL.layers.isEnabled(SCOPED_HIDDEN_LAYER)).toBe(true)
    expect(crashL.layers.isEnabled(0)).toBe(false)
    expect(crashR.layers.isEnabled(SCOPED_HIDDEN_LAYER)).toBe(true)
    rt.disposeCacheAll()
  })

  it('dispose() 传递共享 released Set，共享代理几何体只释放一次不重复 dispose', () => {
    const { deps } = makeDeps({ vehicles: makeVehicles([10001, 10002, 10003, 10004]), detached_turrets: [] }, {
      disposeObject3D: (root: unknown, released?: Set<object>) => disposeObject3D(root as THREE.Object3D, released),
    })
    const rt = createVehicleRuntime(deps)
    rt.buildVehicles()
    const vs = rt.getVehicles()
    const sharedTrackGeo = (vs[0].lastKnownProxy as THREE.Mesh).geometry
    const sharedHullGeo = vs[0].meshHull.geometry
    const trackSpy = vi.spyOn(sharedTrackGeo, 'dispose')
    const hullSpy = vi.spyOn(sharedHullGeo, 'dispose')

    rt.dispose()
    expect(trackSpy).toHaveBeenCalledTimes(1)
    expect(hullSpy).toHaveBeenCalledTimes(1)
    rt.disposeCacheAll()
  })

  it('collectSuspensionParts 右侧失败早退时释放左侧已克隆几何并恢复原几何，chainDrift 死区跳过微抖', async () => {
    defaultJsonRoutes()
    gltfMock.rightWheelMismatch = true
    const disposedGeos = new Set<THREE.BufferGeometry>()
    const geoDisposeSpy = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose').mockImplementation(function (this: THREE.BufferGeometry) {
      disposedGeos.add(this)
    })
    const { deps } = makeDeps({ vehicles: makeVehicles([10001]), detached_turrets: [] })
    const rt = createVehicleRuntime(deps)
    rt.buildVehicles()
    await rt.applyGlbToggle(true)
    const [v] = rt.getVehicles()
    expect(v.glb).toBeTruthy()
    expect(v.suspParts).toBeNull()
    // 左侧履带曾 clone 出 1 份几何，右侧校验失败早退前必须 dispose 它且左履带恢复回未释放的原几何
    expect(disposedGeos.size).toBeGreaterThanOrEqual(1)
    const leftTrackMesh = v.glb!.getObjectByName('chassis_track_L') as THREE.Mesh
    expect(disposedGeos.has(leftTrackMesh.geometry)).toBe(false)
    geoDisposeSpy.mockRestore()
    rt.disposeCacheAll()

    // 死区验证：极微地形抖动 (< 1e-4) 不重复改写履带顶点 buffer
    gltfMock.rightWheelMismatch = false
    let groundY = 0
    const { deps: deps2 } = makeDeps({ vehicles: makeVehicles([10001]), detached_turrets: [] }, {
      sampleHeight: () => groundY,
    })
    const rt2 = createVehicleRuntime(deps2)
    rt2.buildVehicles()
    await rt2.applyGlbToggle(true)
    const [v2] = rt2.getVehicles()
    const posAttr = v2.suspParts!.sides.L!.tracks[0].parts[0].posAttr
    let updates = 0
    Object.defineProperty(posAttr, 'needsUpdate', {
      configurable: true,
      get: () => false,
      set: (val: boolean) => { if (val) updates++ },
    })

    rt2.frameTiming(0.1, false)
    rt2.applyPose(v2)
    expect(updates).toBe(0)

    // 微抖 5e-5 (< 1e-4)：不触发重写
    groundY = 5e-5
    rt2.frameTiming(0.1, false)
    rt2.applyPose(v2)
    expect(updates).toBe(0)

    // 显著地形起伏 0.05 (> 1e-4)：立即触发重写
    groundY = 0.05
    rt2.frameTiming(0.1, false)
    rt2.applyPose(v2)
    expect(updates).toBe(1)
    rt2.disposeCacheAll()
  })
})
