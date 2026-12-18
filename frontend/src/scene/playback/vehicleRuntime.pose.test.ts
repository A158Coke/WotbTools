import { describe, expect, it, vi, beforeEach } from 'vitest'
import * as THREE from 'three'
import { writeUvOffsetV, measureBeltUvSlope, chainBottomRunDir, chainChanged, chainDrift } from '../suspension.js'
import { poseFromYPR } from '../glbRig.js'
import { sampleVehiclePoseGame } from '../../replay-local/pose/vehiclePose.js'

const SUSP = {
  wheels: [[1, 0.15, 0.15]],
  chains: { left: [[[-3, 0], [-1, 0], [1, 0], [3, 0]]], right: [[[-3, 0], [-1, 0], [1, 0], [3, 0]]] },
  wheels_reaction_speed: 5,
  track_bending: null,
}
const SD = { model_origins: { track: [1, 2, 3], turret: [10, 20, 30] }, configs: [{ turret_node: 1, gun_node: 1 }] }

const namedMesh = (name: string, geo = new THREE.BufferGeometry()) => {
  const m = new THREE.Mesh(geo)
  m.name = name
  return m
}
function suspTank(wheelsPerSide = 1) {
  const root = new THREE.Group()
  root.add(namedMesh('hull'))
  const gun = new THREE.Group(); gun.name = 'gun_01'; gun.add(namedMesh('m_barrel'))
  const t1 = new THREE.Group(); t1.name = 'turret_01'; t1.add(gun)
  root.add(t1)
  for (const side of ['L', 'R'] as const) {
    const trackGeo = new THREE.BoxGeometry(0.8, 6.5, 0.75)
    trackGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(trackGeo.attributes.position.count * 2), 2))
    root.add(namedMesh(`chassis_track_${side}`, trackGeo))
    for (let i = 1; i <= wheelsPerSide; i++) {
      root.add(namedMesh(`chassis_wheel_${side}_${String(i).padStart(2, '0')}`, new THREE.BoxGeometry(0.6, 1.0, 1.0)))
    }
  }
  return root
}

const gltfMock = vi.hoisted(() => ({ mode: 'error' as 'error' | 'susp' | 'mismatch' }))
const provider = vi.hoisted(() => ({
  bytes: vi.fn(),
  json: vi.fn(),
  configured: () => true,
  url: (path: string) => 'https://assets.test/v/dataset' + path,
}))
vi.mock('../assetProvider.js', () => ({ assetProvider: provider }))
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    register() { return this }
    parse(_bytes: ArrayBuffer, _path: string, onLoad: (g: { scene: THREE.Object3D }) => void, onError: (e: unknown) => void) {
      if (gltfMock.mode === 'error') { onError(new Error('stub parse failure')); return }
      if (_bytes && new Uint8Array(_bytes)[0] === 1) {
        const scene = new THREE.Group()
        scene.add(namedMesh('chassis_track_crash_L'), namedMesh('chassis_track_crash_R'))
        onLoad({ scene })
        return
      }
      onLoad({ scene: suspTank(gltfMock.mode === 'mismatch' ? 2 : 1) })
    }
  },
}))

import { createVehicleRuntime } from './vehicleRuntime.js'
import type { VehicleRuntimeDeps } from './vehicleRuntime.js'

function makeData(vehicleCount = 1) {
  return {
    vehicles: Array.from({ length: vehicleCount }, (_, i) => ({
      eid: i + 1, account_id: i + 1, tank_id: 10001, team: 1, death_t: null,
      coverage: [0, 100], pos: posColumn(), hull_yaw: col(0), hull_pitch: col(0), hull_roll: col(0),
    })),
    detached_turrets: [],
  }
}
function posColumn() {
  const out: number[] = []
  for (let i = 0; i < 101; i++) out.push(0, 0, 0.2 * i)
  return out
}
const col = (v: number) => Array.from({ length: 101 }, () => v)
const ramp = (start: number, step: number) => Array.from({ length: 101 }, (_, i) => start + step * i)

