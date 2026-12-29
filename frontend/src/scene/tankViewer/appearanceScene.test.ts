import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createAppearanceScene } from './appearanceScene.js'
import { garageViewMatrix } from './garageScene.js'
import { mapMotionFor } from '../playback/mapMotion.js'
import { disposeObject3D, disposeModelScenes } from '../materialDispose.js'
import { makeParticleMaterial } from '../playback/ambientParticleShaders.js'
import { attachmentVariants, camouflageChoices, camouflagePreviewStates, cosmeticPath, previewAnimations } from './appearance.js'
import type { AppearanceSelection, AttachmentState, CamoChoice, GarageChoice } from './appearance.js'
import type { AmbientParticles } from '../playback/ambientParticles.js'

const models = vi.hoisted(() => new Map<string, unknown>())
const loadModel = vi.hoisted(() => vi.fn())
const assetBase = vi.hoisted(() => vi.fn(() => ''))
const paintUpdate = vi.hoisted(() => vi.fn())
vi.mock('./projectedPaint.js', () => ({
  createProjectedPaintLoader: () => async () => ({
    setActive: vi.fn(), update: paintUpdate, dispose: vi.fn(), partial: false,
  }),
}))
vi.mock('three/addons/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    async loadAsync(url: string) {
      loadModel(url)
      if (!models.has(url)) throw new Error('Not found')
      const model = models.get(url)
      return model instanceof THREE.Object3D ? { scene: model } : model
    }
  },
}))
vi.mock('../assetProvider.js', () => ({ assetProvider: { datasetKey: assetBase, url: (path: string) => assetBase() + path } }))

