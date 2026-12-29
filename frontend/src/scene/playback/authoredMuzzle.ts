import * as THREE from 'three'
import { assetProvider } from '../assetProvider.js'
import { collectMaterialTextures, disposeObject3D } from '../materialDispose.js'
import { instanceRateClock } from './attachmentFlowRate.js'
import { buildAmbientParticles } from './ambientParticles.js'
import { parsePlaybackGltf } from './playbackGltf.js'

type Layer = THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>
type Muzzle = { group: THREE.Group; materials: THREE.ShaderMaterial[] }
type Instance = Muzzle & { clocks: ((time: number, start: number) => void)[] }
type Preset = Muzzle & { end: number; complete: boolean; spare: Instance[] }

function collectRetainedResources(root: THREE.Object3D): Set<object> {
  const keep = new Set<object>()
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (mesh.geometry) keep.add(mesh.geometry)
    const mats = Array.isArray(mesh.material) ? mesh.material : (mesh.material ? [mesh.material] : [])
    for (const mat of mats) {
      keep.add(mat)
      for (const tex of collectMaterialTextures(mat)) keep.add(tex)
    }
  })
  return keep
}

function instanceFor(preset: Preset): Instance {
  const spare = preset.spare.pop()
  if (spare) return spare
  const group = new THREE.Group()
  const materials: THREE.ShaderMaterial[] = []
  const clocks: Instance['clocks'] = []
  for (const child of preset.group.children) {
    const layer = child as Layer
    const source = layer.material
    const material = source.clone()
    for (const [key, uniform] of Object.entries(source.uniforms)) {
      if (key === 'uTime' || key === 'uRateClock' || key.startsWith('uSoftDepth')) continue
      const cloned = material.uniforms[key].value
      if (cloned !== uniform.value && cloned?.isTexture) cloned.dispose()
      material.uniforms[key] = uniform
    }
    const sample = instanceRateClock(source, material)
    if (sample) clocks.push(sample)
    const mesh = new THREE.Mesh(layer.geometry, material)
    mesh.position.copy(layer.position)
    mesh.frustumCulled = false
    materials.push(material)
    group.add(mesh)
  }
  return { group, materials, clocks }
}

function sampleShot(instance: Instance, start: number, time: number) {
  for (const material of instance.materials) material.uniforms.uTime.value = time - start
  // Compare absolute shot deadlines before subtraction loses an emission step.
  for (const sample of instance.clocks) sample(time, start)
}

