import * as THREE from 'three'
import type { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { bindGarageParticleFog, type GarageParticleFog } from './garageParticleFog.js'
import { buildJointBursts } from '../playback/jointBursts.js'
import { buildAmbientParticles } from '../playback/ambientParticles.js'
import { applyMapEffects } from '../playback/mapEffectClock.js'
import { nestedRateCounts } from '../playback/ambientParticleSchema.js'
import { buildAmbientSprites, gradientSprites } from '../playback/ambientSprites.js'
import { sparseJoint } from './sparseMesh.js'
import { buildAttachmentMeshParticles } from './attachmentMeshParticles.js'
import { buildAttachmentParticleStripes } from './attachmentParticleStripes.js'

function particleMotion(materials: THREE.ShaderMaterial[], cycle: number | null) {
  let begin: number | undefined
  return {
    restart() { begin = undefined },
    update(now: number) {
      begin ??= now
      const elapsed = now - begin
      const time = cycle === null ? elapsed : elapsed % cycle
      applyMapEffects({ sceneSeconds: time, battleSeconds: -1 }, materials, undefined, null)
      return cycle === null ? 0 : Math.floor(elapsed / cycle) * cycle
    },
  }
}

function missingNestedRates(target: THREE.Object3D, group: THREE.Group) {
  const data = target.userData.wotbNestedRates
  if (data === undefined) return false
  const { expected, invalid } = nestedRateCounts(data)
  return invalid > 0 || expected !== group.children.filter(mesh => mesh.userData.nestedRate).length
}

function expectedRows(rows: unknown) {
  return rows === undefined ? 0 : Array.isArray(rows) ? rows.length : -1
}

export async function setupParticleEffects(
  model: THREE.Object3D, parser: Awaited<ReturnType<GLTFLoader['loadAsync']>>['parser'], mapParticles = false, speedKmh?: number,
) {
  const targets: THREE.Object3D[] = []
  model.traverse(node => {
    const data = node.userData
    if (data.wotbJointBursts !== undefined || data.wotbSparseMeshes !== undefined || data.wotbDetachedMeshes !== undefined || data.wotbDetachedRates !== undefined
        || data.wotbSpeedRates !== undefined || data.wotbPathStripes !== undefined || data.wotbNestedRates !== undefined || data.ambientParticles !== undefined
        || data.wotbGradientSprites !== undefined || data.ambientSprites !== undefined || data.ambientMeshParticles !== undefined || data.attachmentStripes !== undefined) targets.push(node)
  })
  const layers = await Promise.all(targets.map(async target => {
    const sparse = target.userData.wotbSparseMeshes
    const gradients = gradientSprites(target.userData.wotbGradientSprites)
    const allowSparse = !mapParticles && sparseJoint(model, target, parser)
    const joint = target.userData.wotbJointBursts
    const [particles, sprites, meshes, ribbons, bursts] = await Promise.all([
      buildAmbientParticles({ scene: target, parser }, null, {
        mapParticles, allowDetached: target === model, speedHistory: target === model && speedKmh !== undefined ? [[0, speedKmh]] : undefined,
      }),
      buildAmbientSprites({ scene: target, parser }, null, { gradients: gradients ?? [] }),
      buildAttachmentMeshParticles({ scene: target, parser }, undefined, { allowSparse, allowDetached: target === model && !mapParticles }),
      buildAttachmentParticleStripes({ scene: target, parser }),
      buildJointBursts(target, parser, !mapParticles && !!joint && sparseJoint(model, target, parser, joint)),
    ])
    const built = [particles, sprites, meshes, ribbons, bursts].filter(effect => effect.materials.length)
    for (const effect of built) {
      // The aim picker traverses the visual model as well as armor. Particle
      // quads and meshes exist even between births and move in the shader.
      // Only the host geometry can identify a turret or gun for dragging.
      effect.group.traverse(node => { node.raycast = () => {} })
      target.add(effect.group)
    }
    const { ambientParticles, ambientSprites, ambientMeshParticles, wotbNestedRates } = target.userData
    const speed = target.userData.wotbSpeedRates, detached = target.userData.wotbDetachedRates
    const detachedMeshes = target.userData.wotbDetachedMeshes
    const partial = bursts.partial || ribbons.partial || missingNestedRates(target, particles.group)
      || (sparse !== undefined && (!allowSparse || sparse?.schema !== 1 || !Array.isArray(sparse.layers)
        || !sparse.layers.length || sparse.layers.length > 16))
      || (detachedMeshes !== undefined && (detachedMeshes?.schema !== 1 || !Array.isArray(detachedMeshes.layers)
        || !detachedMeshes.layers.length || detachedMeshes.layers.length > 16 || target !== model || mapParticles))
      || (detached !== undefined && (target !== model || mapParticles || detached?.schema !== 1
        || !Array.isArray(detached.layers) || !detached.layers.length || detached.layers.length > 16))
      || (speed !== undefined && (speed?.schema !== 1 || !Array.isArray(speed.layers) || !speed.layers.length))
      || sprites.materials.some(material => material.userData.curveBudgetDropped?.length > 0)
      || expectedRows(ambientParticles) + expectedRows(wotbNestedRates?.layers) + expectedRows(speed?.layers)
        + expectedRows(detached?.layers) !== (particles.builtEntries ?? 0)
      || gradients === null || expectedRows(ambientSprites) + gradients.length !== sprites.materials.length
      || expectedRows(ambientMeshParticles) + expectedRows(detachedMeshes?.layers)
        + expectedRows(sparse?.layers) !== (meshes.builtEntries ?? 0)
    return { built, stripes: ribbons.stripes, partial }
  }))
  const active = layers.flatMap(layer => layer.built)
  const stripes = layers.flatMap(layer => layer.stripes)
  const partial = layers.some(layer => layer.partial)
  if (!active.length && !partial) return null
  const cycle = model.userData.wotbAttachmentParticleLoop
  const materials = active.flatMap(effect => effect.materials)
  const fog = mapParticles ? undefined : bindGarageParticleFog(materials)
  const motion = particleMotion(materials,
    typeof cycle === 'number' && Number.isFinite(cycle) && cycle > 0 ? cycle : null)
  return {
    roots: active.map(effect => effect.group),
    partial: partial || !!fog?.partial,
    requiresFogProfile: !!fog,
    update(now: number, samplePose?: (elapsed: number) => void) {
      const loopStart = motion.update(now)
      for (const stripe of stripes) stripe.advance(samplePose, loopStart)
    },
    prepare(camera: THREE.Camera, profile?: GarageParticleFog) {
      fog?.apply(profile)
      for (const stripe of stripes) stripe.prepare(camera)
    },
    restart() {
      motion.restart()
      for (const stripe of stripes) stripe.reset()
    },
  }
}