function makeDeps(data: ReturnType<typeof makeData>, overrides: Partial<VehicleRuntimeDeps> = {}) {
  const scene = new THREE.Scene()
  const deps: VehicleRuntimeDeps = {
    store: { glbOn: false, lastKnownOn: false },
    destroyed: () => false,
    sessionGen: () => 0,
    getScene: () => scene,
    getT: () => 0,
    getData: () => data as never,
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
    poseGrid: { tStart: 0, samples: 101 } as never,
    visByEid: () => new Map(),
    contactShadows: () => null,
    scopedHiddenEid: () => 0,
    ...overrides,
  }
  return { deps, scene, data }
}

function jsonRoutes({ susp = SUSP as unknown, sd = SD as unknown }: { susp?: unknown; sd?: unknown } = {}) {
  provider.json.mockImplementation((p: string) => {
    if (p.startsWith('/suspension/')) return susp === null ? Promise.reject(new Error('404')) : Promise.resolve(susp)
    if (p.startsWith('/tank/')) return Promise.resolve(sd)
    return Promise.resolve(null)
  })
}

beforeEach(() => {
  provider.bytes.mockReset().mockResolvedValue(new ArrayBuffer(8))
  provider.json.mockReset()
  gltfMock.mode = 'susp'
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

async function mountSuspension(vehicleCount = 1, data?: ReturnType<typeof makeData>) {
  const d = data ?? makeData(vehicleCount)
  const { deps, scene } = makeDeps(d)
  const rt = createVehicleRuntime(deps)
  rt.buildVehicles()
  jsonRoutes()
  await rt.applyGlbToggle(true)
  const vs = rt.getVehicles()
  return { rt, vs, deps, scene }
}

describe('playback track damage and observed module states', () => {
  it('loads and swaps the target track using only confirmed hit feedback', async () => {
    let time = 0
    const data = {
      ...makeData(),
      module_damage_events: [85.49, 92.78].map(clock => ({
        clock, victim_eid: 1, component_code: 34, component: 'right_track', state_code: 2, state: 'critical',
      })),
      consumables: [{ clock: 87.28, eid: 1, logical_item_id: 'REPAIR_KIT', state_name: 'ACTIVATED' }],
      track_repair_events: [
        { clock: 94, vehicle_eid: 2, component_code: 34, broken_at: 92.78 },
        { clock: 96.99, vehicle_eid: 1, component_code: 34, broken_at: 92.78 },
      ],
    }
    const { deps } = makeDeps(data, { getT: () => time, sceneLifeAt: (_v, at) =>
      at >= 99 ? { lifeState: 'DESTROYED' } : null })
    provider.bytes.mockImplementation(async url => new Uint8Array([url.endsWith('track_damage.glb') ? 1 : 0]))
    jsonRoutes({ susp: null })
    const runtime = createVehicleRuntime(deps)
    runtime.buildVehicles()
    await runtime.applyGlbToggle(true)
    const [vehicle] = runtime.getVehicles()
    expect(provider.bytes).toHaveBeenCalledWith('/glb/10001/track_damage.glb', { signal: expect.any(AbortSignal) })
    await vi.waitFor(() => expect(vehicle.applyTrackDamage).toBeTruthy())
    const expectAt = (t: number, broken: boolean) => {
      time = t
      runtime.applyPose(vehicle)
      // 组件 34 = 语义右；场景镜像换算后由模型 suffix L 承担（trackDamageModel 配对表）。
      expect(vehicle.glb?.getObjectByName('chassis_track_L')).toMatchObject({
        visible: !broken, castShadow: true, receiveShadow: true,
      })
      expect(vehicle.glb?.getObjectByName('chassis_track_R')?.visible).toBe(true)
      expect(vehicle.glb?.getObjectByName('chassis_track_crash_L')).toMatchObject({
        visible: broken, castShadow: true, receiveShadow: true,
      })
      expect(vehicle.glb?.getObjectByName('chassis_track_crash_R')?.visible).toBe(false)
      expect(runtime.moduleStatesAt(vehicle, t).some(s => s.component === 'RIGHT_TRACK' && s.state === 'CRITICAL_DISABLED')).toBe(broken)
    }
    expectAt(85, false)
    expectAt(86, true)
    expectAt(87.28, false)
    expectAt(93, true)
    expectAt(96, true)
    expectAt(96.99, false)
    expect(runtime.moduleStatesAt(vehicle, time)).toContainEqual(
      expect.objectContaining({ component: 'RIGHT_TRACK', state: 'DAMAGED_DEGRADED' }),
    )
    expectAt(99, false)
    expectAt(96, true)
    expectAt(86, true)
    runtime.dispose()
  })

  function dataWithDamage() {
    const data = makeData()
    data.vehicles[0].coverage = [0, 10, 12, 100]
    return { ...data, vehicles: [{ ...data.vehicles[0], resurrection_times: [18] }], module_crew_states: [
      { clock: 1, vehicle_eid: 1, component_code: 34, component: 'right_track', state: 'critical_disabled' },
      { clock: 2, vehicle_eid: 1, component: 'ammo_rack', state: 'damaged_degraded' },
      { clock: 2, vehicle_eid: 1, component: 'commander', state: 'crew_shell_shocked' },
      { clock: 3, vehicle_eid: 1, component_code: 34, component: 'right_track', state: 'auto_repaired_to_damaged' },
      { clock: 3, vehicle_eid: 1, component: 'commander', state: 'crew_healed' },
      { clock: 4, vehicle_eid: 1, component_code: 34, component: 'right_track', state: 'full_repaired_clear' },
      { clock: 14, vehicle_eid: 1, component_code: 35, component: 'left_track', state: 'critical_disabled' },
      { clock: 1, vehicle_eid: 999, component: 'right_track', state: 'critical_disabled' },
    ] }
  }

  it('swaps only the observed side, restores after repair, and resets at gaps and respawns', async () => {
    let time = 0
    const { deps } = makeDeps(dataWithDamage(), { getT: () => time })
    provider.bytes.mockImplementation(async url => new Uint8Array([url.endsWith('track_damage.glb') ? 1 : 0]))
    jsonRoutes({ susp: null })
    const runtime = createVehicleRuntime(deps)
    runtime.buildVehicles()
    await runtime.applyGlbToggle(true)
    const [vehicle] = runtime.getVehicles()
    await vi.waitFor(() => expect(vehicle.applyTrackDamage).toBeTruthy())
    const showAt = (t: number) => { time = t; runtime.applyPose(vehicle) }
    const visible = (name: string) => vehicle.glb?.getObjectByName(name)?.visible

    showAt(2)
    expect(visible('chassis_track_L')).toBe(false)
    expect(visible('chassis_track_crash_L')).toBe(true)
    expect(visible('chassis_track_R')).toBe(true)
    expect(visible('chassis_track_crash_R')).toBe(false)
    expect(runtime.moduleStatesAt(vehicle, time).map(s => s.component)).toEqual(['AMMO_RACK', 'COMMANDER', 'RIGHT_TRACK'])
    showAt(3)
    expect(visible('chassis_track_L')).toBe(true)
    expect(visible('chassis_track_crash_L')).toBe(false)
    expect(runtime.moduleStatesAt(vehicle, time)).toEqual([
      expect.objectContaining({ component: 'AMMO_RACK', state: 'DAMAGED_DEGRADED' }),
      expect.objectContaining({ component: 'RIGHT_TRACK', state: 'DAMAGED_DEGRADED' }),
    ])
    showAt(4)
    expect(runtime.moduleStatesAt(vehicle, time).map(s => s.component)).toEqual(['AMMO_RACK'])
    showAt(13)
    expect(runtime.moduleStatesAt(vehicle, time)).toEqual([])
    showAt(15)
    expect(visible('chassis_track_crash_R')).toBe(true)
    showAt(19)
    expect(visible('chassis_track_crash_R')).toBe(false)
    showAt(2)
    expect(visible('chassis_track_crash_L')).toBe(true)
    showAt(0.5)
    expect(visible('chassis_track_crash_L')).toBe(false)
    runtime.dispose()
  })

  it('retains intact geometry when an older asset pack has no sidecar', async () => {
    const { deps } = makeDeps(dataWithDamage(), { getT: () => 2 })
    provider.bytes.mockImplementation(async url => {
      if (url.endsWith('track_damage.glb')) throw new Error('404')
      return new Uint8Array([0])
    })
    jsonRoutes({ susp: null })
    const runtime = createVehicleRuntime(deps)
    runtime.buildVehicles()
    await runtime.applyGlbToggle(true)
    const [vehicle] = runtime.getVehicles()
    expect(vehicle.glb?.getObjectByName('chassis_track_L')?.visible).toBe(true)
    expect(vehicle.glb?.getObjectByName('chassis_track_R')?.visible).toBe(true)
    expect(runtime.moduleStatesAt(vehicle, 2)).toContainEqual(expect.objectContaining({ component: 'RIGHT_TRACK', state: 'CRITICAL_DISABLED' }))
    runtime.dispose()
  })

  it('mounts the intact GLB while the optional track model is still pending', async () => {
    let resolveTrack!: (bytes: Uint8Array) => void
    const pendingTrack = new Promise<Uint8Array>(resolve => { resolveTrack = resolve })
    const { deps, scene } = makeDeps(dataWithDamage(), { getT: () => 2 })
    provider.bytes.mockImplementation(url => url.endsWith('track_damage.glb')
      ? pendingTrack
      : Promise.resolve(new Uint8Array([0])))
    jsonRoutes({ susp: null })
    const runtime = createVehicleRuntime(deps)
    runtime.buildVehicles()
    await runtime.applyGlbToggle(true)
    const [vehicle] = runtime.getVehicles()
    expect(vehicle.glb).toBeTruthy()
    expect(scene.children).toContain(vehicle.glb)
    expect(vehicle.applyTrackDamage).toBeFalsy()
    expect(vehicle.glb?.getObjectByName('chassis_track_R')?.visible).toBe(true)

    resolveTrack(new Uint8Array([1]))
    await vi.waitFor(() => expect(vehicle.applyTrackDamage).toBeTypeOf('function'))
    runtime.applyPose(vehicle)
    expect(vehicle.glb?.getObjectByName('chassis_track_L')?.visible).toBe(false)
    expect(vehicle.glb?.getObjectByName('chassis_track_crash_L')?.visible).toBe(true)
    runtime.dispose()
  })

  it('drops a late track model after the GLB instance is switched off', async () => {
    let resolveTrack!: (bytes: Uint8Array) => void
    const pendingTrack = new Promise<Uint8Array>(resolve => { resolveTrack = resolve })
    const { deps } = makeDeps(dataWithDamage(), { getT: () => 2 })
    provider.bytes.mockImplementation(url => url.endsWith('track_damage.glb')
      ? pendingTrack
      : Promise.resolve(new Uint8Array([0])))
    jsonRoutes({ susp: null })
    const runtime = createVehicleRuntime(deps)
    runtime.buildVehicles()
    await runtime.applyGlbToggle(true)
    const [vehicle] = runtime.getVehicles()
    const mounted = vehicle.glb
    await runtime.applyGlbToggle(false)
    resolveTrack(new Uint8Array([1]))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(vehicle.glb).toBeNull()
    expect(vehicle.applyTrackDamage).toBeFalsy()
    expect(mounted?.getObjectByName('chassis_track_crash_R')).toBeUndefined()
    runtime.dispose()
  })

  it('keeps later intact GLBs loading when earlier optional track models are pending', async () => {
    const pendingTracks: Array<(bytes: Uint8Array) => void> = []
    const data = makeData(6)
    data.vehicles.forEach((vehicle, index) => { vehicle.tank_id = 20001 + index })
    const withDamage = {
      ...data,
      module_crew_states: data.vehicles.map(vehicle => ({
        clock: 1, vehicle_eid: vehicle.eid, component_code: 34, component: 'right_track', state: 'critical_disabled',
      })),
    }
    const { deps } = makeDeps(withDamage, { getT: () => 2 })
    provider.bytes.mockImplementation(url => url.endsWith('track_damage.glb')
      ? new Promise<Uint8Array>(resolve => { pendingTracks.push(resolve) })
      : Promise.resolve(new Uint8Array([0])))
    jsonRoutes({ susp: null })
    const runtime = createVehicleRuntime(deps)
    runtime.buildVehicles()
    await runtime.applyGlbToggle(true)
    const vehicles = runtime.getVehicles()
    expect(vehicles.map(vehicle => vehicle.glb != null)).toEqual(vehicles.map(() => true))
    expect(vehicles.every(vehicle => !vehicle.applyTrackDamage)).toBe(true)

    for (const resolve of pendingTracks.splice(0)) resolve(new Uint8Array([1]))
    await vi.waitFor(() => {
      for (const resolve of pendingTracks.splice(0)) resolve(new Uint8Array([1]))
      expect(vehicles.every(vehicle => vehicle.applyTrackDamage)).toBe(true)
    })
    runtime.dispose()
  })

  it('times out stuck optional track models so later vehicles can load theirs', async () => {
    const data = makeData(3)
    data.vehicles.forEach((vehicle, index) => { vehicle.tank_id = 30001 + index })
    const withDamage = {
      ...data,
      module_crew_states: data.vehicles.map(vehicle => ({
        clock: 1, vehicle_eid: vehicle.eid, component_code: 34, component: 'right_track', state: 'critical_disabled',
      })),
    }
    const { deps } = makeDeps(withDamage, { getT: () => 2, trackDamageTimeoutMs: 25 })
    provider.bytes.mockImplementation((url, init) => {
      if (!url.endsWith('track_damage.glb')) return Promise.resolve(new Uint8Array([0]))
      if (url.includes('/glb/30003/')) return Promise.resolve(new Uint8Array([1]))
      return new Promise<Uint8Array>((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
      })
    })
    jsonRoutes({ susp: null })
    const runtime = createVehicleRuntime(deps)
    runtime.buildVehicles()
    await runtime.applyGlbToggle(true)
    const vehicles = runtime.getVehicles()
    expect(vehicles.every(vehicle => vehicle.glb)).toBe(true)
    await vi.waitFor(() => expect(vehicles[2].applyTrackDamage).toBeTypeOf('function'), { timeout: 2000 })
    expect(vehicles[0].applyTrackDamage).toBeFalsy()
    expect(vehicles[1].applyTrackDamage).toBeFalsy()
    runtime.dispose()
  })
})

describe('低模车体 / 最后已知位置：阵营色只来自宿主注入', () => {
  it('hull 与 last-known proxy 使用 deps.teamColor，不在 runtime 内重选阵营色', () => {
    const data = makeData(1)
    const { deps } = makeDeps(data, { teamColor: () => 0x123456 })
    const rt = createVehicleRuntime(deps)
    rt.buildVehicles()
    const v = rt.getVehicles()[0]
    expect((v.meshHull.material as THREE.MeshLambertMaterial).color.getHex()).toBe(0x123456)
    if (!v.lastKnownProxy) throw new Error('lastKnownProxy missing')
    const proxyMat = v.lastKnownProxy.material as THREE.MeshLambertMaterial
    expect(proxyMat.color.getHex()).toBe(0x123456)
    expect(proxyMat.opacity).toBe(0.35)
    rt.dispose()
  })
})

describe(':1007 悬挂数据（包内 suspension/<id>.json）', () => {
  it('suspension json 404 → 整车回落刚体（v.suspParts===null），GLB 照常挂载', async () => {
    const data = makeData()
    const { deps } = makeDeps(data)
    jsonRoutes({ susp: null })
    const rt = createVehicleRuntime(deps)
    rt.buildVehicles()
    await rt.applyGlbToggle(true)
    const v = rt.getVehicles()[0]
    expect(v.glb).toBeTruthy()
    expect(v.suspParts).toBeNull()
    rt.dispose()
  })

  it('成功 fixture → 挂载 + beltW 有限（beltW 声明序回归：不得引用未声明简写）', async () => {
    const { rt, vs } = await mountSuspension()
    const sp = vs[0].suspParts!
    expect(sp).not.toBeNull()
    expect(Number.isFinite(sp.sides.L!.beltW)).toBe(true)
    expect(sp.sides.L!.beltW).toBeGreaterThan(0)
    // 夹具的 UV 全为零，斜率不可测时应标明车型并只停滚花纹。
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/UV.*tank=10001\b/))
    expect(sp.sides.L!.tracks[0].dvPerM).toBe(0)
    expect(vs[0].def.suspReaction).toBe(5)
    rt.dispose()
  })

  it('GLB 挂载与卸载都通知宿主刷新跟随相机近端', async () => {
    const data = makeData()
    const onModelChanged = vi.fn()
    const { deps } = makeDeps(data, { onModelChanged })
    const rt = createVehicleRuntime(deps)
    rt.buildVehicles()
    jsonRoutes()
    await rt.applyGlbToggle(true)
    expect(rt.getVehicles()[0].glb).toBeTruthy()
    expect(onModelChanged).toHaveBeenCalledTimes(1)
    expect(onModelChanged).toHaveBeenCalledWith(1)
    await rt.applyGlbToggle(false)
    expect(rt.getVehicles()[0].glb).toBeNull()
    expect(onModelChanged).toHaveBeenCalledTimes(2)
    expect(onModelChanged).toHaveBeenLastCalledWith(1)
    rt.dispose()
  })
})

