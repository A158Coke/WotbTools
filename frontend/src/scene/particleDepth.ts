import * as THREE from 'three'
import { pulseBirth } from './playback/singleParticleLoop.js'
import { withOffscreenPass } from './offscreenPass.js'

type SoftMaterials = ReadonlySet<THREE.ShaderMaterial>
const DEPTH_SCALE = 0.5
const softClocks = new WeakMap<THREE.ShaderMaterial, (phase: number) => boolean>()

// The depth pass runs before onBeforeRender. Use the same seekable birth
// clock as the color pass instead of reading the preceding frame's uniforms.
export function registerSoftParticleClock(material: THREE.ShaderMaterial, active: (phase: number) => boolean) {
  softClocks.set(material, active)
}

function spriteSoftDepthActive(
  uniforms: THREE.ShaderMaterial['uniforms'],
  defines: THREE.ShaderMaterial['defines'],
  effectTime: number,
  duration: number,
): boolean {
  const interval = uniforms.uInterval?.value as THREE.Vector2 | undefined
  if (!interval) return true
  if (effectTime < interval.x) return false
  if (defines?.NATIVE_LIFE) {
    const life = uniforms.uLife?.value ?? 0
    if (!(life > 0)) return false
    const end = duration > 0 ? Math.min(interval.y, duration) : interval.y
    const lastBirth = interval.x + Math.floor((effectTime - interval.x) / life) * life
    return lastBirth < end
  }
  return effectTime < interval.y
}

function meshParticleSoftDepthActive(
  uniforms: THREE.ShaderMaterial['uniforms'],
  defines: THREE.ShaderMaterial['defines'],
  phase: number,
): boolean {
  const timing = uniforms.uTiming?.value as THREE.Vector4 | undefined
  if (!timing) return true
  const { x: start, y: end, z: life, w: rate } = timing
  if (start >= end || phase < start || !(life > 0)) return false
  if (defines?.MESH_NATIVE_ATLAS) return phase < start + life
  if (defines?.MAP_MESH_BIRTHS) {
    const lifeVar = (uniforms.uMeshBirth?.value as THREE.Vector3 | undefined)?.z ?? 0
    const born = Math.floor(Math.max(0, Math.min(phase, end) - start) * rate)
    return born >= 1 && phase < end + life + lifeVar
  }
  if (defines?.SINGLE_MESH_PARTICLE) {
    return start + Math.floor((phase - start) / life) * life < end
  }
  const birthsAt = (t: number) => Math.floor(Math.max(0, Math.min(t, end) - start) * rate)
  return birthsAt(phase) - birthsAt(phase - life) >= 1
}

function clockValue(uniform: THREE.IUniform<number> | undefined, fallback = 0): number {
  return uniform?.value ?? fallback
}

function pulseActive(uniforms: THREE.ShaderMaterial['uniforms'], phase: number) {
  const pulse = uniforms.uPulse.value as THREE.Vector4
  const birth = pulseBirth(phase, pulse)
  const life = uniforms.uLife?.value ?? uniforms.uTiming.value.z
  return phase >= birth && birth <= pulse.w && phase - birth < life
}

function effectPhase(elapsed: number, duration: number, once: boolean) {
  return once || !(duration > 0) ? elapsed : elapsed % duration
}

export function isSoftParticleActive(material: THREE.ShaderMaterial) {
  const { uniforms, defines, userData } = material
  if (!material.visible || !uniforms.uSoftDepth) return false
  const time = clockValue(uniforms.uTime)
  const offset = clockValue(uniforms.uOffset)
  const stop = clockValue(uniforms.uStopAt, -1)
  if (time < offset || (stop >= 0 && time >= stop)) return false
  const elapsed = time - offset + clockValue(uniforms.uPrewarm)
  const duration = clockValue(uniforms.uDuration)
  const repeats = clockValue(uniforms.uRepeatCount)
  if (repeats > 0 && elapsed >= duration * repeats) return false
  if (elapsed >= (userData.mapSoftDepthEnd ?? Infinity)) return false
  const phase = effectPhase(elapsed, duration, Boolean(defines?.PLAY_ONCE))
  const active = softClocks.get(material)
  if (active) return active(phase)
  if (defines?.SINGLE_LOOP) return pulseActive(uniforms, phase)
  return spriteSoftDepthActive(uniforms, defines, phase, duration)
    && meshParticleSoftDepthActive(uniforms, defines, phase)
}

function visibleInScene(root: THREE.Object3D, scene: THREE.Scene) {
  for (let node: THREE.Object3D | null = root; node; node = node.parent) {
    if (!node.visible) return false
    if (node === scene) return true
  }
  return false
}

// Only inspect the effect groups supplied by their builders. A hidden mount or
// a detached preview may still own live simulation data, but cannot draw here.
function activeMaterials(scene: THREE.Scene, camera: THREE.Camera, roots: readonly THREE.Object3D[]) {
  const active = new Set<THREE.ShaderMaterial>()
  function collect(node: THREE.Object3D) {
    if (!(node instanceof THREE.Mesh) || !node.layers.test(camera.layers) || node.geometry.drawRange.count === 0) return
    const materials = Array.isArray(node.material) ? node.material : [node.material]
    for (const material of materials) {
      if (material instanceof THREE.ShaderMaterial && isSoftParticleActive(material)) active.add(material)
    }
  }
  for (const root of roots) if (visibleInScene(root, scene)) root.traverseVisible(collect)
  return active
}

