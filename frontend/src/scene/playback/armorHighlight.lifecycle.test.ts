import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createArmorHighlight } from './armorHighlight.js'
import { createArmorTargets } from './armorHighlightTargets.js'
import { aimedVehicle } from './armorHighlightPick.js'
import { createCameraArmorHighlight } from './cameraArmorHighlight.js'
import { useFaceNormals } from '../viewer/armorPlateModel.js'
import { createArmorShaderContext, standardDepthMaterial } from '../viewer/armorShaders.js'
import { markSharedResource } from '../materialDispose.js'

const AP = { type: 'ap', penetration: 200, caliber: 100 }

const parsedTemplates: THREE.Group[] = []

vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    parse(_bytes: ArrayBuffer, _path: string, done: (gltf: { scene: THREE.Group }) => void) {
      const model = new THREE.Group()
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(4, 3, 6), new THREE.MeshBasicMaterial())
      mesh.name = 'hull_armor_1'
      model.add(mesh)
      parsedTemplates.push(model)
      done({ scene: model })
    }
  },
}))

function createFixture() {
  let currentTarget: THREE.WebGLRenderTarget | null = null
  let scissorTest = false
  let alpha = 1
  const scissor = new THREE.Vector4(0, 0, 800, 600)
  const viewport = new THREE.Vector4(0, 0, 800, 600)
  const color = new THREE.Color(0x000000)
  const renderer = {
    autoClear: true,
    localClippingEnabled: false,
    shadowMap: { autoUpdate: true },
    info: { render: { calls: 0 } },
    extensions: { has: () => false },
    getDrawingBufferSize: (out: THREE.Vector2) => out.set(800, 600),
    getPixelRatio: () => 1,
    getClearAlpha: () => alpha,
    getClearColor: (out: THREE.Color) => out.copy(color),
    getScissorTest: () => scissorTest,
    getScissor: (out: THREE.Vector4) => out.copy(scissor),
    getViewport: (out: THREE.Vector4) => out.copy(viewport),
    setViewport: (v: THREE.Vector4) => viewport.copy(v),
    getRenderTarget: () => currentTarget,
    setClearColor: (c: THREE.ColorRepresentation, a: number) => { color.set(c); alpha = a },
    setScissorTest: (v: boolean) => { scissorTest = v },
    setScissor: vi.fn(),
    setRenderTarget: vi.fn((t: THREE.WebGLRenderTarget | null) => { currentTarget = t }),
    clearDepth: vi.fn(),
    compile: vi.fn(),
    render: vi.fn(() => { renderer.info.render.calls++ }),
  } as unknown as THREE.WebGLRenderer & { compile: ReturnType<typeof vi.fn>; render: ReturnType<typeof vi.fn> }

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 1000)
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld(true)
  const glb = new THREE.Group()
  glb.add(new THREE.Mesh(new THREE.BoxGeometry(4, 3, 6), new THREE.MeshBasicMaterial()))
  glb.position.z = -50
  scene.add(glb)
  scene.updateMatrixWorld(true)
  const vehicle = {
    glb,
    def: { eid: 1, tank_id: 1 },
    glbParts: { poseT: new THREE.Matrix4(), poseG: new THREE.Matrix4(), gunNodes: [] },
  }
  const ready = vi.fn()
  const frame = {
    scene,
    camera,
    vehicle,
    tankData: { model_url: '/armor/1.glb', model_origins: { track: [0, 0, 0], turret: [0, 0, 0] } },
    config: { turret_node: 1, gun_node: 1 },
    shell: AP,
    caliber: 100,
    penMul: 1,
    thickMul: 1,
    onReady: ready,
    occluderRoots: [glb],
  }
  return { renderer, scene, camera, glb, vehicle, ready, frame }
}

