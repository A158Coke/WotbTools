// @vitest-environment happy-dom
import * as THREE from 'three'
import { afterEach, expect, it, vi } from 'vitest'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { assetProvider, fetchTankData } from '../agentData.js'
import { createDataLoader, type DataLoaderDeps } from './dataLoader.js'
import { createModelLifecycle, type ModelLifecycleDeps } from './modelLifecycle.js'
import { registerTextureDependency, markSharedResource } from '../materialDispose.js'
import { createShooterModelFactory, type ShooterModelFactoryDeps } from './shotReplay.js'
import { bindTankShotCheck } from '../tankViewer/tankLoop.js'
import type { TankHost } from '../tankViewer/sceneHost.js'

vi.mock('../agentData.js', () => ({
  fetchTankData: vi.fn(),
  assetProvider: { url: (path: string) => 'https://example.invalid/' + path, bytes: vi.fn() },
}))

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { resolve, reject, promise }
}
const generation = () => {
  let n = 0
  return { get: () => n, bump: () => ++n }
}
const nop = () => {}
afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
  delete window.__DBG__
})

it.each(['resolve', 'reject'] as const)('superseded tank JSON cannot %s over a new selection', async result => {
  document.body.innerHTML = '<button id="shooter-select"></button><button id="target-select"></button>' +
    '<div id="tank-selection-status"></div><div id="tank-name"></div><div id="tank-tier"></div>' +
    '<div id="tank-type"></div><div id="tank-nation"></div><div id="info-panel"></div>'
  const previous = deferred<Awaited<ReturnType<typeof fetchTankData>>>()
  const next = { tank_id: 257, configs: [{ id: 0 }], name: 'SU-85', visual_model_url: '/glb/257/model.glb' }
  vi.mocked(fetchTankData).mockReturnValueOnce(previous.promise).mockResolvedValueOnce(next)
  const reportLoad = vi.fn(), loadModels = vi.fn(), setTankData = vi.fn()
  const loader = createDataLoader({
    ml: { cancelModels: nop, loadModels },
    jcRef: () => ({ bumpPenSeq: nop, clearLastClickNdc: nop }),
    tcRef: () => ({ tidyTrajectory: nop }),
    cvsRef: () => ({ resolveArmorStateDecl: nop }),
    targetLoadGen: generation(), loadGen: generation(),
    isDestroyed: () => false, isContextLost: () => false, setUrlApplied: nop,
    getTankData: () => next, setTankData, getUpgradeOptions: () => ({}),
    reportLoad, errorMessage: String, loadFailed: String, QP: new URLSearchParams(),
  } as unknown as DataLoaderDeps)
  loader.markInitDone()
  loader.selectTank('target', 1)
  const signal = vi.mocked(fetchTankData).mock.calls.at(-1)![2]!
  loader.selectTank('target', 257)
  expect(signal.aborted).toBe(true)
  await vi.waitFor(() => expect(loadModels).toHaveBeenCalledOnce())
  if (result === 'reject') previous.reject(new Error('stale'))
  else previous.resolve({ tank_id: 1, visual_model_url: '/glb/1/model.glb' })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(setTankData).toHaveBeenCalledExactlyOnceWith(next)
  expect(loader.getCurrentTargetId()).toBe(257)
  expect(document.getElementById('tank-name')?.textContent).toBe(next.name)
  expect(reportLoad).not.toHaveBeenCalledWith(expect.objectContaining({ state: 'error' }))
})

it('releases the shared skin and effect resources of one detached layer without touching process textures', () => {
  const ml = createModelLifecycle({} as ModelLifecycleDeps)
  const root = new THREE.Group()
  const effect = new THREE.Texture(), atlas = new THREE.Texture()
  const retained = markSharedResource(new THREE.Texture())
  const material = new THREE.ShaderMaterial({ uniforms: { uEffect: { value: effect }, uShared: { value: retained } } })
  const geometry = new THREE.BoxGeometry()
  const skeleton = new THREE.Skeleton([new THREE.Bone()])
  skeleton.computeBoneTexture()
  registerTextureDependency(root, atlas)
  for (let i = 0; i < 2; i++) {
    const mesh = new THREE.SkinnedMesh(geometry, material)
    mesh.bind(skeleton)
    root.add(mesh)
  }
  const disposed = [geometry, skeleton, skeleton.boneTexture!, material, effect, atlas].map(item => vi.spyOn(item, 'dispose'))
  const keep = vi.spyOn(retained, 'dispose')
  ml.disposeDetachedModel(root)
  for (const drop of disposed) expect(drop).toHaveBeenCalledTimes(1)
  expect(keep).not.toHaveBeenCalled()
})

