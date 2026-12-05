import * as THREE from 'three'

type SoftMaterials = readonly THREE.ShaderMaterial[]

function bindDepth(materials: SoftMaterials, target: THREE.WebGLRenderTarget | null, camera: THREE.PerspectiveCamera) {
  for (const { uniforms } of materials) {
    uniforms.uSoftDepth.value = target?.depthTexture ?? null
    uniforms.uSoftDepthSize.value.set(target?.width ?? 0, target?.height ?? 0)
    uniforms.uSoftDepthClip.value.set(camera.near, camera.far)
  }
}

export function createAttachmentParticleDepth() {
  const size = new THREE.Vector2()
  let target: THREE.WebGLRenderTarget | null = null

  function dispose() {
    target?.dispose()
    target = null
  }

  function capture(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, materials: SoftMaterials) {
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
    // Never bind the depth image to a sampler while that same image is attached.
    bindDepth(materials, null, camera)
    try {
      renderer.autoClear = false
      renderer.shadowMap.autoUpdate = false
      renderer.setRenderTarget(target)
      renderer.clear(true, true, false)
      renderer.render(scene, camera)
    } finally {
      renderer.setRenderTarget(previousTarget, previousFace, previousMipmap)
      renderer.autoClear = previousClear
      renderer.shadowMap.autoUpdate = previousShadowUpdate
    }
    bindDepth(materials, target, camera)
  }

  return { capture, dispose }
}