describe(':1040 fail-closed 与 per-vehicle clone', () => {
  it('轮数 ≠ suspension.wheels → collectSuspensionParts null（整车刚体，不挂半装配悬挂）', async () => {
    gltfMock.mode = 'mismatch'
    const { rt, vs } = await mountSuspension()
    expect(vs[0].glb).toBeTruthy()
    expect(vs[0].suspParts).toBeNull()
    rt.dispose()
  })

  it('同 tank_id 两车：履带几何逐车 clone（变形不互相串）', async () => {
    const { rt, vs } = await mountSuspension(2)
    expect(vs.length).toBe(2)
    expect(vs[0].suspParts).not.toBeNull()
    expect(vs[1].suspParts).not.toBeNull()
    const g0 = vs[0].suspParts!.sides.L!.tracks[0].parts[0].mesh.geometry
    const g1 = vs[1].suspParts!.sides.L!.tracks[0].parts[0].mesh.geometry
    expect(g0).not.toBe(g1)
    rt.dispose()
  })
})

async function mountWithClock() {
  const data = makeData()
  let t = 0
  const { deps, scene } = makeDeps(data, { getT: () => t })
  const rt = createVehicleRuntime(deps)
  rt.buildVehicles()
  jsonRoutes()
  await rt.applyGlbToggle(true)
  const v = rt.getVehicles()[0]
  return { rt, v, deps, scene, setT: (x: number) => { t = x } }
}

