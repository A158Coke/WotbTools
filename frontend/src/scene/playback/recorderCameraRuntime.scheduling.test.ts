import { expect, it, vi } from 'vitest'
import { Group, PerspectiveCamera, Vector3 } from 'three'
import { createRecorderCamera } from './recorderCameraRuntime.ts'
import { BASE_FOV_DEG } from './cameraRig.ts'

vi.mock('../replaySource.js', () => ({
  loadRecorderCameraFromFile: async () => ({
    author_eid: 7, aim: { t: [0], yaw: [0], pitch: [0], ray_x: [0], ray_y: [0], ray_z: [80] },
    mode: { t: [0, 1, 2, 3], raw: [1, 0, 1, 0] }, zoom: { t: [], raw: [] }, bloom: { t: [], raw: [] },
    client_options: { backward_zoom: false },
  }),
}))

it('暂停的相机入场混合及退出 FOV 恢复只在各自完成帧补绘倒影', async () => {
  const camera = new PerspectiveCamera(30, 1.5, 0.5, 4000)
  const controls = { target: new Vector3() }
  const refresh = vi.fn(), invalidate = vi.fn()
  const deps = {
    store: {}, getCamera: () => camera, getControls: () => controls,
    getData: () => ({ meta: { author_eid: 7 } }), getT: () => 0,
    destroyed: () => false, sessionEpoch: () => 1, writeHud: vi.fn(),
    vehicles: { vehicleByEid: () => ({ def: { eid: 7 } }), posAt: (_v: unknown, _t: number, out: Vector3) => out.set(4, 2, 8) },
    armorHighlightPref: () => false, deathAt: () => false, deathTimesOf: () => [],
    terrainHeightForCameraClamp: () => null, invalidate, requestWaterReflectionRefresh: refresh,
  }
  const runtime = createRecorderCamera(deps as never, {
    setCam: vi.fn(), prewarmArmorHighlight: vi.fn(), releaseArmorHighlight: vi.fn(), clearance: 1, hiddenLayer: 2,
  })
  runtime.loadRecorderCamera({ file: {} }, 1)
  await Promise.resolve()
  runtime.enterRecorderView()
  runtime.driveRecorderCamera(0.1)
  expect(refresh).not.toHaveBeenCalled()
  invalidate.mockClear()
  runtime.driveRecorderCamera(0.15)
  expect(runtime.cameraBlend()).toBeNull()
  expect(invalidate).toHaveBeenCalled()
  expect(refresh).toHaveBeenCalledTimes(1)
  runtime.driveRecorderCamera(0.1)
  expect(refresh).toHaveBeenCalledTimes(1)

  camera.fov = 20
  runtime.leaveRecorderView()
  runtime.stepFovRestore(0.1)
  expect(refresh).toHaveBeenCalledTimes(1)
  invalidate.mockClear()
  runtime.stepFovRestore(0.15)
  expect(runtime.fovRestore()).toBeNull()
  expect(camera.fov).toBeCloseTo(BASE_FOV_DEG)
  expect(invalidate).toHaveBeenCalled()
  expect(refresh).toHaveBeenCalledTimes(2)
})

it('opens and closes sniper view through a recorded timeline, refreshing reflections and releasing armor targets', async () => {
  const camera = new PerspectiveCamera(30, 1.5, 0.5, 4000)
  const author = { def: { eid: 7 }, group: new Group(), glb: new Group(), gunPivot: new Group() }
  const controls = { target: new Vector3() }
  const reloadReflection = vi.fn(), releaseArmor = vi.fn(), prewarmArmor = vi.fn()
  let time = 0
  const deps = {
    store: {}, getCamera: () => camera, getControls: () => controls, getRenderer: () => null,
    getData: () => ({ meta: { author_eid: 7 } }), getT: () => time,
    destroyed: () => false, sessionEpoch: () => 1, writeHud: vi.fn(),
    vehicles: {
      vehicleByEid: () => author,
      posAt: (_vehicle: unknown, _time: number, out: Vector3) => out.set(4, 2, 8),
      glbGunWorld: () => false,
    },
    armorHighlightPref: () => true, deathAt: () => false, deathTimesOf: () => [],
    terrainHeightForCameraClamp: () => null, syncContactShadow: vi.fn(),
    invalidate: vi.fn(), requestWaterReflectionRefresh: reloadReflection,
  }
  const runtime = createRecorderCamera(deps as never, {
    setCam: vi.fn(), clearance: 1, hiddenLayer: 2,
    prewarmArmorHighlight: prewarmArmor, releaseArmorHighlight: releaseArmor,
  })
  runtime.loadRecorderCamera({ file: {} }, 1)
  await Promise.resolve()
  runtime.enterRecorderView()
  runtime.driveRecorderCamera(0.3)
  reloadReflection.mockClear()

  time = 1
  runtime.driveRecorderCamera(0)
  expect(runtime.scopedHiddenEid()).toBe(7)
  expect(author.group.layers.isEnabled(2)).toBe(true)
  expect(author.glb.layers.isEnabled(2)).toBe(true)
  expect(reloadReflection).toHaveBeenCalledOnce()
  expect(prewarmArmor).toHaveBeenCalledExactlyOnceWith(camera)
  expect(releaseArmor).not.toHaveBeenCalled()

  time = 2
  runtime.driveRecorderCamera(0)
  expect(runtime.scopedHiddenEid()).toBe(0)
  expect(author.group.layers.isEnabled(0)).toBe(true)
  expect(author.glb.layers.isEnabled(0)).toBe(true)
  expect(reloadReflection).toHaveBeenCalledTimes(2)
  expect(releaseArmor).toHaveBeenCalledOnce()
  runtime.driveRecorderCamera(0)
  expect(releaseArmor).toHaveBeenCalledOnce()

  time = 3
  runtime.driveRecorderCamera(0)
  expect(runtime.scopedHiddenEid()).toBe(7)
  expect(prewarmArmor).toHaveBeenCalledTimes(2)
  runtime.leaveRecorderView()
  expect(runtime.scopedHiddenEid()).toBe(0)
  expect(author.glb.layers.isEnabled(0)).toBe(true)
  expect(releaseArmor).toHaveBeenCalledTimes(2)
})
