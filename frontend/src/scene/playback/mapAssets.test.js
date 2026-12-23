import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'

const surfaceMesh = vi.hoisted(() => ({ userData: {} }))
vi.mock('../sceneryAssembly.ts', () => ({
  resolveSceneryExtras: async () => ({}),
  makeTexResolvers: () => ({ maskTexOf: null, lmTexOf: null, detailTexOf: null, envTexOf: null, waterTexOf: null, decalTexOf: null }),
  assembleSceneryMaterials: (_gltf, opts) => { opts.onMesh(surfaceMesh, false); return { animLayerMats: [] } },
}))
vi.mock('../sceneryAssemblyRules.ts', () => ({
  sceneHasSkyFlags: () => false,
  strictSurfacesOf: () => new Set(),
  isWaterNode: () => false,
}))
vi.mock('../sceneryMaterials.ts', () => ({ applyMaterialTextureAnisotropy: () => 0 }))
vi.mock('../groundPass.js', () => ({
  makeWaterCoast: () => null,
  buildCorridorRefineMask: ({ meshes }) => ({
    mask: 'MASK', candidates: meshes.length, texels: 1, meshes: meshes.map((m) => m.o),
  }),
}))
vi.mock('../sceneryInstancing.ts', () => ({
  collectInstanceEntries: () => [],
  buildStandaloneLightmappedMeshes: () => {},
  groupInstanceBatches: () => [],
  canonicalizeEntryMaterials: (entries) => entries,
}))
vi.mock('../pickDebug.ts', () => ({ buildMeshOwnerMap: () => new Map() }))

import { assembleMapScenery } from './mapAssets.js'
import { mapMotionFor } from './mapMotion.js'
import { applyMapEffects, replayMapTime } from './mapEffectClock.js'
import { activeMapSoftDepthMaterials } from '../particleDepth.js'

const makeCtx = (over = {}) => {
  const scene = new THREE.Scene()
  const gltf = { scene: new THREE.Group() }
  gltf.scene.updateMatrixWorld = vi.fn()
  const disposeObject3D = vi.fn()
  const ctx = {
    DATA: { meta: { map_id: 1 }, vehicles: [], destructible_areas: [], destructible_events: [{ t: 1, eid: 5, prop: 2 }] },
    Q: { anisotropy: 1 }, DEBUG: false,
    camera: { near: 0.5, far: 4000 }, renderer: { capabilities: { getMaxAnisotropy: () => 4 } }, scene, controls: {},
    terrainMesh: null, groundLayers: null,
    heightField: [0.1], heightMeta: { size: 8, span: 600 }, terrainSpan: 600,
    stale: () => false, disposeObject3D,
    noteAsset: vi.fn(), sampleHeight: () => 0,
    onRefineMaskBuilt: vi.fn(),
    onSceneryMounted: vi.fn(),
    destructDocPromise: Promise.resolve(null),
    ...over,
  }
  return { ctx, scene, disposeObject3D, gltf }
}