describe(':1020 每帧解算 + seek 吸附（真实实现）', () => {
  it('两帧匀速 → 自转逐帧积累（侧位移积分）；markSeekSnap 后跳变只吸附不积累', async () => {
    const { rt, v, setT } = await mountWithClock()
    const w = v.suspParts!.sides.L!.wheels[0]
    rt.frameTiming(0.1, false)
    rt.applyPose(v)
    const spin0 = w.spin
    setT(0.1); rt.frameTiming(0.1, false); rt.applyPose(v)
    const spin1 = w.spin
    expect(Math.abs(spin1 - spin0)).toBeGreaterThan(0)
    setT(0.2); rt.frameTiming(0.1, false); rt.applyPose(v)
    const spin2 = w.spin
    expect(Math.abs(spin2 - spin1)).toBeGreaterThan(0)
    setT(5); rt.markSeekSnap()
    rt.applyPose(v)
    expect(w.spin).toBe(spin2)
    rt.clearSnap()
    setT(5.1); rt.frameTiming(0.1, false); rt.applyPose(v)
    expect(Math.abs(w.spin - spin2)).toBeGreaterThan(0)
    rt.dispose()
  })
})

describe(':1035 关闭 GLB / 会话结束', () => {
  it('applyGlbToggle(false)：先释放悬挂 disposables 再清引用；GLB 摘出场景', async () => {
    const { rt, vs, scene } = await mountSuspension()
    const v = vs[0]
    const mounted = v.glb
    const suspension = v.suspParts!
    expect(suspension.disposables.length).toBeGreaterThan(0)
    const spies = suspension.disposables.map((g) => {
      const dispose = g.dispose.bind(g)
      return vi.spyOn(g, 'dispose').mockImplementationOnce(() => {
        expect(v.suspParts).toBe(suspension)
        dispose()
      })
    })
    expect(scene.children).toContain(mounted)
    await rt.applyGlbToggle(false)
    for (const spy of spies) expect(spy).toHaveBeenCalledOnce()
    expect(v.glb).toBeNull()
    expect(v.glbParts).toBeNull()
    expect(v.suspParts).toBeNull()
    expect(scene.children).not.toContain(mounted)
    rt.dispose()
  })
})

