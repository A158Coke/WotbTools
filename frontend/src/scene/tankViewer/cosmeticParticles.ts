import * as THREE from 'three'
import type { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { buildAmbientParticles } from '../playback/ambientParticles.js'
import { buildAmbientSprites } from '../playback/ambientSprites.js'
import { buildAttachmentMeshParticles } from './attachmentMeshParticles.js'
import { buildAttachmentParticleStripes } from './attachmentParticleStripes.js'
import type { Motion } from './cosmeticMotion.js'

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

export async function setupParticleEffects(model: THREE.Object3D, parser: Awaited<ReturnType<GLTFLoader['loadAsync']>>['parser']) {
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
