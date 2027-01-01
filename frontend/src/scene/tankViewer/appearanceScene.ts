import { disposeModelScenes, type DisposeModel } from '../materialDispose.js'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { assetProvider } from '../assetProvider.js'
import {
  attachmentInGarage, attachmentPartial, attachmentPreviewStates, attachmentVariants, camouflagePreviewStates,
  cosmeticPath, previewAnimations, selectAppearancePreviewState,
} from './appearance.js'
import type { AppearanceResult, AppearanceSelection } from './appearance.js'
import { createProjectedPaintLoader } from './projectedPaint.js'
import { setupAttachmentAnimation, setupCosmeticMotion } from './cosmeticMotion.js'
import { setupParticleEffects } from './cosmeticParticles.js'
import { setupCosmeticFades } from './cosmeticFades.js'
import { validRestPreview } from './restPreview.js'
import { validIdleAlarm } from './idleAlarm.js'
import { validDestroyedIdle } from './destroyedIdle.js'
import { idlePlan } from './idlePreview.js'
import { setupCosmeticVisibility } from './cosmeticVisibility.js'
import { setupAttachmentMaterials } from './attachmentMaterials.js'
import type { Motion } from './cosmeticMotion.js'
import { createParticleDepth } from '../particleDepth.js'
import { applyMaterialTextureAnisotropy } from '../sceneryMaterials.js'
import { prepareGarageScene } from './garageScene.js'
import type { GarageLightRig } from './garageLighting.js'

