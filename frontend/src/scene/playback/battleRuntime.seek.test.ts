import * as THREE from 'three'
import { createSceneCheckpoints } from './sceneCheckpoints.js'
import * as muzzleModule from './authoredMuzzle.js'
import { describe, expect, it, vi } from 'vitest'
import { createBattleRuntime } from './battleRuntime.js'
import type { BattleRuntimeData, BattleRuntimeDeps } from './battleRuntime.js'
import { installTransport } from './transport.js'
import type { PlaybackHost } from './sceneHost.js'
import type { TransientVehicle } from './transientFeedback3d.js'

const HP: Array<[number, number]> = [
  [0, 100],
  [5, 80],
  [9, 80],
  [12, 60],
  [25, 60],
  [28, 30],
]
const DATA = {
  shots: [10, 20, 30].map(t_fire => ({ t_fire, shooter_eid: 7, from: [0, 1, 0], to: [50, 1, 50] })),
  vehicles: [{ eid: 7, team: 1, hp: HP }],
  meta: { friendly_team: 1 },
  kills: [{ t: 28 }],
} as unknown as BattleRuntimeData

function makeDeps() {
  const spawnDamage = vi.fn()
  const vehicle = {
    def: { eid: 7, max_hp: 100, hp: HP },
    group: { visible: true, position: { x: 0, y: 0, z: 0 }, rotation: { y: 0 } },
  } as unknown as TransientVehicle & Record<string, unknown>
  const deps: BattleRuntimeDeps = {
    getData: () => DATA,
    getT: () => 0,
    getScene: () => null,
    getCamera: () => ({} as never),
    getViewportHeight: () => 800,
    debug: false,
    getVehicles: () => [vehicle] as never,
    vehicles: {
      poseGlbRig: () => {},
      posAt: (_v, _t, out) => out,
      vehicleByEid: (eid) => (eid === 7 ? (vehicle as never) : undefined),
    },
    sceneLifeAt: () => null,
    colorUnknown: 0xffffff,
    tracerFriendly: 0x88ccff,
    tracerEnemy: 0xff8866,
    invalidate: () => {},
    deathTimesOf: () => [28],
    qualityFx: () => ({ capacity: 64 }) as never,
    getLabelOverlay: () => ({ spawnDamage, clearDamages: () => {} }),
    invalidateLabels: () => {},
  }
  return { deps, spawnDamage }
}

function mountTransport(shots = DATA.shots) {
  const { deps, spawnDamage } = makeDeps()
  const data = { ...DATA, shots }
  deps.getData = () => data
  deps.playing = () => false
  const battle = createBattleRuntime(deps)
  battle.transients.rebuildSources()
  const host = {
    DATA: data, START: 0, END: 35, T: 0, store: {},
    mapWorld: { destruct: () => null }, restoreWorld: vi.fn(),
    battle, vehicles: { getVehicles: () => [], markSeekSnap: () => {}, clearSnap: () => {} },
    labels: { rebuildFeed: () => {}, resetScore: () => {}, publishLabels: () => {}, updateRoster: () => {} },
    cameraRuntime: { recorderModeUnknown: () => false, recorderViewAvailable: () => false },
    requestWaterReflectionRefresh: () => {}, invalidate: () => {},
    tick: () => { battle.advanceShotsTo(host.T); battle.flushMuzzles(); battle.updateTracers(); battle.transients.advanceTo(host.T) },
  }
  deps.getT = () => host.T
  const ready = () => host as unknown as PlaybackHost
  const transport = installTransport(ready(), ready)
  function advanceTo(time: number) {
    host.T = time
    host.tick()
  }
  return { battle, spawnDamage, seekTo: transport.seekTo, advanceTo, host }
}

it('stages only a coherent target for the map and HUD during rapid scrubbing', () => {
  const { seekTo, host, battle } = mountTransport()
  const score = vi.spyOn(host.labels, 'resetScore')
  const feed = vi.spyOn(host.labels, 'rebuildFeed')
  for (const time of [29, 7, 12, 28, NaN]) seekTo(time)
  expect(host.restoreWorld).toHaveBeenCalledTimes(4)
  const frames = host.restoreWorld.mock.calls.map(([frame]) => frame)
  expect(frames.map(f => [f.time, f.shotPtr, f.kills, f.damage, f.bursts])).toEqual([
    [29, 2, 1, 3, 1], [7, 0, 0, 1, 0], [12, 1, 0, 2, 0], [28, 2, 1, 3, 1],
  ])
  expect(score.mock.calls).toEqual(frames.map(frame => [frame]))
  expect(feed.mock.calls).toEqual(frames.map(frame => [frame.kills]))
  expect(host.T).toBe(28)
  battle.dispose()
})

describe('battleRuntime seek 游标语义（行为测试，接替 seekPointer 源码文本守卫）', () => {
  it('seek 编排（clearEffects → resetShotsTo → transients.rewind）后不补播历史：壁钟反馈清空', () => {
    const { battle: handle, spawnDamage, seekTo, advanceTo } = mountTransport()

    advanceTo(9)
    expect(spawnDamage).toHaveBeenCalledTimes(1)
    expect(handle.transients.hasActive()).toBe(true)

    seekTo(25)
    expect(handle.tracerCount()).toBe(0)

    expect(handle.transients.hasActive()).toBe(false)
    expect(handle.transients.ghostOf(7)).toBeUndefined()
    expect(handle.transients.hasFlash(7)).toBe(false)

    spawnDamage.mockClear()
    advanceTo(30)
    expect(spawnDamage).toHaveBeenCalledTimes(1)
    expect(spawnDamage.mock.calls[0][1]).toBe(30)
  })

  it('seek 之后的新事件仍然触发（游标重定 ≠ 永久丢弃）', () => {
    const { battle: handle, spawnDamage, seekTo, advanceTo } = mountTransport()

    seekTo(25)
    expect(handle.tracerCount()).toBe(0)

    advanceTo(30)
    expect(spawnDamage).toHaveBeenCalledTimes(1)
    expect(handle.fxStats()?.bursts).toBe(1)
    expect(handle.tracerCount()).toBe(1)
    advanceTo(30)
    expect(spawnDamage).toHaveBeenCalledTimes(1)
    expect(handle.fxStats()?.bursts).toBe(1)
    expect(handle.tracerCount()).toBe(1)
  })
})

