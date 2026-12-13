import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { assetProvider } from '../assetProvider.js'
import { attachmentPreviewStates, attachmentVariants, camouflagePreviewStates, cosmeticPath, selectAppearancePreviewState } from './appearance.js'
import type { AppearanceResult, AppearanceSelection, GarageChoice } from './appearance.js'
import { createProjectedPaintLoader } from './projectedPaint.js'
import { setupAttachmentAnimation, setupCosmeticMotion } from './cosmeticMotion.js'
import { setupParticleEffects } from './cosmeticParticles.js'
import { setupCosmeticVisibility } from './cosmeticVisibility.js'
import { setupAttachmentMaterials } from './attachmentMaterials.js'
import type { Motion } from './cosmeticMotion.js'
import { createParticleDepth } from '../particleDepth.js'
import { applyMaterialTextureAnisotropy } from '../sceneryMaterials.js'
import { configureGarageLighting, loadGarageLightRig } from './garageLighting.js'
import type { GarageLightRig } from './garageLighting.js'

export function garageViewMatrix(anchor: GarageChoice['anchor']): THREE.Matrix4 {
  const { translation, rotation, scale } = anchor
  if (translation.length !== 3 || rotation.length !== 4 || scale.length !== 3
      || ![...translation, ...rotation, ...scale].every(Number.isFinite)
      || !rotation.some(Boolean) || scale.some(value => value === 0)) {
    throw new Error('Invalid garage placement')
  }
  const quaternion = new THREE.Quaternion().fromArray(rotation).normalize()
  return new THREE.Matrix4().compose(
    new THREE.Vector3().fromArray(translation), quaternion, new THREE.Vector3().fromArray(scale),
  ).invert()
}

const PARTICLE_ROOT_NAMES = new Set(['AmbientParticles', 'AmbientSprites', 'AttachmentMeshParticles', 'AttachmentParticleStripes'])
function collectParticleRoots(root: THREE.Object3D): THREE.Object3D[] {
  const roots: THREE.Object3D[] = []
  root.traverse(node => { if (PARTICLE_ROOT_NAMES.has(node.name)) roots.push(node) })
  return roots
}

type PaintPreview = { scene: number; replay: number; partial?: boolean }
type Layer = {
  show(active: boolean): void
  update?: (now: number) => void
  selectPreview?: (preview: PaintPreview) => Promise<Outcome>
  dispose(): void
  softMaterials?: THREE.ShaderMaterial[]
  particleRoots?: THREE.Object3D[]
}
type Outcome = 'unsupported' | 'error' | undefined
type LoadedLayer = { layer: Layer; partial?: boolean; bounds?: THREE.Sphere; lighting?: GarageLightRig }

function legendaryPose(tank: THREE.Object3D, skin: THREE.Object3D) {
  // The exporter places body nodes with geometry baked in native tank space
  // below a single DAVA-to-glTF basis node. Drive those nodes with the live rig.
  const basis = skin.children[0]
  const links = new Map<THREE.Object3D, { source: THREE.Object3D; rest: THREE.Matrix4 }>()
  if (basis && skin.children.length === 1) {
    skin.updateWorldMatrix(true, true)
    const inverseBasis = basis.matrixWorld.clone().invert()
    basis.traverse(target => {
      const anchor = target.userData.wotb?.poseAnchor
        ?? (/^(?:turret_\d+|gun_\d+(?:_mask)?)$/u.test(target.name) ? target.name : null)
      const source = anchor ? tank.getObjectByName(anchor) : undefined
      if (!source) return
      target.matrixAutoUpdate = false
      links.set(target, { source, rest: new THREE.Matrix4().multiplyMatrices(inverseBasis, target.matrixWorld) })
    })
  }
  return {
    anchorVisible: (node: THREE.Object3D) => links.get(node)?.source.visible ?? true,
    sync() {
      for (const [target, { source, rest }] of links) {
        source.updateWorldMatrix(true, false)
        target.parent!.updateWorldMatrix(true, false)
        target.matrix.copy(target.parent!.matrixWorld).invert().multiply(source.matrixWorld).multiply(rest)
        target.matrixWorldNeedsUpdate = true
        target.visible = source.visible
      }
    },
  }
}

