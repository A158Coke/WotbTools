// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createHeatmapPipeline } from './heatmap.js'
import { createTurretRig } from './turretRig.js'

const TANK_DATA = {
  model_origins: { track: [0, 1, 0], turret: [0, 2, 0], gun: [0, 0, 0] },
  visual_model_url: '/glb/123/model.glb',
  armor_model: {},
}

const CONFIG = {
  gun_index: 0,
  turret_index: 0,
  gun_mask: 0.5,
  gun_origin: [0, 1, 0],
  turret_spaced: [],
  gun_spaced: [],
  pitch_limits: { max: 20, min: -10 },
}

function makeTurretPlate() {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0, 0,
    1, 0, 0,
    0, 1, 0,
  ], 3))
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
  mesh.name = 'turret_01_armor_11'
  mesh.userData.armorSection = 'turret'
  mesh.userData.armorThickness = 100
  return mesh
}

function makePipeline() {
  const camera = new THREE.PerspectiveCamera()
  const tankModel = new THREE.Group()
  const armorModel = new THREE.Group()
  armorModel.add(makeTurretPlate())
  const rig = createTurretRig({
    getTankModel: () => tankModel,
    getArmorModel: () => armorModel,
    getTankData: () => TANK_DATA,
    getConfig: () => CONFIG,
    updateCollisionWorldMatrices: vi.fn(),
    getCollisionMode: () => false,
    computeGunClipPlane: vi.fn(),
    syncModuleClipPlanes: vi.fn(),
    invalidateRicochetPose: vi.fn(),
  })
  const hm = createHeatmapPipeline({
    models: { tankModel, armorModel },
    rig,
    getWorldMetersPerUnit: () => 1,
    getModuleMeshes: () => [],
    getRenderer: () => ({ render: vi.fn(), autoClear: true, setRenderTarget: vi.fn(), domElement: { width: 1280, height: 720 } } as never),
    getCamera: () => camera,
    getTankData: () => TANK_DATA,
    getCurrentConfig: () => CONFIG,
    getActiveGunNumber: () => 0,
    getSelectedShell: () => null,
    getShooterShells: () => [],
    getPenetrationMode: () => false,
    getCollisionMode: () => false,
    equipmentCoeffs: () => ({ thickMul: 1, penMul: 1 }),
    equalizerDamageMul: () => 1,
    resolveCaliberFor: () => 0,
    applyArmorViewStyle: vi.fn(),
    getFxScene: () => new THREE.Scene(),
    getScene: () => new THREE.Scene(),
    applyCategoryFilters: vi.fn(),
  })
  return hm
}

describe('heatmap 叠加层释放/重建生命周期', () => {
  it('build → dispose → getPrimaryArmorScene() null → 重建为全新非空实例（评审 P2）', () => {
    const hm = makePipeline()
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    expect(hm.getPrimaryArmorScene()).toBeNull()

    hm.rebuildHeatmapScenes()
    const first = hm.getPrimaryArmorScene()
    expect(first).not.toBeNull()
    expect(first!.children.length).toBeGreaterThan(0)

    hm.disposePenetrationResources()
    expect(hm.getPrimaryArmorScene()).toBeNull()

    hm.rebuildHeatmapScenes()
    const second = hm.getPrimaryArmorScene()
    expect(second).not.toBeNull()
    expect(second).not.toBe(first)
    expect(second!.children.length).toBeGreaterThan(0)
  })

  it('dispose 释放第二近层深度 pass 缓存在 userData 的替换材质（评审 P2）', () => {
    const hm = makePipeline()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    hm.rebuildHeatmapScenes()
    const scene = hm.getPrimaryArmorScene()!
    const mesh = scene.children.find((node) => (node as THREE.Mesh).isMesh) as THREE.Mesh
    expect(mesh).toBeTruthy()
    const cached = { dispose: vi.fn() } as unknown as THREE.Material
    mesh.userData._secondDepthMat = cached

    hm.disposePenetrationResources()

    expect(cached.dispose).toHaveBeenCalledTimes(1)
    expect(mesh.userData._secondDepthMat).toBeUndefined()
  })
})
