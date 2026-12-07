import * as THREE from 'three'

type SoftMaterials = readonly THREE.ShaderMaterial[]
const DEPTH_SCALE = 0.5

function spriteSoftDepthActive(
  uniforms: THREE.ShaderMaterial['uniforms'],
  defines: THREE.ShaderMaterial['defines'],
  elapsed: number,
  duration: number,
): boolean {
  const interval = uniforms.uInterval?.value as THREE.Vector2 | undefined
  if (!interval) return true
  const playOnce = Boolean(defines?.PLAY_ONCE)
  const effectTime = playOnce || !(duration > 0) ? elapsed : elapsed % duration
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
  elapsed: number,
  duration: number,
): boolean {
  const timing = uniforms.uTiming?.value as THREE.Vector4 | undefined
  if (!timing) return true
  const playOnce = Boolean(defines?.PLAY_ONCE)
  const phase = playOnce || !(duration > 0) ? elapsed : elapsed % duration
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

export function activeMapSoftDepthMaterials(materials: SoftMaterials) {
  return materials.filter(({ uniforms, defines, userData }) => {
    if (!uniforms.uSoftDepth) return false
    const time = uniforms.uTime?.value ?? 0
    const offset = uniforms.uOffset?.value ?? 0
    const stop = uniforms.uStopAt?.value ?? -1
    if (time < offset || (stop >= 0 && time >= stop)) return false
    const elapsed = time - offset + (uniforms.uPrewarm?.value ?? 0)
    const duration = uniforms.uDuration?.value ?? 0
    const repeats = uniforms.uRepeatCount?.value ?? 0
    if (repeats > 0 && elapsed >= duration * repeats) return false
    if (userData.mapSoftDepthEnd !== undefined && elapsed >= userData.mapSoftDepthEnd) return false
    if (!spriteSoftDepthActive(uniforms, defines, elapsed, duration)) return false
    return meshParticleSoftDepthActive(uniforms, defines, elapsed, duration)
  })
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

function shouldHideMeshForDepth(mats: readonly (THREE.Material | null | undefined)[]): boolean {
  if (!mats.length) return false
  if (mats.every(m => !m || m.transparent || m.depthWrite === false)) return true
  // Plain MeshDepthMaterial override has neither alpha-test maps nor custom shader discard
  // (e.g. billboard foliage uAlphaCut / grass uAlphaCutoff / standard alphaTest), so skip cutout
  // meshes here to prevent solid card-shaped depth from occluding soft particles behind holes.
  return mats.some(m => !!m && !m.transparent && m.depthWrite !== false && isAlphaCutoutMaterial(m))
}

function hideNonDepthObjects(node: THREE.Object3D, hidden: THREE.Object3D[]) {
  if (!node.visible) return
  if (node.userData?.isSky || (node as THREE.Points).isPoints
      || (node as THREE.Line).isLine || (node as THREE.Sprite).isSprite) {
    node.visible = false
    hidden.push(node)
    return
  }
  const mesh = node as THREE.Mesh
  if (mesh.material) {
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    if (shouldHideMeshForDepth(mats)) {
      node.visible = false
      hidden.push(node)
      return
    }
  }
  for (const child of node.children) hideNonDepthObjects(child, hidden)
}

export function createParticleDepth() {
  const size = new THREE.Vector2()
  let target: THREE.WebGLRenderTarget | null = null
  let depthOnlyMaterial: THREE.MeshDepthMaterial | null = null

  let bound: SoftMaterials = []
  function unbind() {
    for (const { uniforms } of bound) {
      uniforms.uSoftDepth.value = null
      uniforms.uSoftDepthSize.value.set(0, 0)
    }
    bound = []
  }

  function dispose() {
    unbind()
    target?.dispose()
    target = null
    depthOnlyMaterial?.dispose()
    depthOnlyMaterial = null
  }

  function capture(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    materials: SoftMaterials,
    excludedRoots: readonly THREE.Object3D[] = [],
  ) {
    unbind()
    if (!materials.length) {
      dispose()
      return
    }
    renderer.getDrawingBufferSize(size)
    if (!size.x || !size.y) return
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
    const previousTarget = renderer.getRenderTarget()
    const previousFace = renderer.getActiveCubeFace()
    const previousMipmap = renderer.getActiveMipmapLevel()
    const previousClear = renderer.autoClear
    const previousShadowUpdate = renderer.shadowMap.autoUpdate
    const previousShadowNeedsUpdate = renderer.shadowMap.needsUpdate
    const previousOverride = scene.overrideMaterial
    const visibleRoots = excludedRoots.filter(root => root.visible)
    const hiddenNodes: THREE.Object3D[] = []
    const gl = renderer.getContext?.() as WebGLRenderingContext | null | undefined
    const hasColorMask = typeof gl?.colorMask === 'function'
    // Never bind the depth image to a sampler while that same image is attached.
    bindDepth(materials, null, camera, size)
    try {
      renderer.autoClear = false
      renderer.shadowMap.autoUpdate = false
      renderer.shadowMap.needsUpdate = false
      for (const root of visibleRoots) root.visible = false
      hideNonDepthObjects(scene, hiddenNodes)
      scene.overrideMaterial = depthOnlyMaterial
      renderer.setRenderTarget(target)
      renderer.clear(false, true, false)
      if (hasColorMask) gl.colorMask(false, false, false, false)
      renderer.render(scene, camera)
    } finally {
      if (hasColorMask) gl.colorMask(true, true, true, true)
      renderer.state?.buffers?.color?.setMask?.(true)
      scene.overrideMaterial = previousOverride
      renderer.setRenderTarget(previousTarget, previousFace, previousMipmap)
      renderer.autoClear = previousClear
      renderer.shadowMap.autoUpdate = previousShadowUpdate
      renderer.shadowMap.needsUpdate = previousShadowNeedsUpdate
      for (const node of hiddenNodes) node.visible = true
      for (const root of visibleRoots) root.visible = true
    }
    bindDepth(materials, target, camera, size)
    bound = materials
  }

  return { capture, unbind, dispose }
}
