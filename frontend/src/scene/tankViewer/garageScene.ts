import { disposeModelScenes, type DisposeModel } from '../materialDispose.js'
import * as THREE from 'three'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { installMapMotion, mapMotionFor, releaseMapMotion } from '../playback/mapMotion.js'
import type { GarageChoice } from './appearance.js'
import { setupParticleEffects } from './cosmeticParticles.js'
import { configureGarageLighting, loadGarageLightRig, type GarageLightRig } from './garageLighting.js'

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

type GarageAsset = Pick<GLTF, 'animations' | 'parser' | 'scenes'> & { model: THREE.Object3D }

export async function prepareGarageScene(
  { model, animations, parser, scenes }: GarageAsset,
  anchor: GarageChoice['anchor'],
  deps: {
    getScene(): THREE.Scene
    textureAnisotropy?: () => number
    disposeDetachedModel: DisposeModel
  },
  isCurrent: () => boolean,
) {
  let lighting: GarageLightRig | undefined
  let particles: Awaited<ReturnType<typeof setupParticleEffects>> = null
  function dispose() {
    model.removeFromParent()
    releaseMapMotion(model)
    lighting?.dispose()
    disposeModelScenes(scenes, deps.disposeDetachedModel)
  }

  try {
    if (!isCurrent()) { dispose(); return null }
    const matrix = garageViewMatrix(anchor)
    const texture = (index: number) => parser.getDependency('texture', index)
    await configureGarageLighting(model, texture, deps.textureAnisotropy?.() ?? 1)
    lighting = await loadGarageLightRig(model, parser?.json?.asset?.extras?.wotbGarageLighting,
      texture, anchor.translation, matrix)
    // The static fog distances are in client metres. The simple profile
    // requires a rigid spawn transform in the viewer's metre frame.
    if (lighting && !anchor.scale.every(scale => scale === 1)) lighting.particleFog = undefined
    model.applyMatrix4(matrix)
    const box = new THREE.Box3().setFromObject(model)
    const count = installMapMotion(model, { scene: model, animations })
    const sample = mapMotionFor(model)
    model.traverse(node => {
      if (node.userData.mapMotion && (node as THREE.SkinnedMesh).isSkinnedMesh) node.frustumCulled = false
    })
    particles = await setupParticleEffects(model, parser, true)
    if (!isCurrent()) { dispose(); return null }

    let begin: number | undefined
    model.visible = false
    deps.getScene().add(model)
    const rows: unknown = model.userData.mapMotions
    return {
      layer: {
        effects: particles ? [particles] : [],
        show(active: boolean) { model.visible = active },
        update(now: number) {
          if (!Number.isFinite(now)) return
          begin ??= now
          // No battle start in a garage. Camera passes only read this pose.
          sample?.(now - begin)
          particles?.update(now)
        },
        dispose,
      },
      partial: !!particles?.partial || (rows !== undefined && (!Array.isArray(rows) || rows.length !== count)),
      bounds: box.isEmpty() ? undefined : box.getBoundingSphere(new THREE.Sphere()),
      lighting,
    }
  } catch (error) {
    dispose()
    throw error
  }
}
