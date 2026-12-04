import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { assetProvider } from '../assetProvider.js'
import { attachmentPreviewStates, attachmentVariants, camouflagePreviewStates, cosmeticPath, selectAppearancePreviewState } from './appearance.js'
import type { AppearanceResult, AppearanceSelection, GarageChoice } from './appearance.js'
import { createProjectedPaintLoader } from './projectedPaint.js'
import { setupAttachmentAnimation, setupCosmeticMotion } from './cosmeticMotion.js'
import { buildAmbientParticles } from '../playback/ambientParticles.js'
import { buildAmbientSprites } from '../playback/ambientSprites.js'
import { buildAttachmentMeshParticles } from './attachmentMeshParticles.js'
import { buildAttachmentParticleStripes } from './attachmentParticleStripes.js'
import { setupAttachmentMaterials } from './attachmentMaterials.js'
import type { Motion } from './cosmeticMotion.js'
import { createAttachmentParticleDepth } from './attachmentParticleDepth.js'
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

type PaintPreview = { scene: number; replay: number; partial?: boolean }
type Layer = {
  show(active: boolean): void
  update?: (now: number) => void
  selectPreview?: (preview: PaintPreview) => Promise<Outcome>
  dispose(): void
  softMaterials?: THREE.ShaderMaterial[]
}
type Outcome = 'unsupported' | 'error' | undefined
type LoadedLayer = { layer: Layer; partial?: boolean; bounds?: THREE.Sphere; lighting?: GarageLightRig }

function legendaryPose(tank: THREE.Object3D, skin: THREE.Object3D) {
  // The exporter places body nodes with geometry baked in native tank space
  // below a single DAVA-to-glTF basis node. Drive those nodes with the live rig.
  const basis = skin.children[0]
  if (!basis || skin.children.length !== 1) return () => {}
  skin.updateWorldMatrix(true, true)
  const inverseBasis = basis.matrixWorld.clone().invert()
  const links: { target: THREE.Object3D; source: THREE.Object3D; rest: THREE.Matrix4 }[] = []
  basis.traverse(target => {
    const anchor = target.userData.wotb?.poseAnchor
      ?? (/^(?:turret_\d+|gun_\d+(?:_mask)?)$/u.test(target.name) ? target.name : null)
    const source = anchor ? tank.getObjectByName(anchor) : undefined
    if (!source) return
    target.matrixAutoUpdate = false
    links.push({ target, source, rest: new THREE.Matrix4().multiplyMatrices(inverseBasis, target.matrixWorld) })
  })
  return () => {
    for (const { target, source, rest } of links) {
      source.updateWorldMatrix(true, false)
      target.parent!.updateWorldMatrix(true, false)
      target.matrix.copy(target.parent!.matrixWorld).invert().multiply(source.matrixWorld).multiply(rest)
      target.matrixWorldNeedsUpdate = true
      target.visible = source.visible
    }
  }
}

export function particleMotion(materials: THREE.ShaderMaterial[], cycle: number | null): Motion & { softMaterials: THREE.ShaderMaterial[]; restart(): void } {
  let begin: number | undefined
  return {
    softMaterials: materials.filter(material => !!material.uniforms.uSoftDepthSlope),
    restart() { begin = undefined },
    update(now) {
      begin ??= now
      const elapsed = now - begin
      const time = cycle === null ? elapsed : elapsed % cycle
      for (const material of materials) material.uniforms.uTime.value = time
    },
    dispose() {
      // uFrameRects is a per-material DataTexture (frame tables rebuilt for
      // every orientation); the atlas textures stay shared and are deduped.
      const atlases = new Set<THREE.Texture>(materials.flatMap(({ uniforms }) =>
        [uniforms.uSprite.value, uniforms.uFrameRects?.value, uniforms.uMask?.value, uniforms.uFlow?.value,
          uniforms.uNoise?.value, uniforms.uVertexTexture?.value]
          .filter(texture => texture instanceof THREE.Texture)))
      atlases.forEach(atlas => atlas.dispose())
    },
  }
}