type ParticleEffects = NonNullable<Awaited<ReturnType<typeof setupParticleEffects>>>
type PaintPreview = { scene: number; replay: number; partial?: boolean; destroyedBase?: number }
type Layer = {
  show(active: boolean): void
  update?: (now: number) => void
  observeTurret?: (now: number) => void
  selectPreview?: (preview: PaintPreview) => Promise<Outcome>
  dispose(): void
  effects?: ParticleEffects[]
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

function paintPreview(selection: AppearanceSelection) {
  const preset = selection.paint?.presets?.[selection.tankId]
  const state = selectAppearancePreviewState(camouflagePreviewStates(preset), !!selection.garage, selection.paintState)
  const stateEntry = state ? preset?.preview.states?.[state] : undefined
  const sceneIndex = preset?.preview.states === undefined ? 0 : stateEntry?.scene
  const destroyedBase = state === 'destroyed-idle' ? preset?.preview.states?.destroyed?.scene : undefined
  return { preset, stateEntry, sceneIndex, destroyedBase, file: preset?.preview.file }
}

export function createAppearanceScene(deps: {
  getScene: () => THREE.Scene
  getTank: () => THREE.Object3D | null
  getTankId: () => number | null
  getTurretDeg?: () => number
  disposeDetachedModel: DisposeModel
  paintAllowed: () => boolean
  garageAllowed: () => boolean
  textureAnisotropy?: () => number
  setGarageLighting?: (active: boolean, lighting?: GarageLightRig) => void
}) {
  let base = assetProvider.datasetKey()
  let paintLoader = createProjectedPaintLoader(deps.textureAnisotropy)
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
      getEffects: () => layer?.effects ?? [],
      show(active: boolean, now?: number) {
        layer?.show(active)
        if (now === undefined) return
        if (active) layer?.update?.(now)
        else layer?.observeTurret?.(now)
      },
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
  function sceneLayer(scene: THREE.Object3D, inactive: THREE.Object3D[]): Layer {
    scene.visible = false
    deps.getScene().add(scene)
    return {
      show(active) { scene.visible = active },
      dispose() {
        scene.removeFromParent()
        disposeModelScenes([scene, ...inactive], deps.disposeDetachedModel)
      },
    }
  }
  async function load(dir: string, file: string) {
    const gltf = await loader.loadAsync(assetProvider.url(cosmeticPath(dir, file)))
    const { scene: model, parser, animations = [] } = gltf
    const scenes = gltf.scenes?.length ? gltf.scenes : [model]
    const anisotropy = deps.textureAnisotropy?.() ?? 1
    if (deps.textureAnisotropy) for (const scene of scenes) applyMaterialTextureAnisotropy(scene, anisotropy)
    if (dir !== 'garage') for (const scene of scenes) scene.traverse(node => {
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

    async function prepare(skin: THREE.Object3D, clips: THREE.AnimationClip[]) {
      const particles = await setupParticleEffects(skin, asset.parser)
      const skeleton = setupAttachmentAnimation(skin, clips, deps.getTurretDeg)
      const motion = setupCosmeticMotion(skin)
      const fades = setupCosmeticFades(skin)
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
        partial: fades.partial || skeleton?.partial,
        observeTurret: skeleton?.observeTurret,
        effects: particles ? [particles] : [],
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
          begin ??= now; skeleton?.update(now); particles?.update(now, skeleton?.sample)
          const elapsed = now - begin
          motion?.update(elapsed); fades.update(elapsed); applyVisibility(elapsed)
          const hideAt = skin.userData.wotbAttachmentHideAt
          if (typeof hideAt === 'number' && Number.isFinite(hideAt) && hideAt >= 0) skin.visible &&= elapsed < hideAt
        },
        dispose() { skeleton?.dispose(); fades.dispose(); motion?.dispose() },
      }
    }

    function release() {
      for (const frame of prepared.values()) frame.dispose()
      disposeModelScenes(asset.scenes, deps.disposeDetachedModel)
    }

    return {
      get effects() { return active?.effects },
      selectPreview(preview) {
        if (requested?.scene === preview.scene && requested.replay === preview.replay
            && requested.partial === preview.partial && requested.destroyedBase === preview.destroyedBase) return selection
        requested = preview
        const skin = Number.isSafeInteger(preview.scene) ? asset.scenes[preview.scene] : undefined
        // Older multi-scene paints have per-node names but no explicit clip list.
        const clips = skin && previewAnimations(asset.animations, skin.userData.wotbPreviewAnimations)
        if (!skin || !clips || !validDestroyedIdle(asset.scenes, preview, clips)) {
          active?.detach()
          active = undefined
          selection = Promise.resolve('unsupported')
          return selection
        }
        const ready = prepared.get(preview.scene)
        let frame = loading.get(preview.scene)
        if (!frame) {
          frame = ready ? Promise.resolve(ready) : prepare(skin, clips).then(value => {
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
          return preview.partial || value.partial || value.effects.some(effect => effect.partial)
            || skin.userData.wotbCosmeticsPartial === true ? 'unsupported' : undefined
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
      observeTurret(now) { active?.observeTurret?.(now) },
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
  function show(now = performance.now() / 1000) {
    const visual = deps.paintAllowed()
    paint.show(visual, now)
    attachment.show(visual, now)
    const showGarage = deps.garageAllowed()
    garage.show(showGarage, now)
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
  function dispose() {
    clearTank()
    garage.clear()
    particleDepth.dispose()
  }
  function selectPaint(selection: AppearanceSelection, tank: THREE.Object3D, paintChoice: NonNullable<AppearanceSelection['paint']>) {
    const { tankId } = selection
    const { preset, stateEntry, sceneIndex, destroyedBase, file } = paintPreview(selection)
    return paint.select(JSON.stringify([base, tankId, paintChoice.key, file]), async () => {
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
      scene: sceneIndex ?? -1, destroyedBase,
      replay: selection.paintReplay ?? 0,
      partial: stateEntry?.partial ?? preset?.preview.partial,
    } : undefined)
  }

  async function select(selection: AppearanceSelection): Promise<AppearanceResult> {
    const tank = deps.getTank()
    const { tankId, garage: garageChoice, paint: paintChoice, attachment: attachmentChoice } = selection
    if (!tank || Number(deps.getTankId()) !== tankId) return {}
    const work: [keyof AppearanceResult, Promise<Outcome>][] = []
    const nextBase = assetProvider.datasetKey()
    if (nextBase !== base) {
      // Projected paint keeps a per-loader catalogue and texture path table.
      base = nextBase
      paintLoader = createProjectedPaintLoader(deps.textureAnisotropy)
    }
    if (garageChoice) {
      work.push(['garage', garage.select(JSON.stringify([base, garageChoice.id, garageChoice.file]), async (isCurrent) => {
        const asset = await load('garage', garageChoice.file)
        return prepareGarageScene(asset, garageChoice.anchor, deps, isCurrent)
      })])
    } else garage.clear()
    if (paintChoice) {
      work.push(['paint', selectPaint(selection, tank, paintChoice)])
    } else paint.clear()
    if (attachmentChoice) {
      const placement = attachmentChoice.placements[tankId]
      const states = attachmentPreviewStates(placement?.parts ?? [])
      const state = selectAppearancePreviewState(states, !!garageChoice, selection.attachmentState)
      const inGarage = attachmentInGarage(state, !!garageChoice)
      const choice = selection.attachmentVariant
      const idle = selection.attachmentIdleChoice
      const identity = JSON.stringify([base, tankId, attachmentChoice.key, state, inGarage,
        selection.attachmentReplay ?? 0, { choice, speed: selection.attachmentSpeedKmh, idle }, placement])
      work.push(['attachment', attachment.select(identity, async (isCurrent) => {
        if (!placement || placement.error || !placement.parts?.length) return null
        const parts = inGarage ? placement.parts : placement.parts.filter(part => !part.hangarOnly)
        if (selection.attachmentState === 'idle-alternate' && state !== 'idle-alternate') return null
        if (idle !== undefined && (!state || !parts.some(part => part.states?.[state]?.idlePreview === true))) return null
        const variants = attachmentVariants(parts, Math.random, state, choice)
        if (variants.length !== parts.length) return null
        const slots = parts.map((part, index) => {
          const anchor = part.anchor === null ? tank : tank.getObjectByName(part.anchor)
          if (!anchor || part.matrix.length !== 16 || !part.matrix.every(Number.isFinite)) return null
          return { anchor, part, ...variants[index], local: new THREE.Matrix4().fromArray(part.matrix) }
        })
        if (slots.some(slot => !slot)) return null
        const attached = await Promise.allSettled(slots.map(async slot => {
          const { model, scenes, animations, parser } = await load('attachments', slot!.file)
          const selected = slot!.scene === undefined ? model : scenes[slot!.scene]
          const indices = selected?.userData.wotbPreviewAnimations
          const clips = previewAnimations(animations, indices, slot!.scene !== undefined && scenes.length > 1)
          const plan = selected && clips && idlePlan(selected, clips, slot!.part, state, idle)
          if (!selected || !clips || plan === false
              || !validRestPreview(selected, clips, slot!.part, state, scenes.length)
              || !validIdleAlarm(selected, clips, slot!.part, state, scenes.length)) {
            disposeModelScenes(scenes, deps.disposeDetachedModel)
            return null
          }
          const mount = new THREE.Group()
          mount.matrixAutoUpdate = false
          mount.add(selected)
          return { ...slot!, mount, plan, model: selected, animations: clips, parser, inactive: scenes.filter(scene => scene !== selected) }
        }))
        const loaded = attached.flatMap(entry => entry.status === 'fulfilled' && entry.value ? [entry.value] : [])
        if (loaded.length !== slots.length) {
          for (const { mount, inactive } of loaded) {
            disposeModelScenes([mount, ...inactive], deps.disposeDetachedModel)
          }
          if (attached.some(entry => entry.status === 'rejected')) throw new Error('Attachment load failed')
          return null
        }
        const scene = new THREE.Group()
        loaded.forEach(({ mount }) => scene.add(mount))
        const inactive = loaded.flatMap(part => part.inactive)
        let motion: Motion | null = null
        let fades: ReturnType<typeof setupCosmeticFades> | undefined
        let effects: ParticleEffects[] = []
        const animations: {
          skeleton: ReturnType<typeof setupAttachmentAnimation>
          effect: ParticleEffects | null
          visibility: ReturnType<typeof setupCosmeticVisibility>
        }[] = []
        let layer: Layer | null = null
        const rollback = () => {
          animations.forEach(({ skeleton }) => skeleton?.dispose())
          fades?.dispose()
          motion?.dispose()
          if (layer) layer.dispose()
          else disposeModelScenes([scene, ...inactive], deps.disposeDetachedModel)
        }
        try {
          motion = setupCosmeticMotion(scene)
          fades = setupCosmeticFades(scene)
          setupAttachmentMaterials(scene)
          const settled = await Promise.allSettled(loaded.map(({ model, parser }) =>
            setupParticleEffects(model, parser, false, selection.attachmentSpeedKmh)))
          effects = settled.flatMap(entry => entry.status === 'fulfilled' && entry.value ? [entry.value] : [])
          const failed = settled.find(entry => entry.status === 'rejected')
          if (failed) throw failed.reason
          loaded.forEach(({ model, animations: clips, plan }, index) => {
            const result = settled[index]
            const effect = result.status === 'fulfilled' ? result.value : null
            animations.push({ skeleton: setupAttachmentAnimation(model, clips, undefined, plan?.motion), effect,
              visibility: setupCosmeticVisibility(model, undefined, plan?.visibility) })
          })
          if (!isCurrent()) { rollback(); return null }
          layer = sceneLayer(scene, inactive)
        } catch (error) { rollback(); throw error }
        const attachedLayer = layer
        let begin: number | undefined
        return { layer: {
          effects,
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
            begin ??= now
            for (const { model } of loaded) {
              const hideAt = model.userData.wotbAttachmentHideAt
              if (typeof hideAt === 'number' && Number.isFinite(hideAt) && hideAt >= 0) {
                model.visible = now - begin < hideAt
              }
            }
            fades?.update(now - begin)
            for (const { skeleton, effect, visibility } of animations) {
              visibility(now, begin)
              skeleton?.update(now)
              effect?.update(now, skeleton?.sample)
            }
          },
          dispose: rollback,
        }, partial: fades.partial || animations.some(item => item.skeleton?.partial || item.effect?.partial)
          || attachmentPartial(parts, state, placement.partial) }
      })])
    } else attachment.clear()
    const results: AppearanceResult = {}
    await Promise.all(work.map(async ([kind, promise]) => {
      const status = await promise
      if (status) results[kind] = status
    }))
    // No garage selected is an explicit fog-free preview. If a garage
    // was requested, a missing or unsupported profile is not proof of no fog.
    if (garageChoice && !garage.getLighting()?.particleFog) {
      if (paint.getEffects().some(effect => effect.requiresFogProfile)) results.paint ??= 'unsupported'
      if (attachment.getEffects().some(effect => effect.requiresFogProfile)) results.attachment ??= 'unsupported'
    }
    return results
  }
  return {
    show, select, clearTank, dispose, garageFarPlane,
    renderScene(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera) {
      const scene = deps.getScene()
      const effects = deps.paintAllowed() ? [...paint.getEffects(), ...attachment.getEffects()] : []
      const garageVisible = deps.garageAllowed()
      if (garageVisible) effects.push(...garage.getEffects())
      const fog = garageVisible ? garage.getLighting()?.particleFog : undefined
      for (const effect of effects) effect.prepare(camera, fog)
      particleDepth.render(renderer, scene, camera, effects.flatMap(effect => effect.roots), () => renderer.render(scene, camera))
    },
    hasGarage: () => deps.garageAllowed() && !!garage.getBounds(),
    getVisualModel: () => activeLegendary ?? deps.getTank(),
  }
}
