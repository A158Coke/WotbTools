// @vitest-environment happy-dom
import * as THREE from 'three'
import { afterEach, expect, it, vi } from 'vitest'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { assetProvider, fetchTankData } from '../agentData.js'
import { createDataLoader, type DataLoaderDeps } from './dataLoader.js'
import { createModelLifecycle, type ModelLifecycleDeps } from './modelLifecycle.js'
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