it('restores in-flight ricochets and fading trails without repeating historical feedback', () => {
  const shot = { ...DATA.shots[0], via: [[3, 4, 5] as [number, number, number]], leg_secs: [0.25, 0.75], target_eid: 8, hit_flags: 8, is_author: true }
  const { battle, seekTo, advanceTo } = mountTransport([shot])
  const fx = battle.ensureBattleFx()
  const muzzle = vi.spyOn(fx, 'spawnMuzzle')
  const impact = vi.spyOn(fx, 'spawnImpact')
  seekTo(10.25)
  expect(battle.tracerCount()).toBe(1)
  expect(battle.isActive()).toBe(false)
  expect(battle.trajLineCount()).toBe(2)
  advanceTo(10.4)
  expect(impact).not.toHaveBeenCalled()
  seekTo(11)
  expect(battle.tracerCount()).toBe(0)
  expect(battle.trajLineCount()).toBe(2)
  seekTo(14.75)
  expect(battle.trajLineCount()).toBe(2)
  seekTo(15)
  expect(battle.trajLineCount()).toBe(0)
  seekTo(10.1)
  advanceTo(10.25)
  advanceTo(10.25)
  expect(impact).toHaveBeenCalledTimes(1)
  expect(muzzle).not.toHaveBeenCalled()
  seekTo(9)
  advanceTo(10)
  expect(muzzle).toHaveBeenCalledTimes(1)
  battle.dispose()
})

it('restores only live authored muzzle particles with the original shot id and absolute age', () => {
  const { deps } = makeDeps()
  const vehicle = deps.vehicles.vehicleByEid(7)!
  const root = new THREE.Group()
  const gun = new THREE.Group()
  root.add(gun)
  Object.assign(vehicle, { glb: root, gunEffect: 'flash.glb', muzzlePoint: [0, 1, 0],
    glbParts: { gunNodes: [gun], poseG: new THREE.Matrix4() } })
  const create = muzzleModule.createAuthoredMuzzle
  const spawn = vi.fn(() => true)
  const spy = vi.spyOn(muzzleModule, 'createAuthoredMuzzle').mockImplementationOnce((...args) => ({
    ...create(...args), maxDuration: () => 2, canSpawn: (_, start, time) => time >= start && time < start + 1, spawn,
  }))
  const battle = createBattleRuntime(deps)
  try {
    deps.getT = () => 20.25
    battle.resetShotsTo(2)
    battle.restoreMuzzles()
    expect(spawn).toHaveBeenCalledWith('flash.glb', 1, 20, 20.25,
      expect.any(THREE.Vector3), expect.any(THREE.Vector3), expect.any(THREE.Vector3))
    deps.getT = () => 21
    battle.restoreMuzzles()
    expect(spawn).toHaveBeenCalledTimes(1)
  } finally {
    battle.dispose()
    spy.mockRestore()
  }
})

it.each([true, false])('keeps the fire-time muzzle cutoff when shooter visibility changes (%s)', visibleAtFire => {
  const { deps } = makeDeps()
  const shot = { ...DATA.shots[0], flight_secs: 1, to: [0, 1, 20] as [number, number, number] }
  const data = { ...DATA, shots: [shot] }
  deps.getData = () => data
  const vehicle = deps.vehicles.vehicleByEid(7)!
  const root = new THREE.Group()
  const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 4), new THREE.MeshBasicMaterial())
  barrel.position.set(0, 1, 2)
  root.add(barrel)
  Object.assign(vehicle, { group: new THREE.Group(), glb: root, glbParts: { gunNodes: [barrel] } })
  deps.muzzleVisibleAt = (_, time) => time < 10.25 ? visibleAtFire : !visibleAtFire
  deps.vehicles.poseGlbRig = (_vehicle, time) => { root.position.z = (time - 10) * 2 }
  const battle = createBattleRuntime(deps)
  const trail = vi.spyOn(battle.ensureBattleFx(), 'setTrail')
  const sample = (time: number, restore = false) => {
    deps.getT = () => time
    root.visible = vehicle.group.visible = deps.muzzleVisibleAt!(vehicle, time)
    deps.vehicles.poseGlbRig(vehicle, time, vehicle.group.position)
    if (restore) {
      battle.clearEffects()
      battle.resetShotsTo(1)
      const frame = createSceneCheckpoints()({ ...data, periods: [], kills: [], damage: [], bursts: [], destruction: [] }, time)
      battle.restoreShots(frame.shots)
    }
    battle.advanceShotsTo(time)
    battle.flushMuzzles()
    battle.updateTracers()
    return trail.mock.calls.at(-1)?.[1].z
  }
  sample(10)
  const continuous = sample(10.5)
  expect(continuous).toBe(visibleAtFire ? 4 : 0)
  expect(sample(10.5, true)).toBe(continuous)
  expect(root.position.z).toBe(1)
  expect(root.visible).toBe(!visibleAtFire)
  battle.dispose()
  barrel.geometry.dispose()
  barrel.material.dispose()
})