describe('armor appearance scene', () => {
  const origin: GarageChoice['anchor'] = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }

  it('keeps a garage session independent of the tank, waits for a visible frame and releases it on switch', async () => {
    const scene = new THREE.Scene()
    const tank = new THREE.Group()
    const garage = new THREE.Group()
    const rotor = new THREE.Bone()
    rotor.name = 'rotor'
    rotor.userData.mapMotionJoint = true
    garage.add(rotor)
    const clips = [new THREE.AnimationClip('motion', 2, [
      new THREE.VectorKeyframeTrack('rotor.position', [0, 2], [0, 0, 0, 8, 0, 0]),
    ])]
    garage.userData.mapMotions = [{ clip: 'motion', root: rotor.name, duration: 2, playbackRate: 0.5,
      delay: 1, repeats: 1, rewindOnFinish: false }]
    models.set('/garage/moving.glb', { scene: garage, animations: clips })
    const release = vi.fn()
    let visible = false
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 1,
      paintAllowed: () => false, garageAllowed: () => visible, disposeDetachedModel: release,
    })
    const selection = { tankId: 1, paint: null, attachment: null,
      garage: { id: 'moving', names: {}, file: 'moving.glb', anchor: origin } }
    expect(await host.select(selection)).toEqual({})
    host.show(0)
    visible = true
    host.show(100)
    expect(rotor.position.x).toBe(0)
    host.show(102)
    expect(rotor.position.x).toBe(2)
    host.clearTank()
    expect(await host.select(selection)).toEqual({})
    host.show(106)
    expect(rotor.position.x).toBe(8)
    host.show(102)
    expect(rotor.position.x).toBe(2)
    const sample = mapMotionFor(garage)
    await host.select({ ...selection, garage: null })
    expect(mapMotionFor(garage)).toBeUndefined()
    expect(garage.parent).toBeNull()
    expect(release).toHaveBeenCalledTimes(1)
    sample!(5)
    expect(rotor.position.x).toBe(0)
    host.dispose()
  })

  it('reports a rejected garage schedule and discards stale loads without removing the new garage', async () => {
    const scene = new THREE.Scene()
    const latest = new THREE.Group()
    const prior = new THREE.Group()
    const tank = new THREE.Group()
    let finish!: (model: unknown) => void
    models.set('/garage/prior.glb', new Promise(resolve => { finish = resolve }))
    latest.userData.mapMotions = [{ startEvent: 'unknown' }]
    models.set('/garage/latest.glb', latest)
    const release = vi.fn()
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 1,
      paintAllowed: () => false, garageAllowed: () => true, disposeDetachedModel: release,
    })
    const choose = (id: string) => host.select({ tankId: 1, paint: null, attachment: null,
      garage: { id, names: {}, file: id + '.glb', anchor: origin } })
    const old = choose('prior')
    expect(await choose('latest')).toEqual({ garage: 'unsupported' })
    finish({ scene: prior })
    expect(await old).toEqual({})
    host.show(0)
    expect(prior.parent).toBeNull()
    expect(latest.parent).toBe(scene)
    expect(latest.visible).toBe(true)
    expect(release).toHaveBeenCalledTimes(1)
    host.dispose()
    expect(release).toHaveBeenCalledTimes(2)
  })

  it('uses the inverse garage spawn transform and rejects degenerate anchors', () => {
    const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
    const translation = new THREE.Vector3(5, 2, -4)
    const scale = new THREE.Vector3(2, 1, 3)
    const anchor = { translation: translation.toArray(), rotation: rotation.toArray(), scale: scale.toArray() }
    const placement = new THREE.Matrix4().compose(translation, rotation, scale)
    const matrix = garageViewMatrix(anchor)
    const actual = new THREE.Vector3(0, 0, -2).applyMatrix4(placement).applyMatrix4(matrix)
    expect(actual.distanceTo(new THREE.Vector3(0, 0, -2))).toBeLessThan(1e-12)
    expect(() => garageViewMatrix({ ...anchor, scale: [0, 1, 1] })).toThrow('Invalid garage placement')
  })

  it('preserves simulation model transforms and follows attachment anchors across view modes', async () => {
    const scene = new THREE.Scene()
    const tank = new THREE.Group()
    const anchor = new THREE.Group()
    anchor.name = 'turret_01'
    anchor.position.set(1, 0, 0)
    tank.rotation.x = -Math.PI / 2
    tank.add(anchor)
    scene.add(tank)
    const garage = new THREE.Group()
    const exterior = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10))
    exterior.position.set(500, 0, 0)
    garage.add(exterior)
    const paint = new THREE.Group()
    const basis = new THREE.Group()
    basis.rotation.x = -Math.PI / 2
    const paintTurret = new THREE.Group()
    paintTurret.name = 'turret_01'
    const ornament = new THREE.Group()
    ornament.userData.wotb = { poseAnchor: 'turret_01' }
    paint.add(basis)
    basis.add(paintTurret, ornament)
    const accessory = new THREE.Group()
    models.set('/garage/real/scene.glb', garage)
    models.set('/camouflage/skins/test.glb', paint)
    models.set('/attachments/parts/test.glb', accessory)
    let show = true
    let showGarage = true
    const disposeDetachedModel = vi.fn()
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 5,
      paintAllowed: () => show, garageAllowed: () => showGarage, disposeDetachedModel,
    })
    const result = await host.select({
      tankId: 5,
      garage: { id: 'real', file: 'real/scene.glb', anchor: { ...origin, translation: [5, 2, -4] }, names: {} },
      paint: { key: 'skin', names: {}, kind: ['summer'], presets: { '5': { preview: { file: 'skins/test.glb' } } } },
      attachment: { key: 'test', names: {}, placements: { '5': { parts: [
        { file: 'parts/test.glb', anchor: 'turret_01', matrix: new THREE.Matrix4().makeTranslation(0, 0, 2).toArray() },
      ] } } },
    })
    expect(result).toEqual({})
    host.show()
    expect(tank.visible).toBe(false)
    expect(host.getVisualModel()).toBe(paint)
    expect(tank.children).toEqual([anchor])
    expect(tank.rotation.x).toBe(-Math.PI / 2)
    expect(garage.position.toArray()).toEqual([-5, -2, 4])
    expect(accessory.parent?.matrix.elements[12]).toEqual(1)
    expect(accessory.parent?.matrix.elements[13]).toBeCloseTo(2)
    const camera = new THREE.PerspectiveCamera()
    const far = host.garageFarPlane(camera, 30)
    expect(far).toBeGreaterThan(500)
    showGarage = false
    expect(host.garageFarPlane(camera, 30)).toBe(30)
    showGarage = true
    anchor.position.x = 3
    anchor.rotation.z = Math.PI / 3
    host.show()
    expect(accessory.parent?.matrix.elements[12]).toBeCloseTo(3)
    for (const node of [paintTurret, ornament]) {
      node.updateWorldMatrix(true, false)
      node.matrixWorld.elements.forEach((value, i) => expect(value).toBeCloseTo(anchor.matrixWorld.elements[i]))
    }
    show = false
    host.show()
    expect(tank.visible).toBe(true)
    expect(host.getVisualModel()).toBe(tank)
    expect(paint.visible).toBe(false)
    expect(accessory.parent?.parent?.visible).toBe(false)
    expect(garage.visible).toBe(true)
    host.clearTank()
    expect(scene.children).toEqual([tank, garage])
    expect(disposeDetachedModel).toHaveBeenCalledTimes(2)
    host.dispose()
    expect(scene.children).toEqual([tank])
    expect(host.garageFarPlane(camera, 30)).toBe(30)
  })

  it('lets the shot mode own target visibility after a legendary skin is hidden', async () => {
    const scene = new THREE.Scene()
    const tank = new THREE.Group()
    const paint = new THREE.Group()
    models.set('/camouflage/skins/shot-visibility.glb', paint)
    let overview = false
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 5,
      paintAllowed: () => !overview, garageAllowed: () => false, disposeDetachedModel: vi.fn(),
    })
    await host.select({
      tankId: 5, attachment: null, garage: null,
      paint: { key: 'shot-visibility', names: {}, kind: [],
        presets: { '5': { preview: { file: 'skins/shot-visibility.glb' } } } },
    })

    host.show()
    host.show()
    expect(tank.visible).toBe(false)
    overview = true
    host.show()
    expect(tank.visible).toBe(true)
    tank.visible = false
    host.show()
    expect(paint.visible).toBe(false)
    expect(tank.visible).toBe(false)

    overview = false
    host.show()
    host.clearTank()
    expect(tank.visible).toBe(false)
  })

  it('retries the same failed appearance and ignores a stale failure', async () => {
    const scene = new THREE.Scene()
    const tank = new THREE.Group()
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 5,
      paintAllowed: () => true, garageAllowed: () => false, disposeDetachedModel: vi.fn(),
    })
    const selection = (key: string): AppearanceSelection => ({
      tankId: 5, attachment: null, garage: null,
      paint: { key, names: {}, kind: [], presets: { '5': { preview: { file: 'skins/' + key + '.glb' } } } },
    })
    const retry = selection('retry')
    expect(await host.select(retry)).toEqual({ paint: 'error' })
    const loaded = new THREE.Group()
    models.set('/camouflage/skins/retry.glb', loaded)
    const stale = host.select(selection('older-failure'))
    const fresh = host.select(retry)
    expect(await stale).toEqual({})
    expect(await fresh).toEqual({})
    host.show()
    expect(host.getVisualModel()).toBe(loaded)
    expect(await host.select(retry)).toEqual({})
    expect(host.getVisualModel()).toBe(loaded)
    host.dispose()
  })

  it('advances a legendary skin animation and plays particle-only attachment nodes', async () => {
    const scene = new THREE.Scene()
    const tank = new THREE.Group()
    scene.add(tank)
    const skin = new THREE.Group()
    const basis = new THREE.Group()
    const joint = new THREE.Object3D()
    joint.name = 'movingSkinJoint'
    skin.add(basis)
    basis.add(joint)
    const clip = new THREE.AnimationClip('native', 2, [
      new THREE.VectorKeyframeTrack('movingSkinJoint.position', [0, 2], [0, 0, 0, 2, 0, 0]),
    ])
    const particle = new THREE.Group()
    const entry = {
      texture: 0, frames: [[0, 0, 1, 1, 0, 0, 1, 1]], position: [0, 0, 0], size: [2, 2],
      color: [1, 1, 1], duration: 2, life: 2, start: 0, end: 2, fps: 0, offset: 0,
      axes: 'camera', blend: 'alpha', alpha: 1, loopFrames: false, blendFrames: false,
    }
    const parser = { getDependency: vi.fn().mockResolvedValue(new THREE.Texture()) }
    particle.userData.ambientSprites = [{ ...entry, softDepthSlope: 2 }]
    const skinEffect = new THREE.Object3D()
    skinEffect.userData.ambientSprites = [{ ...entry, softDepthSlope: 2 }]
    basis.add(skinEffect)
    models.set('/camouflage/skins/motion.glb', { scene: skin, parser, animations: [clip] })
    models.set('/attachments/parts/effects.glb', { scene: particle, parser })
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 5,
      paintAllowed: () => true, garageAllowed: () => false, disposeDetachedModel: vi.fn(),
    })
    const result = await host.select({
      tankId: 5,
      garage: null,
      paint: { key: 'skin', names: {}, kind: ['summer'], presets: { '5': { preview: { file: 'skins/motion.glb' } } } },
      attachment: { key: 'test', names: {}, placements: { '5': { partial: true, parts: [
        { file: 'parts/effects.glb', anchor: null, matrix: new THREE.Matrix4().toArray() },
      ] } } },
    })
    expect(result).toEqual({ attachment: 'unsupported' })
    expect(joint.position.x).toEqual(0)
    expect(parser.getDependency).toHaveBeenCalledTimes(2)
    const now = vi.spyOn(performance, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(1500)
    try {
      host.show()
      host.show()
      expect(joint.position.x).toBeCloseTo(0.5)
      const roots = [skinEffect, particle].map(node => node.getObjectByName('AmbientSprites')!)
      const materials = roots.map(root => (root.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material)
      // Group labels are diagnostic only. A same-named model node is not a particle root.
      const unrelated = new THREE.Group()
      unrelated.name = 'AmbientSprites'
      skin.add(unrelated)
      roots[0].name = 'renamed'
      const previous = scene.onAfterRender
      const passes: string[] = []
      const renderer = {
        getDrawingBufferSize: (size: THREE.Vector2) => size.set(300, 200),
        getRenderTarget: () => null, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
        getContext: () => ({ colorMask: vi.fn() }), state: { buffers: { color: { setMask: vi.fn() } } },
        setRenderTarget: vi.fn(), clear: vi.fn(),
        render() {
          passes.push(scene.overrideMaterial ? 'depth' : 'main')
          expect(unrelated.visible).toBe(true)
          expect(scene.onAfterRender).toBe(previous)
          for (const [i, root] of roots.entries()) {
            expect(root.visible).toBe(!scene.overrideMaterial)
            const u = materials[i].uniforms
            expect(u.uTime.value).toBeCloseTo(0.5)
            if (scene.overrideMaterial || !root.parent!.visible) {
              expect(u.uSoftDepth.value).toBeNull()
            } else {
              expect(u.uSoftDepth.value).toBeInstanceOf(THREE.DepthTexture)
              expect(u.uSoftDepthSize.value.toArray()).toEqual([300, 200])
            }
          }
        },
        autoClear: true, shadowMap: { autoUpdate: true },
      }
      const render = () => host.renderScene(renderer as unknown as THREE.WebGLRenderer, new THREE.PerspectiveCamera())
      render()
      for (const material of materials) expect(material.uniforms.uSoftDepth.value).toBeNull()
      particle.visible = false
      render()
      skinEffect.visible = false
      render()
      expect(passes).toEqual(['depth', 'main', 'depth', 'main', 'main'])
      expect(scene.onAfterRender).toBe(previous)
    } finally {
      now.mockRestore()
      host.dispose()
    }
    expect(scene.children).toEqual([tank])
  })

  it('switches a stateful legendary preset to the selected scene and binds only its clips', async () => {
    const scene = new THREE.Scene()
    const tank = new THREE.Group()
    scene.add(tank)
    const joint = (name: string) => {
      const root = new THREE.Group()
      const node = new THREE.Object3D()
      node.name = name
      root.add(node)
      return { root, node }
    }
    const garage = joint('garage_prop')
    const destroyed = joint('destroyed_prop')
    const clips = [
      new THREE.AnimationClip('garage_prop.anim', 2, [
        new THREE.VectorKeyframeTrack('garage_prop.position', [0, 2], [0, 0, 0, 4, 0, 0]),
      ]),
      new THREE.AnimationClip('destroyed_prop.anim', 2, [
        new THREE.VectorKeyframeTrack('destroyed_prop.position', [0, 2], [0, 0, 0, 4, 0, 0]),
      ]),
    ]
    garage.root.userData.wotbAttachmentMotion = { 'garage_prop.anim': [{ at: 0, repeats: -1 }] }
    destroyed.root.userData.wotbAttachmentMotion = { 'destroyed_prop.anim': [{ at: 0, repeats: 0 }] }
    const parser = { getDependency: vi.fn().mockResolvedValue(new THREE.Texture()) }
    models.set('/camouflage/skins/states.glb', {
      scene: garage.root, scenes: [garage.root, destroyed.root], animations: clips, parser,
    })
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 5,
      paintAllowed: () => true, garageAllowed: () => false, disposeDetachedModel: vi.fn(),
    })
    const preview = {
      file: 'skins/states.glb',
      states: { garage: { scene: 0 }, destroyed: { scene: 1, partial: true } },
    }
    const selection = (state?: AttachmentState): AppearanceSelection => ({
      tankId: 5, attachment: null, garage: null, paintState: state,
      paint: { key: 'states', names: {}, kind: [], presets: { '5': { preview } } },
    })
    expect(await host.select(selection('destroyed'))).toEqual({ paint: 'unsupported' })
    host.show()
    // Only the selected scene root joins the scene graph; inactive roots stay
    // unparented so aim raycasting never sees their meshes.
    expect(destroyed.root.parent).toBe(scene)
    expect(garage.root.parent).toBe(null)
    expect(destroyed.node.position.x).toBe(0)
    const stop = vi.spyOn(performance, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(1500)
    try {
      host.show()
      host.show()
      expect(destroyed.node.position.x).toBe(0)
    } finally {
      stop.mockRestore()
    }
    expect(await host.select(selection('garage'))).toEqual({})
    const tick = vi.spyOn(performance, 'now').mockReturnValueOnce(1000)
      .mockReturnValueOnce(1000).mockReturnValueOnce(1500)
    try {
      host.show()
      expect(garage.root.parent).toBe(scene)
      expect(destroyed.root.parent).toBe(null)
      host.show()
      host.show()
      expect(garage.node.position.x).toBeCloseTo(1)
      expect(loadModel.mock.calls.filter(([path]) => path === '/camouflage/skins/states.glb')).toHaveLength(1)
    } finally {
      tick.mockRestore()
      host.dispose()
    }
  })

  function turretPreview(key: string) {
    const scene = new THREE.Scene(), tank = new THREE.Group()
    scene.add(tank)
    const root = new THREE.Group(), cover = new THREE.Bone(), idle = new THREE.Bone()
    cover.name = 'cover'
    idle.name = 'idle'
    root.add(cover, idle)
    root.userData.wotbPreviewAnimations = [0, 1]
    root.userData.wotbTurretMotion = { schema: 1, bindings: { open: { period: 1, thresholdDeg: 100 } } }
    root.userData.wotbAttachmentMotion = { idle: [{ at: 0, repeats: -1 }] }
    const garage = new THREE.Group()
    garage.userData.wotbPreviewAnimations = []
    const animations = ['open', 'idle'].map((name, index) => {
      const duration = index ? 4 : 1.5
      const clip = new THREE.AnimationClip(name, duration, [
        new THREE.VectorKeyframeTrack((index ? 'idle' : 'cover') + '.position',
          [0, duration], [0, 0, 0, duration, 0, 0]),
      ])
      clip.userData.wotbMotionClock = { duration, playbackRate: 1, rewindOnFinish: false }
      return clip
    })
    const file = 'skins/' + key + '.glb'
    models.set('/camouflage/' + file, { scene: root, scenes: [root, garage], animations })
    const preview = { file, states: { battle: { scene: 0 }, garage: { scene: 1 } } }
    const select = (paintState: AttachmentState, paintReplay = 0) => host.select({
      tankId: 5, attachment: null, garage: null, paintState, paintReplay,
      paint: { key, names: {}, kind: [], presets: { '5': { preview } } },
    })
    let angle = 0, visible = true
    const getTurretDeg = vi.fn(() => angle)
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 5, getTurretDeg,
      paintAllowed: () => visible, garageAllowed: () => false, disposeDetachedModel: vi.fn(),
    })
    function show(now: number, degrees: number, active = true) {
      angle = degrees
      visible = active
      host.show(now)
    }
    return { host, select, show, cover, idle, root, tank, getTurretDeg }
  }

  it('records hidden turret changes without advancing the hidden skin or other sessions', async () => {
    const view = turretPreview('turret-armor'), other = turretPreview('turret-other')
    try {
      expect(await view.select('battle')).toEqual({ paint: 'unsupported' })
      await other.select('battle')
      view.show(10, 0)
      other.show(10, 0)
      view.show(10.5, 120, false)
      view.show(11.5, 120, false)
      expect(view.root.visible).toBe(false)
      expect(view.host.getVisualModel()).toBe(view.tank)
      expect(view.cover.position.x).toBe(0)
      expect(view.idle.position.x).toBe(0)
      view.show(12.25, 0)
      other.show(12.25, 0)
      // The changes observed at 10.5 and 12.25 apply at alarms 11 and 13.
      expect(view.cover.position.x).toBeCloseTo(1.25)
      expect(view.idle.position.x).toBeCloseTo(2.25)
      expect(other.cover.position.x).toBe(0)
      view.show(13.5, 0)
      expect(view.cover.position.x).toBeCloseTo(1)
    } finally {
      view.host.dispose()
      other.host.dispose()
    }
  })

  it('ignores hidden turret observations before first display, on replay and after deselection', async () => {
    const view = turretPreview('turret-restart')
    try {
      await view.select('battle')
      view.show(0, 120, false)
      expect(view.getTurretDeg).not.toHaveBeenCalled()
      view.show(4, -120)
      expect(view.cover.position.x).toBe(0)
      view.show(5.5, -120)
      expect(view.cover.position.x).toBeCloseTo(.5)
      await view.select('battle', 1)
      view.getTurretDeg.mockClear()
      view.show(6, 120, false)
      expect(view.getTurretDeg).not.toHaveBeenCalled()
      view.show(11, 0)
      expect(view.cover.position.x).toBe(0)
      expect(await view.select('garage')).toEqual({})
      view.getTurretDeg.mockClear()
      view.show(12, 120, false)
      view.show(13, 120)
      view.host.clearTank()
      view.show(14, 0, false)
      expect(view.getTurretDeg).not.toHaveBeenCalled()
    } finally {
      view.host.dispose()
    }
  })

  it('restarts a cached skin visibility track when switching states and preserves rig visibility', async () => {
    const scene = new THREE.Scene()
    const tank = new THREE.Group()
    const turret = new THREE.Group()
    turret.name = 'turret_01'
    tank.add(turret)
    scene.add(tank)
    const battle = new THREE.Group()
    const basis = new THREE.Group()
    const effect = new THREE.Object3D()
    effect.userData.wotb = { poseAnchor: 'turret_01' }
    effect.userData.wotbAttachmentVisibility = [[0, false], [0.25, true], [0.75, false]]
    basis.add(effect)
    battle.add(basis)
    const destroyed = new THREE.Group()
    models.set('/camouflage/skins/visibility-states.glb', { scene: battle, scenes: [battle, destroyed] })
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 5,
      paintAllowed: () => true, garageAllowed: () => false, disposeDetachedModel: vi.fn(),
    })
    const selection = (paintState: AttachmentState): AppearanceSelection => ({
      tankId: 5, attachment: null, garage: null, paintState,
      paint: { key: 'visibility', names: {}, kind: [], presets: { '5': { preview: {
        file: 'skins/visibility-states.glb', states: { battle: { scene: 0 }, destroyed: { scene: 1 } },
      } } } },
    })
    const now = vi.spyOn(performance, 'now')
    const frame = (ms: number) => { now.mockReturnValue(ms); host.show() }
    try {
      await host.select(selection('battle'))
      frame(1000)
      expect(effect.visible).toBe(false)
      frame(1250)
      expect(effect.visible).toBe(true)
      turret.visible = false
      frame(1300)
      expect(effect.visible).toBe(false)
      turret.visible = true
      frame(1350)
      expect(effect.visible).toBe(true)
      frame(1750)
      expect(effect.visible).toBe(false)
      await host.select(selection('destroyed'))
      frame(1800)
      expect(host.getVisualModel()).toBe(destroyed)
      await host.select(selection('battle'))
      frame(1900)
      expect(host.getVisualModel()).toBe(battle)
      expect(effect.visible).toBe(false)
      frame(2160)
      expect(effect.visible).toBe(true)
    } finally {
      now.mockRestore()
      host.dispose()
    }
  })

  it('attaches only the latest camouflage state when selections overlap a shared load', async () => {
    const scene = new THREE.Scene()
    const tank = new THREE.Group()
    const first = new THREE.Group()
    const latest = new THREE.Group()
    scene.add(tank)
    const add = vi.spyOn(scene, 'add')
    const url = '/camouflage/skins/pending.glb'
    const asset = { scene: first, scenes: [first, latest] }
    let finishLoad!: (value: typeof asset) => void
    models.set(url, new Promise<typeof asset>(resolve => { finishLoad = resolve }))
    const disposeDetachedModel = vi.fn()
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 5,
      paintAllowed: () => true, garageAllowed: () => false, disposeDetachedModel,
    })
    const selection: AppearanceSelection = {
      tankId: 5, attachment: null, garage: null,
      paint: { key: 'pending', names: {}, kind: [], presets: { 5: { preview: {
        file: 'skins/pending.glb', states: { battle: { scene: 0 }, shoot: { scene: 1 } },
      } } } },
    }
    try {
      const idle = host.select({ ...selection, paintState: 'battle' })
      const shooting = host.select({ ...selection, paintState: 'shoot' })
      finishLoad(asset)
      await Promise.all([idle, shooting])
      host.show()
      expect(add).toHaveBeenCalledExactlyOnceWith(latest)
      expect(host.getVisualModel()).toBe(latest)
      expect(loadModel.mock.calls.filter(([path]) => path === url)).toHaveLength(1)
    } finally {
      add.mockRestore()
      host.dispose()
    }
    const releaseSet = disposeDetachedModel.mock.calls[0][1]
    expect(releaseSet).toBeInstanceOf(Set)
    expect(disposeDetachedModel).toHaveBeenCalledWith(first, releaseSet)
    expect(disposeDetachedModel).toHaveBeenCalledWith(latest, releaseSet)
    expect(disposeDetachedModel).toHaveBeenCalledTimes(2)
  })

  it('restarts a finished camouflage animation in place and ignores attachment replay', async () => {
    const scene = new THREE.Scene()
    const tank = new THREE.Group()
    scene.add(tank)
    const skin = new THREE.Group()
    skin.userData.wotbAttachmentHideAt = 2
    skin.userData.wotbAttachmentOnce = ['shoot']
    const joint = new THREE.Object3D()
    joint.name = 'cannon'
    skin.add(joint)
    const clip = new THREE.AnimationClip('shoot', 1, [
      new THREE.VectorKeyframeTrack('cannon.position', [0, 1], [0, 0, 0, 4, 0, 0]),
    ])
    const url = '/camouflage/skins/replay.glb'
    models.set(url, { scene: skin, animations: [clip] })
    const disposeDetachedModel = vi.fn()
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 5,
      paintAllowed: () => true, garageAllowed: () => false, disposeDetachedModel,
    })
    const selection: AppearanceSelection = {
      tankId: 5, attachment: null, garage: null, paintReplay: 0,
      paint: { key: 'replay', names: {}, kind: [], presets: { '5': { preview: {
        file: 'skins/replay.glb', states: { shoot: { scene: 0 } },
      } } } },
    }
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    try {
      await host.select(selection)
      host.show()
      now.mockReturnValue(3500)
      host.show()
      expect(skin.visible).toBe(false)
      expect(joint.position.x).toBe(4)

      await host.select({ ...selection, attachmentReplay: 1 })
      host.show()
      expect(skin.visible).toBe(false)
      expect(joint.position.x).toBe(4)

      await host.select({ ...selection, attachmentReplay: 1, paintReplay: 1 })
      host.show()
      expect(host.getVisualModel()).toBe(skin)
      expect(skin.visible).toBe(true)
      expect(joint.position.x).toBe(0)
      now.mockReturnValue(4000)
      host.show()
      expect(joint.position.x).toBeCloseTo(2)
      expect(loadModel.mock.calls.filter(([path]) => path === url)).toHaveLength(1)
      expect(disposeDetachedModel).not.toHaveBeenCalled()
    } finally {
      now.mockRestore()
      host.dispose()
    }
  })

  it('loads the mesh layer for a no-garage preview and honors an explicit garage state', async () => {
    const scene = new THREE.Scene()
    const tank = new THREE.Group()
    scene.add(tank)
    const combat = new THREE.Group()
    combat.userData.ambientMeshParticles = [{
      name: 'Glow_cylinder_battle', mesh: 0, texture: 1, matrix: new THREE.Matrix4().makeTranslation(0, 2, 0).toArray(),
      rect: [0, 0, 1, 1], color: [0.4, 0.9, 1], alphaRamp: [[0, 1, 0, 0]], alphaSteps: 0,
      rate: 15, life: 1000, start: 7.267, end: 1000, duration: 1000, offset: 0, playOnce: false, blend: 'premultiplied',
    }]
    const geometry = new THREE.SphereGeometry()
    const texture = new THREE.Texture()
    const parser = { getDependency: vi.fn(async (type: string) => type === 'mesh' ? new THREE.Mesh(geometry) : texture) }
    models.set('/attachments/parts/battle.glb', { scene: combat, parser })
    models.set('/attachments/parts/garage.glb', { scene: new THREE.Group(), parser })
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 5,
      paintAllowed: () => true, garageAllowed: () => false, disposeDetachedModel: vi.fn(),
    })
    const selection = {
      tankId: 5, garage: null, paint: null,
      attachment: { key: 'test', names: {}, placements: { '5': { parts: [{
        file: 'parts/garage.glb', anchor: null, matrix: new THREE.Matrix4().toArray(),
        states: { battle: { file: 'parts/battle.glb' }, garage: { file: 'parts/garage.glb' } },
      }] } } },
    }
    expect(await host.select(selection)).toEqual({})
    const mesh = scene.getObjectByName('Glow_cylinder_battle') as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
    expect(mesh.geometry).toBe(geometry)
    expect(new THREE.Vector3().setFromMatrixPosition(mesh.matrix).y).toBe(2)
    expect(mesh.material.uniforms.uSprite.value).toBe(texture)
    expect(mesh.material.depthWrite).toBe(false)
    expect(await host.select({ ...selection, attachmentState: 'garage' })).toEqual({})
    expect(scene.getObjectByName('Glow_cylinder_battle')).toBeUndefined()
    host.dispose()
  })

  it('uses the authored scene and clips for a consolidated attachment', async () => {
    const scene = new THREE.Scene()
    const tank = new THREE.Group()
    scene.add(tank)
    const idle = new THREE.Group()
    const state = new THREE.Group()
    const prop = new THREE.Object3D()
    prop.name = 'prop'
    state.add(prop)
    state.userData.wotbPreviewAnimations = [1]
    const clip = (name: string, x: number) => new THREE.AnimationClip(name, 2, [
      new THREE.VectorKeyframeTrack('prop.position', [0, 2], [0, 0, 0, x, 0, 0]),
    ])
    models.set('/attachments/parts/shared.glb', {
      scene: idle, scenes: [idle, state], animations: [clip('other', 40), clip('active', 4)],
    })
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 5,
      paintAllowed: () => true, garageAllowed: () => false, disposeDetachedModel: vi.fn(),
    })
    const selection: AppearanceSelection = {
      tankId: 5, garage: null, paint: null, attachmentState: 'destroyed',
      attachment: { key: 'shared', names: {}, placements: { 5: { parts: [{
        file: 'parts/shared.glb', anchor: null, matrix: new THREE.Matrix4().toArray(),
        states: { battle: { scene: 0 }, destroyed: { scene: 1 } },
      }] } } },
    }
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    try {
      expect(await host.select(selection)).toEqual({})
      host.show()
      expect(idle.parent).toBe(null)
      expect(prop.getWorldPosition(new THREE.Vector3()).x).toBe(0)
      now.mockReturnValue(1500)
      host.show()
      expect(scene.getObjectByName('prop')).toBe(prop)
      expect(prop.position.x).toBeCloseTo(1)
    } finally {
      now.mockRestore()
      host.dispose()
    }
  })

  function rolloutHost() {
    const scene = new THREE.Scene()
    const tank = new THREE.Group()
    scene.add(tank)
    const release = vi.fn()
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 5,
      paintAllowed: () => true, garageAllowed: () => false, disposeDetachedModel: release,
    })
    return { host, scene, tank, release }
  }

  it('switches one registration from a legacy state file to a shared scene and back without changing the replay counter', async () => {
    const { host, scene, tank } = rolloutHost()
    const old = new THREE.Group()
    const idle = new THREE.Group()
    const active = new THREE.Group()
    models.set('/attachments/parts/legacy-battle.glb', old)
    models.set('/attachments/parts/combined.glb', { scene: idle, scenes: [idle, active] })
    const select = (file: string, battle: { file: string } | { scene: number }) => host.select({
      tankId: 5, garage: null, paint: null, attachmentState: 'battle',
      attachment: { key: 'unchanged', names: {}, placements: { 5: { parts: [{
        file, anchor: null, matrix: new THREE.Matrix4().toArray(), states: { battle },
      }] } } },
    })
    const legacy = () => select('parts/legacy.glb', { file: 'parts/legacy-battle.glb' })
    const mounted = (model: THREE.Group) => scene.getObjectById(model.id) === model
    try {
      expect(await legacy()).toEqual({})
      expect(mounted(old)).toBe(true)
      expect(await select('parts/combined.glb', { scene: 1 })).toEqual({})
      expect([old, idle, active].map(mounted)).toEqual([false, false, true])
      expect(await legacy()).toEqual({})
      expect([old, idle, active].map(mounted)).toEqual([true, false, false])
      expect(await select('parts/combined.glb', { file: 'parts/legacy-battle.glb', scene: 1 }))
        .toEqual({ attachment: 'unsupported' })
      expect(scene.children).toEqual([tank])
    } finally {
      host.dispose()
    }
  })

  it('uses the same variant index for file and consolidated scene representations', () => {
    const parts = [
      { file: 'parts/shared.glb', variantScenes: [0, 1], anchor: 'turret_01', matrix: [] },
      { file: 'parts/old0.glb', variants: ['parts/old0.glb', 'parts/old1.glb'], anchor: 'turret_02', matrix: [] },
    ]
    expect(attachmentVariants(parts, () => 0.99)).toEqual([
      { file: 'parts/shared.glb', scene: 1 }, { file: 'parts/old1.glb' },
    ])
  })

  it('keeps scene clip ownership exclusive and distinguishes legacy from empty lists', () => {
    const clips = ['idle', 'fire']
    expect(previewAnimations(clips, undefined)).toBe(clips)
    expect(previewAnimations(clips, [], true)).toEqual([])
    expect(previewAnimations(clips, [1], true)).toEqual(['fire'])
    for (const indices of [undefined, null, '1', [1, 1], [1, 2], [-1], [0.5]]) {
      expect(previewAnimations(clips, indices, true)).toBeNull()
    }
  })

  it('scopes identical attachment paths to the dataset and detaches invalid shared scenes', async () => {
    const { host, scene, tank } = rolloutHost()
    const path = '/attachments/parts/fixed.glb'
    const first = new THREE.Group()
    const second = new THREE.Group()
    const broken = new THREE.Group()
    const clips = [new THREE.AnimationClip('foreign', 1, [])]
    models.set('/v/one' + path, first)
    models.set('/v/two' + path, second)
    models.set('/v/broken' + path, { scene: first, scenes: [first, broken], animations: clips })
    const select = (base: string, index = 0) => {
      assetBase.mockReturnValue(base)
      return host.select({
        tankId: 5, garage: null, paint: null, attachment: { key: 'fixed', names: {}, placements: {
          5: { parts: [{ file: 'parts/fixed.glb', anchor: null, matrix: new THREE.Matrix4().toArray(),
            states: { battle: { scene: index } } }] },
        } },
      })
    }
    try {
      expect(await select('/v/one')).toEqual({})
      expect(scene.getObjectById(first.id)).toBe(first)
      expect(await select('/v/two')).toEqual({})
      expect(scene.getObjectById(first.id)).toBeUndefined()
      expect(scene.getObjectById(second.id)).toBe(second)
      expect(await select('/v/broken', 1)).toEqual({ attachment: 'unsupported' })
      expect(scene.children).toEqual([tank])
      expect(await select('/v/two', 4)).toEqual({ attachment: 'unsupported' })
      expect(scene.children).toEqual([tank])
    } finally {
      assetBase.mockReturnValue('')
      host.dispose()
    }
  })

  it('does not combine two variant selectors or fall back to a default on invalid indices', () => {
    const part = { file: 'shared.glb', anchor: null, matrix: [] }
    expect(attachmentVariants([{ ...part, variants: ['a.glb'], variantScenes: [0] }])).toEqual([])
    expect(attachmentVariants([{ ...part, variantScenes: [0, -1] }])).toEqual([])
    expect(attachmentVariants([{ ...part, states: { battle: { scene: 0.5 } } }], Math.random, 'battle')).toEqual([])
    expect(attachmentVariants([{ ...part, states: { shoot: { file: 'fire.glb' } } }], Math.random, 'battle')).toEqual([])
  })

  it('drops a candidate still loading when the previous placement is restored under the same key', async () => {
    const { host, scene, release } = rolloutHost()
    const old = new THREE.Group()
    const candidate = new THREE.Group()
    let finish!: (value: { scene: THREE.Group }) => void
    models.set('/attachments/slow-candidate.glb', new Promise(resolve => { finish = resolve }))
    models.set('/attachments/rollback.glb', old)
    const select = (file: string) => host.select({
      tankId: 5, garage: null, paint: null, attachment: { key: 'same', names: {}, placements: {
        5: { parts: [{ file, anchor: null, matrix: new THREE.Matrix4().toArray() }] },
      } },
    })
    try {
      const pending = select('slow-candidate.glb')
      expect(await select('rollback.glb')).toEqual({})
      finish({ scene: candidate })
      await pending
      expect(scene.getObjectById(old.id)).toBe(old)
      expect(scene.getObjectById(candidate.id)).toBeUndefined()
      expect(release).toHaveBeenCalledOnce()
    } finally {
      host.dispose()
    }
  })

  it('selects one attachment state for every anchor of the same item', () => {
    const parts = [
      { file: 'parts/a0.glb', variants: ['parts/a0.glb', 'parts/a1.glb', 'parts/a2.glb'], anchor: 'turret_01', matrix: [] },
      { file: 'parts/b0.glb', variants: ['parts/b0.glb', 'parts/b1.glb', 'parts/b2.glb'], anchor: 'turret_02', matrix: [] },
    ]
    expect(attachmentVariants(parts, () => 0).map(({ file }) => file)).toEqual(['parts/a0.glb', 'parts/b0.glb'])
    expect(attachmentVariants(parts, () => 0.99).map(({ file }) => file)).toEqual(['parts/a2.glb', 'parts/b2.glb'])
    expect(attachmentVariants([
      parts[0],
      { file: 'parts/static.glb', anchor: 'hull', matrix: [] },
    ], () => 0.99).map(({ file }) => file)).toEqual(['parts/a2.glb', 'parts/static.glb'])
  })

  it('never selects a state a longer sibling list does not share', () => {
    const parts = [
      { file: 'parts/a0.glb', variants: ['parts/a0.glb', 'parts/a1.glb', 'parts/a2.glb'], anchor: 'turret_01', matrix: [] },
      { file: 'parts/b0.glb', variants: ['parts/b0.glb', 'parts/b1.glb'], anchor: 'turret_02', matrix: [] },
    ]
    expect(attachmentVariants(parts, () => 0.99).map(({ file }) => file)).toEqual(['parts/a1.glb', 'parts/b1.glb'])
  })

  it('scopes registered choices to the vehicle and confines relative asset paths', () => {
    const items = [
      { key: 'valid', names: {}, kind: ['summer'], tankIds: [5] },
      { key: 'unrelated', names: {}, kind: ['winter'], tankIds: [7] },
      { key: 'attachment', names: {}, kind: ['customization'], tankIds: [5] },
    ]
    expect(camouflageChoices(items, 5).map(({ key }) => key)).toEqual(['valid'])
    expect(cosmeticPath('garage', 'my garage/scene.glb')).toBe('/garage/my%20garage/scene.glb')
    expect(() => cosmeticPath('garage', '../tank/5.json')).toThrow()
  })

  it('orders legendary preview states canonically', () => {
    const preset = { preview: { file: 'skins/states.glb', states: {
      destroyed: { scene: 2, partial: true }, garage: { scene: 0 }, shoot: { scene: 1 },
    } } }
    expect(camouflagePreviewStates(preset as NonNullable<CamoChoice['presets']>[string])).toEqual(['garage', 'destroyed', 'shoot'])
    expect(camouflagePreviewStates(undefined)).toEqual([])
    expect(camouflagePreviewStates({ preview: { file: 'plain.glb' } })).toEqual([])

  })

  it('collapses auction lots that repeat one numbered skin visual', () => {
    const names = { 'zh-Hans': { name: 'Försök %(camo_num)' }, en: { name: 'Trial %(camo_num)' } }
    const preview = { file: 'models/4481/skin4/model.glb' }
    const items = [
      { key: 'skin4', names, kind: ['summer'], tankIds: [4481], presets: { 4481: { preview } } },
      { key: 'skin4_1stauc_lot2', names, kind: ['summer'], tankIds: [4481], presets: { 4481: { preview } } },
      { key: 'skin4_1stauc_lot6', names, kind: ['summer'], tankIds: [4481], presets: { 4481: { preview } } },
    ]
    expect(camouflageChoices(items, 4481).map(({ key }) => key)).toEqual(['skin4'])
  })

  it('keeps registrations that differ in names or resolve to different previews', () => {
    const preview = { file: 'models/25105/bp/model.glb' }
    const items: CamoChoice[] = [
      { key: 'bp', names: { en: { name: 'Expedition' } }, kind: ['summer'], tankIds: [25105],
        presets: { 25105: { preview } } },
      { key: 'bp_2', names: {}, kind: ['summer'], tankIds: [25105], presets: { 25105: { preview } } },
      { key: 'renamed', names: { en: { name: 'Renamed' } }, kind: ['summer'], tankIds: [25105],
        presets: { 25105: { preview: { file: 'models/25105/other.glb' } } } },
      { key: 'failed', names: { en: { name: 'Trial' } }, kind: ['summer'], tankIds: [25105],
        presets: { 25105: { preview: { error: 'ValueError' } } } },
    ]
    expect(camouflageChoices(items, 25105).map(({ key }) => key)).toEqual(['bp', 'bp_2', 'renamed', 'failed'])
  })

  it('advances projected camouflage animation time on every show', async () => {
    const scene = new THREE.Scene()
    const tank = new THREE.Group()
    scene.add(tank)
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 5,
      paintAllowed: () => true, garageAllowed: () => false, disposeDetachedModel: vi.fn(),
    })
    paintUpdate.mockClear()
    const result = await host.select({
      tankId: 5, garage: null, attachment: null,
      paint: { key: 'animated', names: {}, kind: ['summer'], tankIds: [5] },
    })
    expect(result).toEqual({})
    host.show()
    expect(paintUpdate).toHaveBeenCalledTimes(1)
    expect(typeof paintUpdate.mock.calls[0][0]).toBe('number')
  })

  it('disposes the per-material particle frame tables and dedupes the shared atlas', () => {
    const fixture = {
      texture: 1, shape: 'disc', frames: [[0.1, 0.2, 0.3, 0.4, 0, 0.05, 0.9, 0.85]],
      count: 2, countVariation: 0, life: 1, lifeVariation: 0,
      radius: 1, innerRadius: 0, angleBase: 0, angleVariation: 0, range: 0,
      speed: 0, speedVariation: 0, size: [1, 1], sizeVariation: [0, 0],
      rotation: 0, rotationVariation: 0, spin: 0, blend: 'alpha',
      color: [1, 1, 1], alpha: 1, duration: 5, offset: 0,
      alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
    } as unknown as AmbientParticles
    const shared = new THREE.Texture()
    // Two orientation planes rebuild the material: each owns a fresh frame
    // table over the same shared atlas — exactly the leak precondition.
    const materials = [0, 1].map(() => makeParticleMaterial(fixture, shared, 2))
    expect(materials[0].uniforms.uFrameRects.value)
      .not.toBe(materials[1].uniforms.uFrameRects.value)
    const frameSpies = materials.map(material =>
      vi.spyOn(material.uniforms.uFrameRects.value as THREE.DataTexture, 'dispose'))
    const sharedSpy = vi.spyOn(shared, 'dispose')
    const frameData = new THREE.DataTexture(new Float32Array(4), 1, 1)
    const nestedPaths = new THREE.DataTexture(new Float32Array(4), 1, 1)
    const windNoise = new THREE.DataTexture(new Float32Array(4), 1, 1)
    const frameDataSpy = vi.spyOn(frameData, 'dispose')
    const nestedSpy = vi.spyOn(nestedPaths, 'dispose')
    const windSpy = vi.spyOn(windNoise, 'dispose')
    const spriteMaterial = new THREE.ShaderMaterial({ uniforms: {
      uSprite: { value: shared }, uFrameData: { value: frameData },
      uNestedPaths: { value: nestedPaths }, uWindNoise: { value: windNoise }, uTime: { value: 0 },
    } })
    const scenes = [new THREE.Group(), new THREE.Group()]
    const geometry = new THREE.PlaneGeometry(), skeleton = new THREE.Skeleton()
    const skeletonSpy = vi.spyOn(skeleton, 'dispose')
    const geometrySpy = vi.spyOn(geometry, 'dispose')
    for (const [index, scene] of scenes.entries()) {
      const model = new THREE.SkinnedMesh(geometry, materials[index])
      model.skeleton = skeleton
      scene.add(model, new THREE.Mesh(geometry, spriteMaterial))
    }
    disposeModelScenes(scenes, disposeObject3D)
    expect(geometrySpy).toHaveBeenCalledOnce()
    expect(skeletonSpy).toHaveBeenCalledOnce()
    for (const spy of frameSpies) expect(spy.mock.calls).toHaveLength(1)
    expect(frameDataSpy.mock.calls).toHaveLength(1)
    expect(nestedSpy.mock.calls).toHaveLength(1)
    expect(windSpy.mock.calls).toHaveLength(1)
    expect(sharedSpy.mock.calls).toHaveLength(1)
  })

  it('defers adding attachment scenes until particle setup completes and rolls back if superseded', async () => {
    const scene = new THREE.Scene()
    const tank = new THREE.Group()
    scene.add(tank)
    const addSpy = vi.spyOn(scene, 'add')
    const disposeDetachedModel = vi.fn()
    const staleAttachment = new THREE.Group()
    const entry = {
      texture: 0, frames: [[0, 0, 1, 1, 0, 0, 1, 1]], position: [0, 0, 0], size: [2, 2],
      color: [1, 1, 1], duration: 2, life: 2, start: 0, end: 2, fps: 0, offset: 0,
      axes: 'camera', blend: 'alpha', alpha: 1, loopFrames: false, blendFrames: false,
    }
    staleAttachment.userData.ambientSprites = [entry]
    let resolveTex!: (t: THREE.Texture) => void
    const parser = { getDependency: vi.fn(() => new Promise<THREE.Texture>(resolve => { resolveTex = resolve })) }
    models.set('/attachments/parts/slow.glb', { scene: staleAttachment, parser })
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 5,
      paintAllowed: () => true, garageAllowed: () => false, disposeDetachedModel,
    })
    const pending = host.select({
      tankId: 5, garage: null, paint: null,
      attachment: { key: 'slow', names: {}, placements: { '5': { parts: [
        { file: 'parts/slow.glb', anchor: null, matrix: new THREE.Matrix4().toArray() },
      ] } } },
    })
    await vi.waitFor(() => expect(parser.getDependency).toHaveBeenCalledTimes(1))
    // Scene has NOT been mounted while async particle setup is still pending.
    expect(addSpy).not.toHaveBeenCalled()
    // Supersede by clearing attachment before particle setup finishes.
    await host.select({ tankId: 5, garage: null, paint: null, attachment: null })
    resolveTex(new THREE.Texture())
    await pending
    expect(addSpy).not.toHaveBeenCalled()
    expect(disposeDetachedModel).toHaveBeenCalled()
    host.dispose()
  })
})