async function setupParticleEffects(model: THREE.Object3D, parser: Awaited<ReturnType<GLTFLoader['loadAsync']>>['parser']) {
  const targets: THREE.Object3D[] = []
  model.traverse(node => {
    if (Array.isArray(node.userData.ambientParticles) || Array.isArray(node.userData.ambientSprites)
        || Array.isArray(node.userData.ambientMeshParticles) || Array.isArray(node.userData.attachmentStripes)) targets.push(node)
  })
  const materials = await Promise.all(targets.map(async target => {
    const effects = await Promise.all([
      buildAmbientParticles({ scene: target, parser }),
      buildAmbientSprites({ scene: target, parser }),
      buildAttachmentMeshParticles({ scene: target, parser }),
      buildAttachmentParticleStripes({ scene: target, parser }),
    ])
    for (const effect of effects) {
      if (effect.materials.length) target.add(effect.group)
    }
    return effects.flatMap(effect => effect.materials)
  }))
  const active = materials.flat()
  const cycle = model.userData.wotbAttachmentParticleLoop
  return active.length ? particleMotion(active, typeof cycle === 'number' && Number.isFinite(cycle) && cycle > 0 ? cycle : null) : null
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
  const particleDepth = createAttachmentParticleDepth()
  function slot() {
    let key: string | null = null
    let layer: Layer | null = null
    let bounds: THREE.Sphere | undefined
    let lighting: GarageLightRig | undefined
    let pending: Promise<Outcome> = Promise.resolve(undefined)
    let epoch = 0
    function clear() {
      epoch += 1
      key = null
      layer?.dispose()
      layer = null
      bounds = undefined
      lighting = undefined
      pending = Promise.resolve(undefined)
    }
    return {
      clear,
      getBounds: () => bounds,
      getLighting: () => lighting,
      getSoftMaterials: () => layer?.softMaterials ?? [],
      show(active: boolean, now?: number) {
        layer?.show(active)
        if (active && now !== undefined) layer?.update?.(now)
      },
      select(next: string, load: () => Promise<LoadedLayer | null>, preview?: PaintPreview) {
        if (key !== next) {
          clear()
          key = next
          const stamp = epoch
          pending = load().then(value => {
            if (stamp !== epoch) {
              value?.layer.dispose()
              return undefined
            }
            if (!value) return 'unsupported'
            layer = value.layer
            bounds = value.bounds
            lighting = value.lighting
            return value.partial ? 'unsupported' : undefined
          }).catch(() => {
            if (stamp !== epoch) return undefined
            key = null
            return 'error'
          })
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
      const syncPose = legendaryPose(tank, skin)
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
        attach() {
          skin.visible = false
          deps.getScene().add(skin)
        },
        detach() {
          restoreTank()
          skin.removeFromParent()
        },
        show(visible: boolean) {
          if (visible) {
            syncPose()
            if (activeLegendary !== skin) tankWasVisible = tank.visible
            tank.visible = false
            activeLegendary = skin
          } else restoreTank()
          skin.visible = visible
        },
        restart() {
          begin = undefined
          particles?.restart()
          skeleton?.restart()
        },
        update(now: number) {
          begin ??= now
          particles?.update(now)
          skeleton?.update(now)
          motion?.update(now - begin)
          const hideAt = skin.userData.wotbAttachmentHideAt
          if (typeof hideAt === 'number' && Number.isFinite(hideAt) && hideAt >= 0) {
            skin.visible = now - begin < hideAt
          }
        },
        dispose() {
          skeleton?.dispose()
          motion?.dispose()
          particles?.dispose()
        },
      }
    }

    function release() {
      for (const frame of prepared.values()) frame.dispose()
      for (const scene of asset.scenes) deps.disposeDetachedModel(scene)
    }

    return {
      get softMaterials() { return active?.softMaterials },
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
  function dispose() {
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
      work.push(['garage', garage.select(garageChoice.id, async () => {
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
      const inGarage = state ? state === 'garage' : !!garageChoice
      work.push(['attachment', attachment.select(JSON.stringify([attachmentChoice.key, state, inGarage, selection.attachmentReplay ?? 0]), async () => {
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
        const layer = sceneLayer(scene, undefined, loaded.flatMap(part => part.inactive))
        const motion: Motion | null = setupCosmeticMotion(scene)
        setupAttachmentMaterials(scene)
        const effects = await Promise.all(loaded.map(({ model, parser }) => setupParticleEffects(model, parser)))
        const skeletons = loaded.flatMap(({ model, animations }) => {
          const animation = setupAttachmentAnimation(model, animations)
          return animation ? [animation] : []
        })
        const visibilityTracks: { node: THREE.Object3D; frames: [number, boolean][] }[] = []
        scene.traverse(node => {
          const frames: unknown = node.userData.wotbAttachmentVisibility
          if (Array.isArray(frames) && frames.length && frames.every((key, i) => Array.isArray(key)
              && key.length === 2 && Number.isFinite(key[0]) && key[0] >= 0
              && typeof key[1] === 'boolean' && (i === 0 || key[0] > frames[i - 1][0]))) {
            node.visible = frames[0][0] === 0 && frames[0][1]
            visibilityTracks.push({ node, frames })
          }
        })
        let begin: number | undefined
        return { layer: {
          softMaterials: effects.flatMap(effect => effect?.softMaterials ?? []),
          show(active) {
            layer.show(active)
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
            const elapsed = now - begin
            for (const { node, frames } of visibilityTracks) {
              let visible = false
              for (const [at, active] of frames) {
                if (at > elapsed) break
                visible = active
              }
              node.visible = visible
            }
            skeletons.forEach(animation => animation.update(now))
          },
          dispose() {
            skeletons.forEach(animation => animation.dispose())
            motion?.dispose()
            effects.forEach(effect => effect?.dispose())
            layer.dispose()
          },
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
      const materials = deps.paintAllowed() ? [...paint.getSoftMaterials(), ...attachment.getSoftMaterials()] : []
      particleDepth.capture(renderer, deps.getScene(), camera, materials)
    },
    hasGarage: () => deps.garageAllowed() && !!garage.getBounds(),
    getVisualModel: () => activeLegendary ?? deps.getTank(),
  }
}