async function mountedViewer() {
  const scene = new THREE.Scene(), fxScene = new THREE.Scene()
  const visual = new THREE.Group(), collision = new THREE.Group()
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  const plate = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  plate.name = 'turret_01_armor_2'
  const indexedDisposed = vi.spyOn(plate.geometry, 'dispose')
  const visualDisposed = vi.spyOn(mesh.geometry, 'dispose')
  collision.add(plate)
  visual.add(mesh)
  const tank = { tank_id: 1, model_url: 'collision.glb', visual_model_url: 'model.glb', armor_model: {} }
  let thickness = 15
  const reportLoad = vi.fn(), complete = vi.fn(), applyConfig = vi.fn()
  vi.mocked(assetProvider.bytes).mockResolvedValue(new Uint8Array(2))
  vi.spyOn(GLTFLoader.prototype, 'parseAsync')
    .mockResolvedValueOnce({ scene: collision } as GLTF)
    .mockResolvedValueOnce({ scene: visual } as GLTF)
  const ml = createModelLifecycle({
    rig: { invalidatePrefixCache: nop, reset: nop, collectConfigNodes: nop, alignArmorModules: nop },
    modelProgress: { reset: nop, expect: nop, complete, snapshot: () => ({ done: complete.mock.calls.length, total: 2 }) },
    loadGen: generation(), getTankData: () => tank, getCurrentConfigIdx: () => 0, applyConfig,
    getCurrentConfig: () => ({ turret_spaced: [2] }), getPlateThickness: () => thickness,
    isDestroyed: () => false, isContextLost: () => false, getScene: () => scene, getFxScene: () => fxScene,
    getControls: () => null, getQP: () => new URLSearchParams('debug=1'), textureAnisotropy: () => 1,
    applyArmorStateToModel: nop, applyUrlOptionsOnce: nop, clearTrajectory: nop, clearHeBlast: nop,
    disposePenetrationResources: nop, releaseModuleMaterialCaches: nop, clearHighlight: nop, reportLoad,
    errorMessage: String, loadFailed: (_phase: string, message: string) => message,
  } as unknown as ModelLifecycleDeps)
  ml.loadModels()
  await vi.waitFor(() => expect(reportLoad).toHaveBeenCalledWith({ state: 'ready', progress: 1 }))
  expect(applyConfig).toHaveBeenCalledTimes(2)
  expect(mesh.castShadow && mesh.receiveShadow).toBe(true)
  expect(plate.userData.armorSection).toBe('spaced')
  // useFaceNormals replaces and releases the indexed source during load.
  // Observe the mounted geometry independently of that conversion.
  expect(indexedDisposed).toHaveBeenCalledOnce()
  const plateDisposed = vi.spyOn(plate.geometry, 'dispose')
  ml.setArmorModelResolver(() => collision)
  ml.retagSpacedSections()
  thickness = 23
  ml.refreshConfigArmorThickness()
  expect(plate.userData.armorThickness).toBe(23)
  expect(window.__dbgGroup?.parent).toBe(scene)
  const debugMesh = window.__dbgGroup!.children.find(node => node instanceof THREE.Mesh) as THREE.Mesh
  const debugDisposed = vi.spyOn(debugMesh.geometry, 'dispose')
  const shooter = new THREE.Group()
  const gun = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  const turret = new THREE.Group()
  gun.name = 'gun_01'
  turret.name = 'turret_01'
  shooter.add(turret, gun)
  const shooterDisposed = vi.spyOn(gun.geometry, 'dispose')
  vi.spyOn(GLTFLoader.prototype, 'load').mockImplementationOnce((_url, load) => load({ scene: shooter } as GLTF))
  const load = createShooterModelFactory({
    ml, currentShot: () => true, isShooterLoading: () => false,
    getCurrentShooterId: () => 1, getSelectedShell: () => ({}),
    getShooterData: () => ({ ...tank, configs: [{ id: 0, turret_node: 1, gun_node: 1 }],
      model_origins: { track: [0, 0, 0], turret: [0, 0, 0] } }),
  } as unknown as ShooterModelFactoryDeps)
  const loaded = await load(1, { configIndex: 0 })
  expect(loaded?.sModel).toBe(shooter)
  window.__shooterModel = shooter
  expect(shooter.parent).toBe(scene)
  return { scene, ml, shooter, debug: window.__dbgGroup, released: [debugDisposed, visualDisposed, plateDisposed, shooterDisposed] }
}