export function createAuthoredMuzzle(getScene: () => THREE.Scene | null, invalidate: () => void,
  bindFog?: (root: THREE.Object3D) => void) {
  const root = new THREE.Group()
  root.name = 'AuthoredMuzzleParticles'
  const presets = new Map<string, Preset>()
  const pending = new Map<string, Set<() => void>>()
  const active = new Map<number, { preset: Preset; instance: Instance; start: number }>()
  const right = new THREE.Vector3()
  const up = new THREE.Vector3()
  const basis = new THREE.Matrix4()
  const worldUp = new THREE.Vector3(0, 1, 0)
  const worldEast = new THREE.Vector3(1, 0, 0)
  let controller = new AbortController()

  function prepare(path: string, onReady: () => void) {
    if (presets.has(path)) {
      // A vehicle that loads after the shared preset is ready still needs the
      // caller's seek restore pass for shots that were already replayed.
      onReady()
      return
    }
    const existing = pending.get(path)
    if (existing) {
      existing.add(onReady)
      return
    }
    const callbacks = new Set<() => void>([onReady])
    pending.set(path, callbacks)
    const signal = controller.signal
    void (async () => {
      let gltf: Awaited<ReturnType<typeof parsePlaybackGltf>> | null = null
      try {
        const bytes = await assetProvider.bytes('/gun-effects/' + path, { signal })
        if (signal.aborted) return
        const buffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes.buffer as ArrayBuffer
          : bytes.slice().buffer
        gltf = await parsePlaybackGltf(buffer, assetProvider.url('/gun-effects/'), signal)
        if (signal.aborted) {
          disposeObject3D(gltf.scene)
          gltf = null
          return
        }
        const end: unknown = gltf.scene.userData.gunEffectEnd
        if (typeof end !== 'number' || !Number.isFinite(end) || end <= 0) {
          disposeObject3D(gltf.scene)
          gltf = null
          return
        }
        const effects = await buildAmbientParticles(gltf, null, { allowDetached: false })
        if (signal.aborted || !effects.materials.length) {
          const released = new Set<object>()
          disposeObject3D(effects.group, released)
          disposeObject3D(gltf.scene, released)
          gltf = null
          return
        }
        const rows = Array.isArray(gltf.scene.userData.ambientParticles) ? gltf.scene.userData.ambientParticles : []
        const orientations = rows.reduce((count: number, row: { orientation?: number }) =>
          count + [1, 2, 4, 8].filter(bit => (row.orientation ?? 1) & bit).length, 0)
        const complete = gltf.scene.userData.gunEffectComplete === true && orientations === effects.materials.length
        const keep = collectRetainedResources(effects.group)
        disposeObject3D(gltf.scene, keep)
        gltf = null
        if (pending.get(path) === callbacks) pending.delete(path)
        presets.set(path, { ...effects, end, complete, spare: [] })
        for (const cb of callbacks) {
          if (signal.aborted) break
          // One detached owner must not prevent another from restoring its shots.
          try { cb() } catch { /* Keep the preset available to the remaining owners. */ }
        }
        if (!signal.aborted) invalidate()
      } catch {
        if (gltf) {
          disposeObject3D(gltf.scene)
          gltf = null
        }
        // Only pending work belongs to this request. A later replay may
        // already have published another preset at the same path.
      } finally {
        if (pending.get(path) === callbacks) pending.delete(path)
      }
    })()
  }

  // Compare absolute deadlines. Subtracting a late fire time can turn
  // the exact end of a 150 ms effect into a still-live 149.999... ms age.
  function live(preset: Preset, start: number, time: number) {
    return time >= start && time < start + preset.end
  }

  function canSpawn(path: string, start: number, time: number) {
    const preset = presets.get(path)
    return !!preset && live(preset, start, time)
  }

  function spawn(path: string, shotId: number, start: number, time: number, position: THREE.Vector3, forward: THREE.Vector3, upAxis?: THREE.Vector3) {
    const scene = getScene()
    const preset = presets.get(path)
    if (!scene || !preset || !live(preset, start, time)) return false
    if (active.has(shotId)) return preset.complete
    const instance = instanceFor(preset)
    instance.group.position.copy(position)
    right.crossVectors(forward, upAxis ?? worldUp)
    if (right.lengthSq() === 0) right.crossVectors(forward, worldEast)
    right.normalize()
    up.crossVectors(right, forward).normalize()
    instance.group.quaternion.setFromRotationMatrix(basis.makeBasis(right, forward, up))
    sampleShot(instance, start, time)
    if (root.parent !== scene) scene.add(root)
    root.add(instance.group)
    bindFog?.(instance.group)
    active.set(shotId, { preset, instance, start })
    return preset.complete
  }

  function retire(entry: { preset: Preset; instance: Instance }) {
    entry.instance.group.removeFromParent()
    entry.preset.spare.push(entry.instance)
  }
  function update(time: number) {
    for (const [shotId, entry] of active) {
      if (!live(entry.preset, entry.start, time)) {
        retire(entry)
        active.delete(shotId)
        continue
      }
      sampleShot(entry.instance, entry.start, time)
    }
  }
  function clear() {
    for (const entry of active.values()) retire(entry)
    active.clear()
  }
  function dispose() {
    controller.abort()
    controller = new AbortController()
    pending.clear()
    clear()
    for (const preset of presets.values()) {
      for (const instance of preset.spare) {
        for (const material of instance.materials) material.dispose()
      }
      disposeObject3D(preset.group)
    }
    presets.clear()
    root.removeFromParent()
  }
  function maxDuration() {
    let end = 0
    for (const preset of presets.values()) end = Math.max(end, preset?.end ?? 0)
    return end
  }

  return { root, prepare, canSpawn, spawn, update, clear, dispose, maxDuration }
}