describe(':984 恒等姿态 + :1222 记录位姿带负号', () => {
  it('GLB 根四元数 = poseFromYPR(−yaw, pitch, −roll)（非零 yaw/pitch/roll + 随时间变化）；__hullGroup 恒归单位', async () => {
    const data = makeData()
    data.vehicles[0].hull_yaw = ramp(0.2, 0.01)
    data.vehicles[0].hull_pitch = ramp(-0.05, 0.001)
    data.vehicles[0].hull_roll = ramp(0.05, -0.0005)
    let t = 2
    const { deps } = makeDeps(data, { getT: () => t })
    const rt = createVehicleRuntime(deps)
    rt.buildVehicles()
    jsonRoutes()
    await rt.applyGlbToggle(true)
    const v = rt.getVehicles()[0]
    for (const [time, sample] of [[2, 20], [3, 30]] as const) {
      t = time
      rt.applyPose(v)
      const yaw = 0.2 + 0.01 * sample
      const pitch = -0.05 + 0.001 * sample
      const roll = 0.05 - 0.0005 * sample
      const expected = poseFromYPR(-yaw, pitch, -roll, new THREE.Quaternion())
      expect(v.glb!.quaternion.angleTo(expected)).toBeLessThan(1e-6)
      expect(v.glb!.quaternion.angleTo(poseFromYPR(-yaw, pitch, roll, new THREE.Quaternion()))).toBeGreaterThan(1e-3)
      const hg = v.glbParts!.hullGroup!
      expect(hg.quaternion.x).toBe(0); expect(hg.quaternion.y).toBe(0)
      expect(hg.quaternion.z).toBe(0); expect(hg.quaternion.w).toBe(1)
      expect(hg.position.x).toBe(0); expect(hg.position.y).toBe(0); expect(hg.position.z).toBe(0)
      expect(v.group.rotation.order).toBe('YXZ')
      expect(v.group.rotation.y).toBeCloseTo(-yaw, 10)
      expect(v.group.rotation.x).toBeCloseTo(pitch, 10)
      expect(v.group.rotation.z).toBeCloseTo(-roll, 10)
    }
    rt.dispose()
  })
})

