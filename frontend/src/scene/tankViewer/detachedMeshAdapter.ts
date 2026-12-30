import type { Object3D } from 'three'
import type { MeshParticle } from './attachmentMeshParticles.js'
import { validDetachedMesh, type DetachedMesh } from './detachedMeshSchema.js'

export function detachedMeshRows(scene: Object3D, allowed: boolean): MeshParticle[] {
  const { wotbDetachedMeshes: plan, gunEffectEnd, wotbAttachmentRelayPeriod,
    wotbAttachmentParticleLoop, wotbAttachmentHideAt } = scene.userData
  if (!allowed || plan?.schema !== 1 || !Array.isArray(plan.layers) || plan.layers.length > 16
      || [gunEffectEnd, wotbAttachmentRelayPeriod, wotbAttachmentParticleLoop, wotbAttachmentHideAt]
        .some(value => value !== undefined)) return []
  return plan.layers.filter(validDetachedMesh).map(detachedMeshRow)
}

// Only explicitly supported material properties cross into the shared
// material builder. The CPU owns the one-shot timing and motion per slot.
function detachedMeshRow(row: DetachedMesh): MeshParticle {
  return {
    name: row.name, mesh: row.mesh, texture: row.texture,
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    rect: row.rect, frames: row.frames, mask: row.mask, uvScale: row.uvScale,
    vertexAnimation: row.vertexAnimation, blend: row.blend, doubleSided: row.doubleSided,
    environmentFog: row.environmentFog, softDepthSlope: row.softDepthSlope,
    color: row.color, alphaSegments: row.alphaSegments, alphaRamp: [], alphaSteps: 0, lod: row.lod,
    offset: row.offset, start: 0, end: row.detachedBurst.finish, duration: row.duration, repeatCount: 1,
    rate: row.count, life: row.life, playOnce: true, detached: row,
  }
}