describe('armorHighlight 生命周期与泄漏防护', () => {
  it('prewarm 在编译正常和编译抛错时都无条件释放临时 BoxGeometry', () => {
    for (const shouldThrow of [false, true]) {
      const f = createFixture()
      const geoDisposes: Array<ReturnType<typeof vi.fn>> = []
      const seen = new Set<THREE.BufferGeometry>()
      f.renderer.compile.mockImplementation((s: THREE.Scene) => {
        s.traverse((n) => {
          const m = n as THREE.Mesh
          if (m.isMesh && m.geometry && !seen.has(m.geometry)) {
            seen.add(m.geometry)
            const fn = vi.fn()
            m.geometry.addEventListener('dispose', fn)
            geoDisposes.push(fn)
          }
        })
        if (shouldThrow) throw new Error('compile failed')
      })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const effect = createArmorHighlight({ renderer: f.renderer, assetProvider: { bytes: async () => new Uint8Array() } })
      effect.prewarm(f.camera)
      expect(geoDisposes).toHaveLength(1)
      expect(geoDisposes[0]).toHaveBeenCalledOnce()
      effect.dispose()
      warn.mockRestore()
    }
  })

  it('dispose 中止在途 loadTemplate 下载，并对已加载模板执行 disposeObject3D 释放几何与材质', async () => {
    const f = createFixture()
    let capturedSignal: AbortSignal | undefined
    const bytes = vi.fn((_path: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined
      return new Promise<Uint8Array>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
      })
    })
    const effect = createArmorHighlight({ renderer: f.renderer, assetProvider: { bytes } })
    effect.render(f.frame as never)
    expect(bytes).toHaveBeenCalledOnce()
    expect(capturedSignal?.aborted).toBe(false)
    effect.dispose()
    expect(capturedSignal?.aborted).toBe(true)

    parsedTemplates.length = 0
    const f2 = createFixture()
    const effect2 = createArmorHighlight({ renderer: f2.renderer, assetProvider: { bytes: async () => new Uint8Array([1]) } })
    effect2.render(f2.frame as never)
    await vi.waitFor(() => expect(f2.ready).toHaveBeenCalledOnce())
    const tpl = parsedTemplates[0]
    const tplMesh = tpl.children[0] as THREE.Mesh
    const geoDisposed = vi.fn()
    const matDisposed = vi.fn()
    tplMesh.geometry.addEventListener('dispose', geoDisposed)
    ;(tplMesh.material as THREE.Material).addEventListener('dispose', matDisposed)
    effect2.dispose()
    await Promise.resolve()
    expect(geoDisposed).toHaveBeenCalledOnce()
    expect(matDisposed).toHaveBeenCalledOnce()
  })

  it('bindBuffers 复用现有 spacedRect Vector4，不每帧 clone 新实例', async () => {
    const f = createFixture()
    const effect = createArmorHighlight({ renderer: f.renderer, assetProvider: { bytes: async () => new Uint8Array([1]) } })
    effect.render(f.frame as never)
    await vi.waitFor(() => expect(f.ready).toHaveBeenCalledOnce())

    const seenRects: THREE.Vector4[] = []
    f.renderer.render.mockImplementation((s: THREE.Scene, cam: THREE.Camera) => {
      if (cam !== f.camera) return
      s.traverse((n) => {
        const m = n as THREE.Mesh
        const u = (m.material as THREE.ShaderMaterial | undefined)?.uniforms
        if (m.isMesh && u?.spacedRect?.value) seenRects.push(u.spacedRect.value as THREE.Vector4)
      })
    })
    effect.render(f.frame as never)
    effect.render(f.frame as never)
    expect(seenRects.length).toBeGreaterThanOrEqual(2)
    expect(seenRects[0]).toBe(seenRects[1])
    effect.dispose()
  })

  it('disposeTarget 跳过 4 个全局共享材质，仅释放目标专属材质', () => {
    const shaders = createArmorShaderContext()
    const excludeMaterial = new THREE.MeshBasicMaterial()
    const depthMaterials = {
      omit: standardDepthMaterial(),
      spacedOmit: standardDepthMaterial(THREE.DoubleSide),
      externalDepth: standardDepthMaterial(),
    }
    const sharedSpies = [
      excludeMaterial,
      depthMaterials.omit,
      depthMaterials.spacedOmit,
      depthMaterials.externalDepth,
    ].map((m) => vi.spyOn(m, 'dispose'))

    const armorTargets = createArmorTargets({
      shaders: shaders as never,
      depthMaterials,
      excludeMaterial,
      targets: new Map(),
      pending: new Set(),
      templateRetry: { allowed: () => true, succeed: () => {}, fail: () => {} },
      isDisposed: () => false,
      loadTemplate: async () => null,
      identity: new THREE.Matrix4(),
      clipNormal: new THREE.Vector3(0, 1, 0),
      clipPoint: new THREE.Vector3(),
      clipMatrix: new THREE.Matrix4(),
      world: new THREE.Vector3(),
    })

    const ownedMat = new THREE.MeshBasicMaterial()
    const ownedSpy = vi.spyOn(ownedMat, 'dispose')
    const state = new THREE.Scene()
    const thickness = new THREE.Scene()
    const color = new THREE.Scene()
    const g = new THREE.BoxGeometry(1, 1, 1)
    const clones = [
      new THREE.Mesh(g, excludeMaterial),
      new THREE.Mesh(g, depthMaterials.omit),
      new THREE.Mesh(g, depthMaterials.spacedOmit),
      new THREE.Mesh(g, depthMaterials.externalDepth),
      new THREE.Mesh(g, ownedMat),
    ]
    clones.forEach((c) => color.add(c))
    const built = { state, thickness, color, clones, clipPlane: null, maskOrigin: null }
    armorTargets.disposeTarget(built)

    for (const spy of sharedSpies) expect(spy).not.toHaveBeenCalled()
    expect(ownedSpy).toHaveBeenCalledOnce()
    expect(built.clones).toHaveLength(0)
    expect(color.children).toHaveLength(0)

    for (const m of [excludeMaterial, depthMaterials.omit, depthMaterials.spacedOmit, depthMaterials.externalDepth]) m.dispose()
    g.dispose()
    shaders.dispose()
  })

  it('useFaceNormals 替换 indexed geometry 时释放旧几何，共享旧几何仅转换并释放一次，且尊重 sharedResource', () => {
    const sharedIndexed = new THREE.BoxGeometry(1, 1, 1)
    expect(sharedIndexed.index).not.toBeNull()
    const sharedDispose = vi.spyOn(sharedIndexed, 'dispose')
    const protectedGeo = markSharedResource(new THREE.BoxGeometry(1, 1, 1))
    const protectedDispose = vi.spyOn(protectedGeo, 'dispose')

    const m1 = new THREE.Mesh(sharedIndexed, new THREE.MeshBasicMaterial())
    const m2 = new THREE.Mesh(sharedIndexed, new THREE.MeshBasicMaterial())
    const m3 = new THREE.Mesh(protectedGeo, new THREE.MeshBasicMaterial())
    const root = new THREE.Group()
    root.add(m1, m2, m3)

    useFaceNormals(root)

    expect(m1.geometry.index).toBeNull()
    expect(m2.geometry).toBe(m1.geometry)
    expect(m3.geometry.index).toBeNull()
    expect(sharedDispose).toHaveBeenCalledTimes(1)
    expect(protectedDispose).not.toHaveBeenCalled()
  })

  it('aimedVehicle 在 raycast 抛错后也会清理内部拾取池不残留异常状态', () => {
    const glb = new THREE.Group()
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(4, 2, 6), new THREE.MeshBasicMaterial())
    mesh.raycast = () => { throw new Error('raycast boom') }
    glb.add(mesh)
    glb.position.set(0, 0, 20)
    glb.updateMatrixWorld(true)
    const bad = { glb, def: { eid: 1 } }
    expect(() => aimedVehicle(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 1), [bad])).toThrow('raycast boom')

    const goodGlb = new THREE.Group()
    goodGlb.add(new THREE.Mesh(new THREE.BoxGeometry(4, 2, 6), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })))
    goodGlb.position.set(0, 0, 20)
    goodGlb.updateMatrixWorld(true)
    const good = { glb: goodGlb, def: { eid: 2 } }
    expect(aimedVehicle(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 1), [good])).toBe(good)
  })

  it('仅在录像者稳定开镜时按记录瞄准点渲染目标、提交非目标遮挡根', () => {
    const f = createFixture()
    const terrain = new THREE.Mesh(new THREE.BoxGeometry(10, 1, 10), new THREE.MeshBasicMaterial())
    const enemyGlb = new THREE.Group()
    enemyGlb.add(new THREE.Mesh(new THREE.BoxGeometry(4, 2, 6), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })))
    enemyGlb.position.set(9, 0, -50)
    enemyGlb.updateMatrixWorld(true)
    const enemy = {
      glb: enemyGlb,
      group: new THREE.Group(),
      def: { eid: 2, team: 2, tank_id: 1, equipment: [], turret_local: 1, gun_local: 1 },
      tankData: {
        model_url: '/armor/1.glb',
        configs: [{ turret_local: 1, gun_local: 1, caliber: 100, shell_global_ids: [10], shells: [AP] }],
      },
    }
    const author = {
      glb: new THREE.Group(),
      group: new THREE.Group(),
      def: { eid: 1, team: 1, tank_id: 2, equipment: [], turret_local: 1, gun_local: 1 },
      tankData: {
        configs: [{ turret_local: 1, gun_local: 1, caliber: 100, shell_global_ids: [10], shells: [AP] }],
      },
    }
    const scenery = new THREE.Group()
    const plane = new THREE.Mesh()
    const ground = new THREE.Mesh()
    const turret = new THREE.Group()
    const friendly = { group: new THREE.Group(), glb: new THREE.Group(), def: { eid: 3, team: 1 }, detachedTurrets: [{ root: turret }] }
    const gate = { enabled: true, cam: 'recorder', hiddenEid: 1, blend: null as object | null }
    const recorderSample = {} as never
    const aim = vi.fn((_sample: unknown, out: THREE.Vector3) => out.set(9, 0, -50))
    const camHl = createCameraArmorHighlight(
      {
        getCamera: () => f.camera,
        getRenderer: () => f.renderer,
        getScene: () => f.scene,
        getData: () => ({ meta: { friendly_team: 1 }, author_shell_timeline: [{ t: 0, shell_id: 10 }] }),
        getT: () => 5,
        perfEnabled: () => false,
        armorHighlightPref: () => gate.enabled,
        invalidate: vi.fn(),
        gpu: () => null,
        deathAt: () => false,
        vehicles: { getVehicles: () => [author, enemy, friendly] },
        mapWorld: {
          terrainMesh: () => terrain,
          mapScenery: () => scenery,
          mapPlane: () => plane,
          groundMesh: () => ground,
        },
      } as never,
      {
        cam: () => gate.cam,
        scopedHiddenEid: () => gate.hiddenEid,
        cameraBlend: () => gate.blend,
        recorderVehicle: () => author as never,
        recorderAimPoint: aim,
        recorderSample,
      },
    )
    const hl = camHl.ensureArmorHighlight()
    const releaseTargets = vi.spyOn(hl, 'releaseRenderTargets')
    let capturedRoots: THREE.Object3D[] | undefined
    const render = vi.spyOn(hl, 'render').mockImplementation((frame) => {
      capturedRoots = frame.occluderRoots
      expect(frame.vehicle).toBe(enemy)
      expect(frame.config).toBe(enemy.tankData.configs[0])
      expect(frame.shell).toBe(AP)
      expect(frame.occluderRoots).toEqual([
        terrain, scenery, plane, ground, author.group, author.glb, friendly.group, friendly.glb, turret,
      ])
      throw new Error('render boom')
    })
    try {
      for (const blocked of [{ enabled: false }, { cam: 'free' }, { hiddenEid: 0 }, { blend: {} }]) {
        const active = { ...gate }
        Object.assign(gate, blocked)
        expect(() => camHl.renderArmorHighlight()).not.toThrow()
        expect(render).not.toHaveBeenCalled()
        Object.assign(gate, active)
      }
      expect(() => camHl.renderArmorHighlight()).toThrow('render boom')
      expect(aim).toHaveBeenCalledOnce()
      expect(aim.mock.calls[0][0]).toBe(recorderSample)
      expect(capturedRoots).toHaveLength(0)
      camHl.release()
      expect(releaseTargets).toHaveBeenCalledOnce()
    } finally {
      camHl.dispose()
    }
  })
})