export function createAppearanceScene(deps: {
  getScene: () => THREE.Scene
  getTank: () => THREE.Object3D | null
  getTankId: () => number | null
  disposeDetachedModel: (scene: THREE.Object3D) => void
  paintAllowed: () => boolean
  garageAllowed: () => boolean
  textureAnisotropy?: () => number
  setGarageLighting?: (active: boolean, lighting?: GarageLightRig) => void
}) {
  const paintLoader = createProjectedPaintLoader(deps.textureAnisotropy)
  const loader = new GLTFLoader()
  const particleDepth = createParticleDepth()
  function slot() {
    let key: string | null = null
    let layer: Layer | null = null
    let bounds: THREE.Sphere | undefined
    let lighting: GarageLightRig | undefined
    let pending: Promise<Outcome> = Promise.resolve(undefined)
    let epoch = 0
    function clear() {
      epoch += 1; key = null; layer?.dispose(); layer = null
      bounds = undefined; lighting = undefined; pending = Promise.resolve(undefined)
    }
    return {
      clear, getBounds: () => bounds, getLighting: () => lighting,
      getSoftMaterials: () => layer?.softMaterials ?? [],
      getParticleRoots: () => layer?.particleRoots ?? [],
      show(active: boolean, now?: number) { layer?.show(active); if (active && now !== undefined) layer?.update?.(now) },
      select(next: string, load: (isCurrent: () => boolean) => Promise<LoadedLayer | null>, preview?: PaintPreview) {
        if (key !== next) {
          clear(); key = next
          const stamp = epoch
          pending = load(() => stamp === epoch).then(value => {
            if (stamp !== epoch) { value?.layer.dispose(); return undefined }
            if (!value) return 'unsupported'
            layer = value.layer; bounds = value.bounds; lighting = value.lighting
            return value.partial ? 'unsupported' : undefined
          }).catch(() => { if (stamp !== epoch) return undefined; key = null; return 'error' })
        }
        if (!preview) return pending
        const stamp = epoch
        return pending.then(status => stamp === epoch && layer?.selectPreview ? layer.selectPreview(preview) : status)
      },
    }
  }
  const paint = slot()
  const attachment = slot()
  const garage = slot()
  let activeLegendary: THREE.Object3D | null = null
  function sceneLayer(scene: THREE.Object3D, lighting?: GarageLightRig, inactive: THREE.Object3D[] = []): Layer {
    scene.visible = false
    deps.getScene().add(scene)
    return {
      show(active) { scene.visible = active },
      dispose() {
        scene.removeFromParent()
        lighting?.dispose()
        deps.disposeDetachedModel(scene)
        inactive.forEach(deps.disposeDetachedModel)
      },
    }
  }
  async function load(dir: string, file: string) {
    const gltf = await loader.loadAsync(assetProvider.url(cosmeticPath(dir, file)))
    const { scene: model, parser, animations = [] } = gltf
    const scenes = gltf.scenes?.length ? gltf.scenes : [model]
    const anisotropy = deps.textureAnisotropy?.() ?? 1
    if (deps.textureAnisotropy) for (const scene of scenes) applyMaterialTextureAnisotropy(scene, anisotropy)
    if (dir === 'garage') {
      try {
        await configureGarageLighting(model, index => parser.getDependency('texture', index), anisotropy)
      } catch (error) {
        deps.disposeDetachedModel(model)
        throw error
      }
    } else for (const scene of scenes) scene.traverse(node => {
      const mesh = node as THREE.Mesh
      if (mesh.isMesh) mesh.castShadow = mesh.receiveShadow = true
    })
    return { model, parser, animations, scenes }
  }
  function legendaryLayer(tank: THREE.Object3D, asset: Awaited<ReturnType<typeof load>>): Layer {
    const prepared = new Map<number, Awaited<ReturnType<typeof prepare>>>()
    const loading = new Map<number, ReturnType<typeof prepare>>()
    const materials = new Set<THREE.Material>()
    let active: Awaited<ReturnType<typeof prepare>> | undefined
    let requested: PaintPreview | undefined
    let selection = Promise.resolve<Outcome>(undefined)

    async function prepare(skin: THREE.Object3D) {
      const particles = await setupParticleEffects(skin, asset.parser)
      const skeleton = setupAttachmentAnimation(skin, asset.animations)
      const motion = setupCosmeticMotion(skin)
      setupAttachmentMaterials(skin, materials)
      const pose = legendaryPose(tank, skin)
      const applyVisibility = setupCosmeticVisibility(skin, pose.anchorVisible)
      let tankWasVisible = false
      function restoreTank() {
        if (activeLegendary !== skin) return
        activeLegendary = null
        tank.visible = tankWasVisible
      }
      let begin: number | undefined
      return {
        skin,
        softMaterials: particles?.softMaterials,
        particleRoots: particles ? collectParticleRoots(skin) : undefined,
        attach() { skin.visible = false; deps.getScene().add(skin) },
        detach() { restoreTank(); skin.removeFromParent() },
        show(visible: boolean) {
          if (visible) {
            pose.sync()
            if (activeLegendary !== skin) tankWasVisible = tank.visible
            tank.visible = false; activeLegendary = skin
          } else restoreTank()
          skin.visible = visible
        },
        restart() { begin = undefined; particles?.restart(); skeleton?.restart() },
        update(now: number) {
          begin ??= now; particles?.update(now); skeleton?.update(now)
          const elapsed = now - begin
          motion?.update(elapsed); applyVisibility(elapsed)
          const hideAt = skin.userData.wotbAttachmentHideAt
          if (typeof hideAt === 'number' && Number.isFinite(hideAt) && hideAt >= 0) skin.visible &&= elapsed < hideAt
        },
        dispose() { skeleton?.dispose(); motion?.dispose(); particles?.dispose() },
      }
    }

    function release() {
      for (const frame of prepared.values()) frame.dispose()
      for (const scene of asset.scenes) deps.disposeDetachedModel(scene)
    }

    return {
      get softMaterials() { return active?.softMaterials },
      get particleRoots() { return active?.particleRoots },
      selectPreview(preview) {
        if (requested?.scene === preview.scene && requested.replay === preview.replay
            && requested.partial === preview.partial) return selection
        requested = preview
        const skin = asset.scenes[preview.scene]
        if (!skin) {
          active?.detach()
          active = undefined
          selection = Promise.resolve('unsupported')
          return selection
        }
        const ready = prepared.get(preview.scene)
        let frame = loading.get(preview.scene)
        if (!frame) {
          frame = ready ? Promise.resolve(ready) : prepare(skin).then(value => {
            prepared.set(preview.scene, value)
            return value
          }).finally(() => loading.delete(preview.scene))
          if (!ready) loading.set(preview.scene, frame)
        }
        selection = frame.then(value => {
          if (requested !== preview) return undefined
          if (active !== value) {
            active?.detach()
            active = value
            active.attach()
          }
          active.restart()
          return preview.partial || skin.userData.wotbCosmeticsPartial === true ? 'unsupported' : undefined
        }).catch(() => {
          if (requested !== preview) return undefined
          requested = undefined
          active?.detach()
          active = undefined
          return 'error'
        })
        return selection
      },
      show(visible) { active?.show(visible) },
      update(now) { active?.update(now) },
      dispose() {
        requested = undefined
        active?.detach()
        active = undefined
        // In-flight scenes still use the same GLB resources while building effects.
        if (loading.size) void Promise.allSettled(loading.values()).then(release)
        else release()
      },
    }
  }
  function show() {
    const visual = deps.paintAllowed()
    const now = performance.now() / 1000
    paint.show(visual, now)
    attachment.show(visual, now)
    const showGarage = deps.garageAllowed()
    garage.show(showGarage)
    deps.setGarageLighting?.(showGarage && !!garage.getBounds(), showGarage ? garage.getLighting() : undefined)
  }
  function clearTank() {
    paint.clear()
    attachment.clear()
  }
  function garageFarPlane(camera: THREE.PerspectiveCamera, minimum: number) {
    const bounds = deps.garageAllowed() ? garage.getBounds() : undefined
    return bounds ? Math.max(minimum, bounds.center.distanceTo(camera.position) + bounds.radius) : minimum
  }
  let restoreAfterRender: (() => void) | null = null
  function clearAfterRenderHook() { restoreAfterRender?.(); restoreAfterRender = null }
  function dispose() {
    clearAfterRenderHook()
    clearTank()
    garage.clear()
    particleDepth.dispose()
  }
  async function select(selection: AppearanceSelection): Promise<AppearanceResult> {
    const tank = deps.getTank()
    const { tankId, garage: garageChoice, paint: paintChoice, attachment: attachmentChoice } = selection
    if (!tank || Number(deps.getTankId()) !== tankId) return {}
    const work: [keyof AppearanceResult, Promise<Outcome>][] = []
    if (garageChoice) {
      work.push(['garage', garage.select(garageChoice.id, async (isCurrent) => {
        const matrix = garageViewMatrix(garageChoice.anchor)
        const { model: scene, parser } = await load('garage', garageChoice.file)
        let lighting: GarageLightRig | undefined
        try {
          const data = parser?.json.asset?.extras?.wotbGarageLighting
          lighting = await loadGarageLightRig(scene, data, index => parser.getDependency('texture', index),
            garageChoice.anchor.translation, matrix)
        } catch (error) {
          deps.disposeDetachedModel(scene)
          throw error
        }
        if (!isCurrent()) { lighting?.dispose(); deps.disposeDetachedModel(scene); return null }
        scene.applyMatrix4(matrix)
        const box = new THREE.Box3().setFromObject(scene)
        return {
          layer: sceneLayer(scene, lighting),
          bounds: box.isEmpty() ? undefined : box.getBoundingSphere(new THREE.Sphere()),
          lighting,
        }
      })])
    } else garage.clear()
    if (paintChoice) {
      const preset = paintChoice.presets?.[tankId]
      const state = selectAppearancePreviewState(camouflagePreviewStates(preset), !!garageChoice, selection.paintState)
      const stateEntry = state ? preset?.preview.states?.[state] : undefined
      const file = preset?.preview.file
      work.push(['paint', paint.select(JSON.stringify([paintChoice.key, file]), async () => {
        if (!preset) {
          const projected = await paintLoader(tank, tankId, paintChoice.key)
          return projected
            ? { layer: { show: projected.setActive, update: projected.update, dispose: projected.dispose },
                partial: projected.partial }
            : null
        }
        if (!file) return null
        return { layer: legendaryLayer(tank, await load('camouflage', file)) }
      }, file ? {
        scene: stateEntry?.scene ?? 0,
        replay: selection.paintReplay ?? 0,
        partial: stateEntry?.partial,
      } : undefined)])
    } else paint.clear()
    if (attachmentChoice) {
      const placement = attachmentChoice.placements[tankId]
      const states = attachmentPreviewStates(placement?.parts ?? [])
      const state = selectAppearancePreviewState(states, !!garageChoice, selection.attachmentState)
      const keepsSelectedGarage = state === undefined || state === 'idle' || state === 'alarm-clock'
      const inGarage = state === 'garage' || (keepsSelectedGarage && !!garageChoice)
      work.push(['attachment', attachment.select(JSON.stringify([attachmentChoice.key, state, inGarage, selection.attachmentReplay ?? 0]), async (isCurrent) => {
        if (!placement || placement.error || !placement.parts?.length) return null
        const parts = inGarage ? placement.parts : placement.parts.filter(part => !part.hangarOnly)
        const variants = attachmentVariants(parts)
        const stateAssets = parts.map(part => state && part.states?.[state])
        const slots = parts.map((part, index) => {
          const anchor = part.anchor === null ? tank : tank.getObjectByName(part.anchor)
          if (!anchor || part.matrix.length !== 16 || !part.matrix.every(Number.isFinite)) return null
          const asset = stateAssets[index]
          const variant = asset
            ? ('file' in asset ? { file: asset.file } : { file: part.file, scene: asset.scene })
            : variants[index]
          return { anchor, ...variant, local: new THREE.Matrix4().fromArray(part.matrix) }
        })
        if (slots.some(slot => !slot)) return null
        const attached = await Promise.allSettled(slots.map(async slot => {
          const { model, scenes, animations, parser } = await load('attachments', slot!.file)
          const selected = slot!.scene === undefined ? model : scenes[slot!.scene]
          if (!selected) {
            scenes.forEach(deps.disposeDetachedModel)
            return null
          }
          const mount = new THREE.Group()
          mount.matrixAutoUpdate = false
          mount.add(selected)
          return { ...slot!, mount, model: selected, animations, parser, inactive: scenes.filter(scene => scene !== selected) }
        }))
        const loaded = attached.flatMap(entry => entry.status === 'fulfilled' && entry.value ? [entry.value] : [])
        if (loaded.length !== slots.length) {
          for (const { mount, inactive } of loaded) {
            deps.disposeDetachedModel(mount)
            inactive.forEach(deps.disposeDetachedModel)
          }
          if (attached.some(entry => entry.status === 'rejected')) throw new Error('Attachment load failed')
          return null
        }
        const scene = new THREE.Group()
        loaded.forEach(({ mount }) => scene.add(mount))
        const inactive = loaded.flatMap(part => part.inactive)
        let motion: Motion | null = null
        let effects: Awaited<ReturnType<typeof setupParticleEffects>>[] = []
        let skeletons: NonNullable<ReturnType<typeof setupAttachmentAnimation>>[] = []
        let applyVisibility!: ReturnType<typeof setupCosmeticVisibility>
        let layer: Layer | null = null
        const rollback = () => {
          skeletons.forEach(animation => animation.dispose())
          motion?.dispose()
          effects.forEach(effect => effect?.dispose())
          if (layer) layer.dispose()
          else { deps.disposeDetachedModel(scene); inactive.forEach(deps.disposeDetachedModel) }
        }
        try {
          motion = setupCosmeticMotion(scene)
          setupAttachmentMaterials(scene)
          const settled = await Promise.allSettled(loaded.map(({ model, parser }) => setupParticleEffects(model, parser)))
          effects = settled.flatMap(entry => entry.status === 'fulfilled' ? [entry.value] : [])
          const failed = settled.find(entry => entry.status === 'rejected')
          if (failed) throw failed.reason
          skeletons = loaded.flatMap(({ model, animations }) => {
            const animation = setupAttachmentAnimation(model, animations)
            return animation ? [animation] : []
          })
          applyVisibility = setupCosmeticVisibility(scene)
          if (!isCurrent()) { rollback(); return null }
          layer = sceneLayer(scene, undefined, inactive)
        } catch (error) { rollback(); throw error }
        const attachedLayer = layer
        const particleRoots = collectParticleRoots(scene)
        let begin: number | undefined
        return { layer: {
          softMaterials: effects.flatMap(effect => effect?.softMaterials ?? []),
          particleRoots,
          show(active) {
            attachedLayer.show(active)
            if (!active) return
            for (const { anchor, mount, local } of loaded) {
              anchor.updateWorldMatrix(true, false)
              mount.matrix.multiplyMatrices(anchor.matrixWorld, local)
              mount.matrixWorldNeedsUpdate = true
              // The tank root itself is hidden for a static legendary model.
              // Its configured turret and gun nodes still determine slot validity.
              mount.visible = true
              for (let parent: THREE.Object3D | null = anchor; parent && parent !== tank; parent = parent.parent) {
                if (!parent.visible) { mount.visible = false; break }
              }
            }
          },
          update(now) {
            motion?.update(now)
            effects.forEach(effect => effect?.update(now))
            begin ??= now
            for (const { model } of loaded) {
              const hideAt = model.userData.wotbAttachmentHideAt
              if (typeof hideAt === 'number' && Number.isFinite(hideAt) && hideAt >= 0) {
                model.visible = now - begin < hideAt
              }
            }
            applyVisibility(now - begin)
            skeletons.forEach(animation => animation.update(now))
          },
          dispose: rollback,
        }, partial: placement.partial || parts.some((part, index) => (stateAssets[index]?.partial ?? part.partial) === true) }
      })])
    } else attachment.clear()
    const results: AppearanceResult = {}
    await Promise.all(work.map(async ([kind, promise]) => {
      const status = await promise
      if (status) results[kind] = status
    }))
    return results
  }
  return {
    show, select, clearTank, dispose, garageFarPlane,
    captureAttachmentDepth(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera) {
      clearAfterRenderHook()
      const scene = deps.getScene()
      const materials = deps.paintAllowed() ? [...paint.getSoftMaterials(), ...attachment.getSoftMaterials()] : []
      const excludedRoots = deps.paintAllowed() ? [...paint.getParticleRoots(), ...attachment.getParticleRoots()] : []
      particleDepth.capture(renderer, scene, camera, materials, excludedRoots)
      if (!materials.length) return
      const prev = scene.onAfterRender
      const restore = () => { if (scene.onAfterRender === wrapped) scene.onAfterRender = prev }
      const wrapped: typeof scene.onAfterRender = (...args) => {
        restore()
        restoreAfterRender = null
        particleDepth.unbind()
        prev.apply(scene, args)
      }
      scene.onAfterRender = wrapped
      restoreAfterRender = restore
    },
    unbindAttachmentDepth() { clearAfterRenderHook(); particleDepth.unbind() },
    hasGarage: () => deps.garageAllowed() && !!garage.getBounds(),
    getVisualModel: () => activeLegendary ?? deps.getTank(),
  }
}
