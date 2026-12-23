import * as THREE from 'three'
import type { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { buildAmbientParticles } from '../playback/ambientParticles.js'
import { buildAmbientSprites } from '../playback/ambientSprites.js'
import { buildAttachmentMeshParticles } from './attachmentMeshParticles.js'
import { buildAttachmentParticleStripes } from './attachmentParticleStripes.js'

export function particleMotion(materials: THREE.ShaderMaterial[], cycle: number | null) {
  let begin: number | undefined
  return {
    restart() { begin = undefined },
    update(now: number) {
      begin ??= now
      const elapsed = now - begin
      const time = cycle === null ? elapsed : elapsed % cycle
      for (const material of materials) material.uniforms.uTime.value = time
      return cycle === null ? 0 : Math.floor(elapsed / cycle) * cycle
    },
    dispose() {
      // Per-material data textures (frame rects, sprite frame rows, nested
      // paths and wind noise) are rebuilt for every model; the atlas textures
      // stay shared and are deduped. The soft-depth render target is owned by
      // the renderer, not this model.
      const atlases = new Set<THREE.Texture>(materials.flatMap(({ uniforms }) =>
        [uniforms.uSprite.value, uniforms.uFrameRects?.value, uniforms.uFrameData?.value,
          uniforms.uNestedPaths?.value, uniforms.uWindNoise?.value, uniforms.uMask?.value,
          uniforms.uFlow?.value, uniforms.uNoise?.value, uniforms.uVertexTexture?.value]
          .filter(texture => texture instanceof THREE.Texture)))
      atlases.forEach(atlas => atlas.dispose())
    },
  }
}

function missingNestedRates(target: THREE.Object3D, group: THREE.Group) {
  const data = target.userData.wotbNestedRates
  if (data === undefined) return false
  if (data?.schema !== 1 || !Array.isArray(data.layers) || !data.layers.length) return true
  let expected = 0
  for (const row of data.layers) {
    if (!Array.isArray(row?.parentPath)) return true
    expected += [1, 2, 4, 8].filter(bit => (row.orientation ?? 1) & bit).length
  }
  return !expected || expected !== group.children.filter(mesh => mesh.userData.nestedRate).length
}

export async function setupParticleEffects(model: THREE.Object3D, parser: Awaited<ReturnType<GLTFLoader['loadAsync']>>['parser']) {
  const targets: THREE.Object3D[] = []
  model.traverse(node => {
    if (node.userData.wotbNestedRates !== undefined || Array.isArray(node.userData.ambientParticles) || Array.isArray(node.userData.ambientSprites)
        || Array.isArray(node.userData.ambientMeshParticles) || Array.isArray(node.userData.attachmentStripes)) targets.push(node)
  })
  const layers = await Promise.all(targets.map(async target => {
    const [particles, sprites, meshes, ribbons] = await Promise.all([
      buildAmbientParticles({ scene: target, parser }),
      buildAmbientSprites({ scene: target, parser }),
      buildAttachmentMeshParticles({ scene: target, parser }),
      buildAttachmentParticleStripes({ scene: target, parser }),
    ])
    const built = [particles, sprites, meshes, ribbons].filter(effect => effect.materials.length)
    for (const effect of built) target.add(effect.group)
    return { built, stripes: ribbons.stripes, partial: missingNestedRates(target, particles.group) }
  }))
  const active = layers.flatMap(layer => layer.built)
  const stripes = layers.flatMap(layer => layer.stripes)
  const partial = layers.some(layer => layer.partial)
  if (!active.length && !partial) return null
  const cycle = model.userData.wotbAttachmentParticleLoop
  const motion = particleMotion(active.flatMap(effect => effect.materials),
    typeof cycle === 'number' && Number.isFinite(cycle) && cycle > 0 ? cycle : null)
  return {
    roots: active.map(effect => effect.group),
    partial,
    update(now: number, samplePose?: (elapsed: number) => void) {
      const loopStart = motion.update(now)
      for (const stripe of stripes) stripe.advance(samplePose, loopStart)
    },
    prepare(camera: THREE.Camera) {
      for (const stripe of stripes) stripe.prepare(camera)
    },
    restart() {
      motion.restart()
      for (const stripe of stripes) stripe.reset()
    },
    dispose: motion.dispose,
  }
}