describe('assembleMapScenery 会话竞态（评审 P1/P2）', () => {
  it('矿山同一格内的船只按槽位独立切换，倒带恢复隐藏挂点与撞毁尘土', async () => {
    // 11.22.0_2 rudniki: two adjacent slots, paired 5s Added loops and single-cycle impact layers.
    // The event time, joint curves and texture are synthetic.
    const { ctx, gltf } = makeCtx()
    const instances = [
      { id: 8011, pos: [-216.51, 191.04], serverId: { cell: [-3, 1], slot: 14 } },
      { id: 8014, pos: [-210.39, 193.82], serverId: { cell: [-3, 1], slot: 16 } },
    ]
    ctx.destructDocPromise = Promise.resolve({ instances })
    ctx.DATA.destructible_areas = [{ eid: 7, x: -250, z: 150 }]
    ctx.DATA.destructible_events = [19, 12].map(clock => ({ area_eid: 7, slot: 14, prop: 2, clock }))
    gltf.animations = []
    gltf.scene.userData.mapMotions = []
    function branch(id, damaged) {
      const root = new THREE.Group()
      root.name = (damaged ? 'wreck' : 'boat') + id
      if (damaged) root.userData.mapInitiallyHidden = true
      const joint = new THREE.Bone()
      joint.userData.mapMotionJoint = true
      joint.name = 'socket'
      root.add(joint)
      gltf.scene.add(root)
      gltf.scene.userData.mapMotions.push({
        root: root.name, clip: root.name, delay: 0, duration: 5, repeats: 0,
        playbackRate: 1, rewindOnFinish: false, destructibleId: id,
        ...(damaged ? { showAfterDestruction: true } : {}),
      })
      gltf.animations.push(new THREE.AnimationClip(root.name, 5, [
        new THREE.VectorKeyframeTrack('socket.position', [0, 5], [0, 0, 0, damaged ? 10 : 5, 0, 0]),
      ]))
      return { root, joint }
    }
    const boat = branch(8011, false)
    const wreck = branch(8011, true)
    const neighbor = branch(8014, false)
    gltf.parser = { getDependency: async () => new THREE.Texture() }
    gltf.scene.userData.ambientParticles = instances.map(({ id }) => ({
      destructibleId: id, texture: 83, shape: 'point', position: [0, 0, 0],
      frames: [[0, 0, 1, 1, 0, 0, 1, 1]], count: 1, countVariation: 0, life: 0.3, lifeVariation: 0.3,
      radius: 0, innerRadius: 0, angleBase: 0, angleVariation: 0, range: 0, speed: 0, speedVariation: 0,
      size: [1, 1], sizeVariation: [0, 0], rotation: 0, rotationVariation: 0, spin: 0,
      blend: 'alpha', color: [1, 1, 1], alpha: 1, duration: 100, offset: 0, softDepthSlope: 2,
      alphaOverLife: [[0, 1], [1, 0]], sizeOverLife: [[0, 1], [1, 1]],
      birthWindow: [0, 0.1], mapSingleCycle: true, singleParticle: true,
    }))
    const { writes } = await assembleMapScenery(gltf, ctx)
    expect(writes.destruct.states).toHaveLength(1)
    const motion = mapMotionFor(writes.mapScenery)
    const materials = writes.animLayerMats
    expect(materials).toHaveLength(2)
    for (const t of [11.999, 12, 12, 12.25, 20, 10.5, 12.25, 11]) {
      applyMapEffects(replayMapTime(t, []), materials, motion, null)
      expect([boat.root.visible, wreck.root.visible, neighbor.root.visible]).toEqual([t < 12, t >= 12, true])
      expect(boat.joint.position.x).toBeCloseTo(t % 5)
      expect(wreck.joint.position.x).toBeCloseTo(2 * (t % 5))
      expect(materials.map(m => m.uniforms.uTime.value)).toEqual([t < 12 ? -1 : t - 12, -1])
      expect(activeMapSoftDepthMaterials(materials)).toHaveLength(t >= 12 && t < 12.7 ? 1 : 0)
    }
  })

  it('destructibles 悬挂期间 reset/切场：挂载即归属（lateResolve 之前可释放），stale 不发布也不自行摘除', async () => {
    const { ctx, scene, disposeObject3D, gltf } = makeCtx()
    let lateResolve
    ctx.destructDocPromise = new Promise((res) => { lateResolve = res })
    const run = assembleMapScenery(gltf, ctx)
    await Promise.resolve()
    await Promise.resolve()
    expect(scene.children.length).toBe(1)
    const mountedGroup = scene.children[0]
    expect(ctx.onSceneryMounted).toHaveBeenCalledWith(mountedGroup, null)
    ctx.stale = () => true
    lateResolve({ instances: [] })
    const asm = await run
    expect(asm.stale).toBe(true)
    expect(asm.writes).toEqual({})
    expect(scene.children.length).toBe(1)
    expect(disposeObject3D).not.toHaveBeenCalled()
    scene.remove(mountedGroup)
    disposeObject3D(mountedGroup)
    expect(scene.children.length).toBe(0)
    expect(disposeObject3D).toHaveBeenCalledTimes(1)
  })

  it('正常路径：destructPickList/meshOwner/destruct 随 writes 发布', async () => {
    const { ctx, gltf } = makeCtx()
    ctx.destructDocPromise = Promise.resolve({ instances: [{ id: 1, pos: [0, 0, 0] }] })
    const asm = await assembleMapScenery(gltf, ctx)
    expect(asm.stale).toBe(false)
    expect(ctx.onSceneryMounted).toHaveBeenCalledTimes(1)
    expect(asm.writes.destructPickList).toEqual([{ id: 1, pos: [0, 0, 0] }])
    expect(asm.writes.destruct).toBeTruthy()
    expect(asm.writes.destruct.states).toBeInstanceOf(Array)
    expect(asm.writes.mapScenery).toBeTruthy()
    expect(asm.writes.occlGrid).toBeInstanceOf(Map)
    expect(asm.writes.annotationSurfaceGrid).toBeInstanceOf(Map)
    expect(surfaceMesh.userData.annotationSurface).toBeUndefined()
  })

  it('走廊掩码建成：onRefineMaskBuilt 携带 mask 且仅在宿主具备地形/相机/控件时调用（评审 P2）', async () => {
    const onRefineMaskBuilt = vi.fn()
    const withTerrain = makeCtx({ terrainMesh: {}, onRefineMaskBuilt })
    await assembleMapScenery(withTerrain.gltf, withTerrain.ctx)
    expect(onRefineMaskBuilt).toHaveBeenCalledWith('MASK')

    const noTerrain = makeCtx({ onRefineMaskBuilt: vi.fn() })
    await assembleMapScenery(noTerrain.gltf, noTerrain.ctx)
    expect(noTerrain.ctx.onRefineMaskBuilt).not.toHaveBeenCalled()
  })
})