it('each viewer releases its own debug and shooter objects after the next viewer replaces global handles', async () => {
  const first = await mountedViewer()
  const second = await mountedViewer()
  expect(first.debug).not.toBe(second.debug)
  first.ml.clearModels()
  first.ml.clearModels()
  expect(first.scene.children).toHaveLength(0)
  for (const disposed of first.released) expect(disposed).toHaveBeenCalledOnce()
  expect(window.__dbgGroup).toBe(second.debug)
  expect(window.__shooterModel).toBe(second.shooter)
  expect(second.debug?.parent).toBe(second.scene)
  expect(second.shooter.parent).toBe(second.scene)
  for (const disposed of second.released) expect(disposed).not.toHaveBeenCalled()
  second.ml.clearModels()
  expect(second.scene.children).toHaveLength(0)
  for (const disposed of second.released) expect(disposed).toHaveBeenCalledOnce()
  expect(window.__shooterModel).toBeNull()
  expect(window.__dbgGroup).toBeNull()
  delete window.__LOAD__
})

it('destroy aborts the viewer requests and disposes both mounted and late-decoded resources', async () => {
  const scene = new THREE.Scene(), fxScene = new THREE.Scene()
  const pending = deferred<GLTF>()
  const failed = deferred<GLTF>()
  vi.mocked(assetProvider.bytes).mockResolvedValue(new Uint8Array(2))
  const parse = vi.spyOn(GLTFLoader.prototype, 'parseAsync').mockReturnValueOnce(pending.promise)
    .mockReturnValueOnce(failed.promise)
  const reportLoad = vi.fn()
  const ml = createModelLifecycle({
    rig: { invalidatePrefixCache: nop, reset: nop }, modelProgress: { reset: nop, expect: nop },
    loadGen: generation(), getTankData: () => ({ model_url: 'collision.glb', visual_model_url: 'model.glb' }),
    isDestroyed: () => false, isContextLost: () => false, getScene: () => scene, getFxScene: () => fxScene,
    clearTrajectory: nop, clearHeBlast: nop, disposePenetrationResources: nop,
    releaseModuleMaterialCaches: nop, clearHighlight: nop, reportLoad,
  } as unknown as ModelLifecycleDeps)
  ml.loadModels()
  await vi.waitFor(() => expect(parse).toHaveBeenCalledTimes(2))
  const model = () => {
    const group = new THREE.Group()
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: new THREE.Texture() }))
    group.add(mesh)
    return { group, disposed: [mesh.geometry, mesh.material, mesh.material.map!].map(item => vi.spyOn(item, 'dispose')) }
  }
  const mounted = model(), late = model()
  ml.models.tankModel = mounted.group
  scene.add(mounted.group)
  window.__DBG__ = { scene, tankModel: mounted.group }
  const host = {
    ml, scene, fxScene, controlEvents: new AbortController(),
    dl: { bumpShooterLoadGen: nop, cancelTarget: ml.cancelModels }, jc: { bumpPenSeq: nop },
    cleanups: [], appearance: { dispose: nop }, targetLoadGen: 1, loadGen: 1, rafId: 0,
  } as unknown as TankHost
  const { destroy } = bindTankShotCheck(() => host)
  destroy()
  destroy()
  expect(host.controlEvents.signal.aborted).toBe(true)
  expect(window.__DBG__).toBeUndefined()
  expect(scene.children).toHaveLength(0)
  for (const [, init] of vi.mocked(assetProvider.bytes).mock.calls) expect(init?.signal?.aborted).toBe(true)
  pending.resolve({ scene: late.group } as GLTF)
  failed.reject(new Error('late failure'))
  await vi.waitFor(() => {
    for (const dispose of [...mounted.disposed, ...late.disposed]) expect(dispose).toHaveBeenCalledOnce()
  })
  expect(ml.models).toEqual({ armorModel: null, tankModel: null })
  expect(reportLoad).not.toHaveBeenCalled()
})