describe(':1055/:1065/:1375 履带花纹与形变纯函数', () => {
  it(':1055 writeUvOffsetV 只取模偏移（整带同相）：V = base + phase，不逐顶点折叠', () => {
    const uvBase = [0, 2.85, 0.5, 2.85, 1.0, 2.85]
    const uv = new Float32Array(uvBase)
    const phase = writeUvOffsetV(uv, uvBase, 0.15)
    expect(phase).toBeCloseTo(0.15)
    expect(Array.from(uv)).toEqual([0, 3.0, 0.5, 3.0, 1.0, 3.0])
    const uv2 = new Float32Array(uvBase)
    expect(writeUvOffsetV(uv2, uvBase, 1.15)).toBeCloseTo(0.15)
    expect(uv2[1]).toBeCloseTo(3.0)
  })

  it(':1065 measureBeltUvSlope 取网格实测斜率；chainBottomRunDir 给底段走向符号', () => {
    const samples: Array<[number, number]> = []
    for (let s = 0; s <= 5; s += 0.1) samples.push([s, 0.5 * s])
    const fit = measureBeltUvSlope(samples)
    expect(fit.ok).toBe(true)
    expect(fit.slope).toBeCloseTo(0.5, 1)
    const chain: Array<[number, number]> = [[-3, 0], [-1, 0], [1, 0], [3, 1]]
    expect(chainBottomRunDir(chain)).toBe(1)
    const flipped: Array<[number, number]> = [[3, 0], [1, 0], [-1, 0], [-3, 1]]
    expect(chainBottomRunDir(flipped)).toBe(-1)
  })

  it(':1375 链形变下发按解算链逐点比较：等幅不同分布 → 变化；相等链 → 跳过', () => {
    const a = new Float64Array([0, 0.1, 0, 0])
    const b = new Float64Array([0.1, 0, 0, 0])
    const same = new Float64Array([0, 0.1, 0, 0])
    expect(chainChanged(a, b)).toBe(true)
    expect(chainChanged(a, same)).toBe(false)
    expect(chainChanged(null, a)).toBe(true)
    expect(chainDrift(a, b)).toBeCloseTo(0.1)
    expect(chainDrift(a, same)).toBe(0)
    expect(chainDrift(a, new Float64Array([0.1]))).toBe(Infinity)
  })
})

