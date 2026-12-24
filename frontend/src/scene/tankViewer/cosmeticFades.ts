import * as THREE from 'three'
import { fadeFactor, type FadeTrack } from '../motionTimeline.js'
import { createReplayActions, type ReplayAction } from '../playback/replayActions.js'

type Cue = [at: number, kind: 13 | 14, delay: number, duration: number, hold: number]

function validCues(raw: unknown): raw is Cue[] {
  return Array.isArray(raw) && raw.length > 0 && raw.length <= 8192 && raw.every((row, i) =>
    Array.isArray(row) && row.length === 5 && row.every(Number.isFinite)
    && row[0] >= 0 && (!i || row[0] >= raw[i - 1][0]) && row[2] >= 0 && row[3] > 0
    && (row[1] === 13 ? row[4] === 0 : row[1] === 14 && row[4] >= 0)
    && Number.isFinite(row[0] + row[2] + row[3] + row[4]))
}

export function setupCosmeticFades(root: THREE.Object3D) {
  const targets: {
    mesh: THREE.Mesh; original: THREE.Material; material: THREE.Material; castShadow: boolean
  }[] = []
  const commands: ReplayAction<number, FadeTrack>[] = []
  let partial = false
  root.traverse(node => {
    const fade = node.userData.wotbMaterialFade
    if (fade === undefined) return
    if (!(node instanceof THREE.Mesh) || fade?.schema !== 1 || !validCues(fade.cues)
      || !(node.material instanceof THREE.MeshStandardMaterial || node.material instanceof THREE.MeshBasicMaterial)) {
      partial = true
      return
    }
    // glTF may share a material across multiple meshes and sibling scenes.
    const original = node.material
    const material = original.clone()
    material.onBeforeCompile = original.onBeforeCompile
    material.customProgramCacheKey = original.customProgramCacheKey
    node.material = material
    for (const [at, kind, delay, duration, hold] of fade.cues) {
      const key = 2 * targets.length + (kind === 14 ? 1 : 0)
      commands.push({ at, key, value: { start: at + delay, duration, hold } })
    }
    targets.push({ mesh: node, original, material, castShadow: node.castShadow })
  })
  const sample = createReplayActions(commands)
  return {
    partial,
    update(t: number) {
      if (!targets.length || !Number.isFinite(t)) return
      const state = sample(t)
      targets.forEach(({ mesh, original, material, castShadow }, i) => {
        const alpha = fadeFactor(state.get(2 * i), t, false) * fadeFactor(state.get(2 * i + 1), t, true)
        // Scale the cutoff with opacity: masked texels stay cut out while
        // the surviving surface fades. Invisible batches must not write depth.
        material.opacity = original.opacity * alpha
        material.alphaTest = original.alphaTest * alpha
        material.visible = original.visible && alpha > 0
        material.depthWrite = original.depthWrite && alpha === 1
        mesh.castShadow = castShadow && alpha === 1
        const transparent = original.transparent || alpha < 1
        if (material.transparent !== transparent) {
          material.transparent = transparent
          material.needsUpdate = true
        }
      })
    },
    dispose() {
      for (const { mesh, original, material, castShadow } of targets) {
        if (mesh.material === material) {
          mesh.material = original
          mesh.castShadow = castShadow
        }
        material.dispose()
      }
      targets.length = 0
    },
  }
}
