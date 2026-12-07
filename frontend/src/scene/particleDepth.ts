import * as THREE from 'three'

type SoftMaterials = readonly THREE.ShaderMaterial[]

export function activeMapSoftDepthMaterials(materials: SoftMaterials) {
  return materials.filter(({ uniforms, userData }) => {
    if (!uniforms.uSoftDepth) return false
    const time = uniforms.uTime?.value ?? 0
    const offset = uniforms.uOffset?.value ?? 0
    const stop = uniforms.uStopAt?.value ?? -1
    if (time < offset || (stop >= 0 && time >= stop)) return false
    const elapsed = time - offset + (uniforms.uPrewarm?.value ?? 0)
    const repeats = uniforms.uRepeatCount?.value ?? 0
    if (repeats > 0 && elapsed >= uniforms.uDuration?.value * repeats) return false
    return userData.mapSoftDepthEnd === undefined || elapsed < userData.mapSoftDepthEnd
  })
}

function bindDepth(materials: SoftMaterials, target: THREE.WebGLRenderTarget | null, camera: THREE.PerspectiveCamera) {
  for (const { uniforms } of materials) {
    uniforms.uSoftDepth.value = target?.depthTexture ?? null
    uniforms.uSoftDepthSize.value.set(target?.width ?? 0, target?.height ?? 0)
    uniforms.uSoftDepthClip.value.set(camera.near, camera.far)
  }
}

export function createParticleDepth() {
  const size = new THREE.Vector2()
  let target: THREE.WebGLRenderTarget | null = null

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
    if (!target) {
      target = new THREE.WebGLRenderTarget(size.x, size.y, {
        depthTexture: new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType),
      })
    } else {
      target.setSize(size.x, size.y)
    }
    const previousTarget = renderer.getRenderTarget()
    const previousFace = renderer.getActiveCubeFace()
    const previousMipmap = renderer.getActiveMipmapLevel()
    const previousClear = renderer.autoClear
    const previousShadowUpdate = renderer.shadowMap.autoUpdate
    const previousShadowNeedsUpdate = renderer.shadowMap.needsUpdate
    const visibleRoots = excludedRoots.filter(root => root.visible)
    // Never bind the depth image to a sampler while that same image is attached.
    bindDepth(materials, null, camera)
    try {
      renderer.autoClear = false
      renderer.shadowMap.autoUpdate = false
      renderer.shadowMap.needsUpdate = false
      for (const root of visibleRoots) root.visible = false
      renderer.setRenderTarget(target)
      renderer.clear(true, true, false)
      renderer.render(scene, camera)
    } finally {
      renderer.setRenderTarget(previousTarget, previousFace, previousMipmap)
      renderer.autoClear = previousClear
      renderer.shadowMap.autoUpdate = previousShadowUpdate
      renderer.shadowMap.needsUpdate = previousShadowNeedsUpdate
      for (const root of visibleRoots) root.visible = true
    }
    bindDepth(materials, target, camera)
    bound = materials
  }

  return { capture, unbind, dispose }
}
