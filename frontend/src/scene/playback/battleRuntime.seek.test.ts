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

function mountTransport() {
  const { deps, spawnDamage } = makeDeps()
  const battle = createBattleRuntime(deps)
  battle.transients.rebuildSources()
  const host = {
    DATA, START: 0, END: 35, T: 0, store: {},
    battle, vehicles: { getVehicles: () => [], markSeekSnap: () => {}, clearSnap: () => {} },
    labels: { rebuildFeed: () => {}, resetScore: () => {}, publishLabels: () => {}, updateRoster: () => {} },
    cameraRuntime: { recorderModeUnknown: () => false, recorderViewAvailable: () => false },
    requestWaterReflectionRefresh: () => {}, invalidate: () => {},
    tick: () => { battle.advanceShotsTo(host.T); battle.transients.advanceTo(host.T) },
  }
  deps.getT = () => host.T
  const ready = () => host as unknown as PlaybackHost
  const transport = installTransport(ready(), ready)
  function advanceTo(time: number) {
    host.T = time
    host.tick()
  }
  return { battle, spawnDamage, seekTo: transport.seekTo, advanceTo }
}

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