describe(':1166/:1213/:1201 位姿采样纯函数（零分配 / 缺列 / AoI 覆盖）', () => {
  const grid = { tStart: 0, samples: 101 }
  const def = {
    eid: 1, account_id: 1, coverage: [0, 100],
    pos: posColumn(), hull_yaw: col(1), hull_pitch: col(0.05), hull_roll: undefined,
    turret_yaw: col(2), gun_pitch: col(0),
  }

  it(':1201 旧产物缺 hull_roll 列 → roll 落 0（不拿 pitch 顶替）', () => {
    const out = sampleVehiclePoseGame(def as never, grid, 3)
    expect(out.roll).toBe(0)
    expect(out.pitch).toBeCloseTo(0.05)
  })

  it(':1166 poseFromYPR 支持 out 参数（模块级 scratch 零分配）', () => {
    const out = new THREE.Quaternion()
    const base = poseFromYPR(0, 0, 0, out)
    expect(base).toBe(out)
    const yawed = poseFromYPR(0.5, 0, 0, new THREE.Quaternion())
    expect(yawed.angleTo(base)).toBeCloseTo(0.5, 9)
    const rolled = poseFromYPR(0, 0, 0.1, new THREE.Quaternion())
    expect(rolled.angleTo(base)).toBeCloseTo(0.1, 9)
    const q2 = poseFromYPR(0.5, 0.2, 0.1, out)
    expect(q2).toBe(out)
    const q3 = poseFromYPR(0.5, 0.2, 0.1, new THREE.Quaternion())
    expect(q2.angleTo(q3)).toBeLessThan(1e-7)
  })

  it(':1213 visByEid 覆盖段优先于 coverage：段外钳位到段末（不跨隐藏段插值）', () => {
    const clamped = sampleVehiclePoseGame(def as never, grid, 5.5, undefined, [0, 5, 6, 100])
    expect(clamped.z).toBeCloseTo(10, 6)
    const full = sampleVehiclePoseGame(def as never, grid, 5.5)
    expect(full.z).toBeCloseTo(11, 6)
    void sampleVehiclePoseGame
  })
})