function bindDepth(
  materials: SoftMaterials,
  target: THREE.WebGLRenderTarget | null,
  camera: THREE.PerspectiveCamera,
  fullSize: THREE.Vector2,
) {
  for (const { uniforms } of materials) {
    uniforms.uSoftDepth.value = target?.depthTexture ?? null
    uniforms.uSoftDepthSize.value.set(target ? fullSize.x : 0, target ? fullSize.y : 0)
    uniforms.uSoftDepthClip.value.set(camera.near, camera.far)
  }
}

function isAlphaCutoutMaterial(material: THREE.Material): boolean {
  if (material.alphaTest > 0) return true
  if (!(material instanceof THREE.ShaderMaterial)) return false
  const alphaCut = material.uniforms?.uAlphaCut?.value
  if (typeof alphaCut === 'number' && alphaCut > 0) return true
  const alphaCutoff = material.uniforms?.uAlphaCutoff?.value
  return typeof alphaCutoff === 'number' && alphaCutoff > 0
}

function writesSolidDepth(material: THREE.Material) {
  return !material.transparent && material.depthWrite && !isAlphaCutoutMaterial(material)
}

function hideNonDepthObjects(node: THREE.Object3D, hidden: THREE.Object3D[], skipped: THREE.Material[]) {
  if (!node.visible) return
  if (node.userData.isSky || node instanceof THREE.Points || node instanceof THREE.Line || node instanceof THREE.Sprite) {
    node.visible = false
    hidden.push(node)
    return
  }
  if (node instanceof THREE.Mesh) {
    // The depth override cannot reproduce alpha discard. Filter individual
    // draw groups so solid siblings and child meshes still contribute depth.
    const materials = Array.isArray(node.material) ? node.material : [node.material]
    for (const material of materials) {
      if (!material?.visible || writesSolidDepth(material)) continue
      material.visible = false
      skipped.push(material)
    }
  }
  for (const child of node.children) hideNonDepthObjects(child, hidden, skipped)
}

export function createParticleDepth() {
  const size = new THREE.Vector2()
  let target: THREE.WebGLRenderTarget | null = null
  let depthOnlyMaterial: THREE.MeshDepthMaterial | null = null

  function dispose() {
    target?.dispose()
    target = null
    depthOnlyMaterial?.dispose()
    depthOnlyMaterial = null
  }

  function capture(
    renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera,
    excludedRoots: readonly THREE.Object3D[],
  ) {
    const width = Math.max(1, Math.round(size.x * DEPTH_SCALE))
    const height = Math.max(1, Math.round(size.y * DEPTH_SCALE))
    if (!target) {
      target = new THREE.WebGLRenderTarget(width, height, {
        depthTexture: new THREE.DepthTexture(width, height, THREE.UnsignedIntType),
        depthBuffer: true,
        stencilBuffer: false,
      })
    } else if (target.width !== width || target.height !== height) {
      target.setSize(width, height)
    }
    depthOnlyMaterial ??= new THREE.MeshDepthMaterial({ colorWrite: false, side: THREE.DoubleSide })
    const previousOverride = scene.overrideMaterial
    const hidden: THREE.Object3D[] = []
    const skipped: THREE.Material[] = []
    const gl = renderer.getContext()
    // Never leave the target bound as a sampler during a recapture.
    const destination = target
    const override = depthOnlyMaterial
    withOffscreenPass(renderer, () => {
      try {
        renderer.autoClear = false
        for (const root of excludedRoots) {
          if (!root.visible) continue
          root.visible = false
          hidden.push(root)
        }
        hideNonDepthObjects(scene, hidden, skipped)
        scene.overrideMaterial = override
        renderer.setRenderTarget(destination)
        renderer.clear(false, true, false)
        gl.colorMask(false, false, false, false)
        renderer.render(scene, camera)
      } finally {
        gl.colorMask(true, true, true, true)
        renderer.state.buffers.color.setMask(true)
        scene.overrideMaterial = previousOverride
        for (const material of skipped) material.visible = true
        for (const node of hidden) node.visible = true
      }
    })
  }

  function render(
    renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera,
    roots: readonly THREE.Object3D[], draw: () => void, shadowRoot?: THREE.Object3D | null,
  ) {
    const materials = roots.length ? activeMaterials(scene, camera, roots) : null
    if (!materials?.size) {
      dispose()
      draw()
      return
    }
    renderer.getDrawingBufferSize(size)
    bindDepth(materials, null, camera, size)
    if (size.x > 0 && size.y > 0) {
      capture(renderer, scene, camera, shadowRoot ? [...roots, shadowRoot] : roots)
      bindDepth(materials, target, camera, size)
    }
    try { draw() } finally { bindDepth(materials, null, camera, size) }
  }

  return { render, dispose }
}
