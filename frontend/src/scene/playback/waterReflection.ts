import * as THREE from 'three'

export const WATER_REFLECTION_SCALE = 0.5
const CLIP_BIAS = 0.003

export interface WaterReflectionOptions {
  deferTargetResize?: () => boolean
  getWaterMeshes: () => THREE.Object3D[] | null | undefined
  getWaterLevel: () => number | null | undefined
  scale?: number
  intervalFrames?: number
  getExcludedRoots?: () => Array<THREE.Object3D | null | undefined> | null | undefined
  getRefractionExcludedRoots?: () => readonly THREE.Object3D[] | undefined
}

export interface WaterReflection {
  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, timer?: { begin(pass: string): boolean; end(): void } | null): void
  setEnabled(on: boolean): void
  setRefractionEnabled(on: boolean): void
  requestRefresh(): void
  configure(options: { scale?: number; intervalFrames?: number }): void
  debugTarget(): THREE.WebGLRenderTarget | null
  dispose(): void
}

const _mirrorForward = new THREE.Vector3()
const _mirrorRotation = new THREE.Matrix4()
const _mirrorUp = new THREE.Vector3()
const _mirrorLookTarget = new THREE.Vector3()
const _mirrorPlane = new THREE.Plane()
const _mirrorPlaneNormal = new THREE.Vector3(0, 1, 0)
const _mirrorClip = new THREE.Vector4()
const _mirrorQ = new THREE.Vector4()
const _worldBox = new THREE.Box3()
const _drawingSize = new THREE.Vector2()

export function mirrorCameraForPlane(
  camera: THREE.PerspectiveCamera,
  level: number,
  out: THREE.PerspectiveCamera,
): boolean {
  if (!Number.isFinite(level) || !(camera.position.y > level + 1e-3)) return false
  out.position.set(camera.position.x, 2 * level - camera.position.y, camera.position.z)
  camera.getWorldDirection(_mirrorForward)
  _mirrorForward.y *= -1
  _mirrorRotation.extractRotation(camera.matrixWorld)
  _mirrorUp.set(0, 1, 0).applyMatrix4(_mirrorRotation)
  _mirrorUp.y *= -1
  if (Math.abs(_mirrorUp.dot(_mirrorForward)) > 0.9999) return false
  out.up.copy(_mirrorUp)
  out.lookAt(_mirrorLookTarget.copy(out.position).add(_mirrorForward))
  out.near = camera.near
  out.far = camera.far
  out.fov = camera.fov
  out.aspect = camera.aspect
  // Screen-space sampled reflection must use the same off-centre principal point.
  if (camera.view && camera.view.enabled) {
    const v = camera.view
    out.setViewOffset(v.fullWidth, v.fullHeight, v.offsetX, v.offsetY, v.width, v.height)
  } else {
    out.clearViewOffset()
  }
  out.updateProjectionMatrix()
  out.updateMatrixWorld(true)
  out.matrixWorldInverse.copy(out.matrixWorld).invert()

  _mirrorPlane.set(_mirrorPlaneNormal.set(0, 1, 0), -level)
  _mirrorPlane.applyMatrix4(out.matrixWorldInverse)
  _mirrorClip.set(_mirrorPlane.normal.x, _mirrorPlane.normal.y, _mirrorPlane.normal.z, _mirrorPlane.constant)
  const pm = out.projectionMatrix
  _mirrorQ.set(
    (Math.sign(_mirrorClip.x) + pm.elements[8]) / pm.elements[0],
    (Math.sign(_mirrorClip.y) + pm.elements[9]) / pm.elements[5],
    -1.0,
    (1.0 + pm.elements[10]) / pm.elements[14],
  )
  const denom = _mirrorClip.dot(_mirrorQ)
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-8) return false
  _mirrorClip.multiplyScalar(2.0 / denom)
  pm.elements[2] = _mirrorClip.x
  pm.elements[6] = _mirrorClip.y
  pm.elements[10] = _mirrorClip.z + 1.0 - CLIP_BIAS
  pm.elements[14] = _mirrorClip.w
  out.projectionMatrixInverse.copy(pm).invert()
  return true
}

export function createWaterReflection({
  deferTargetResize,
  getWaterMeshes,
  getWaterLevel,
  getExcludedRoots,
  getRefractionExcludedRoots,
  scale = WATER_REFLECTION_SCALE,
  intervalFrames = 1,
}: WaterReflectionOptions): WaterReflection {
  let enabled = false
  let frame = 0
  let forceRefresh = false
  let rtScale = scale
  let updateInterval = Math.max(1, Math.floor(intervalFrames) || 1)
  let target: THREE.WebGLRenderTarget | null = null
  let targetScale = scale
  let targetW = 0
  let targetH = 0
  const virtualCamera = new THREE.PerspectiveCamera()
  const reflectionMatrix = new THREE.Matrix4()
  const materials = new Set<THREE.ShaderMaterial>()
  let refractionEnabled = false
  let refractionTarget: THREE.WebGLRenderTarget | null = null
  let activeMeshes: THREE.Object3D[] | null = null

  function bindRefraction(mat: THREE.ShaderMaterial, refraction: THREE.WebGLRenderTarget | null, far = 1): void {
    if (!mat.uniforms.uHasRefractionProps?.value) return
    mat.uniforms.uUseRefraction.value = refraction ? 1 : 0
    mat.uniforms.uRefractionTex.value = refraction?.texture ?? null
    mat.uniforms.uRefractionDepth.value = refraction?.depthTexture ?? null
    mat.uniforms.uRefractionFar.value = far
    const transparent = refraction === null
    if (mat.transparent !== transparent) {
      mat.transparent = transparent
      // The client opaque water pass has no polygon offset. Forward bias can hide shoreline layers.
      mat.polygonOffset = transparent
      mat.needsUpdate = true
    }
  }

  function releaseRefraction(): void {
    for (const mat of materials) bindRefraction(mat, null)
    refractionTarget?.dispose()
    refractionTarget = null
  }

  function ensureRefractionTarget(w: number, h: number): THREE.WebGLRenderTarget {
    if (!refractionTarget || refractionTarget.width !== w || refractionTarget.height !== h) {
      releaseRefraction()
      refractionTarget = new THREE.WebGLRenderTarget(w, h, {
        depthTexture: new THREE.DepthTexture(w, h, THREE.UnsignedIntType),
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      })
      refractionTarget.texture.colorSpace = THREE.SRGBColorSpace
    }
    return refractionTarget
  }
  const waterBounds = new THREE.Box3()
  const frustum = new THREE.Frustum()
  const projScreen = new THREE.Matrix4()
  let boundsKey: THREE.Object3D[] | null = null
  let boundsValid = false
  let lastWaterVisible = true

  function clearTrackedMeshes(): void {
    releaseRefraction()
    for (const mat of materials) {
      mat.uniforms.uUseReflection.value = 0
      if (mat.uniforms.uReflectionTex) mat.uniforms.uReflectionTex.value = null
    }
    materials.clear()
    activeMeshes = null
    boundsKey = null
    boundsValid = false
    waterBounds.makeEmpty()
    lastWaterVisible = true
  }

  function collectMaterials(meshes: THREE.Object3D[]): void {
    for (const mesh of meshes) {
      const m = mesh as THREE.Mesh
      const list = Array.isArray(m.material) ? m.material : (m.material ? [m.material] : [])
      for (const mat of list) {
        const sm = mat as THREE.ShaderMaterial
        if (sm?.uniforms && sm.uniforms.uReflectionTex) materials.add(sm)
      }
    }
  }

  function refreshWaterBounds(meshes: THREE.Object3D[]): void {
    if (boundsKey === meshes) return
    boundsKey = meshes
    boundsValid = false
    waterBounds.makeEmpty()
    let boxes = 0
    for (const mesh of meshes) {
      const geometry = (mesh as THREE.Mesh).geometry
      if (!geometry || typeof geometry.computeBoundingBox !== 'function') return
      mesh.updateWorldMatrix(true, false)
      if (!geometry.boundingBox) geometry.computeBoundingBox()
      const box = geometry.boundingBox
      if (!box || box.isEmpty()) return
      _worldBox.copy(box).applyMatrix4(mesh.matrixWorld)
      const e = _worldBox.min
      const f = _worldBox.max
      if (![e.x, e.y, e.z, f.x, f.y, f.z].every(Number.isFinite)) return
      waterBounds.union(_worldBox)
      boxes++
    }
    if (!boxes || waterBounds.isEmpty()) return
    boundsValid = true
  }

  function waterProbablyVisible(camera: THREE.PerspectiveCamera, meshes: THREE.Object3D[]): boolean {
    camera.updateMatrixWorld()
    refreshWaterBounds(meshes)
    if (!boundsValid) return true
    frustum.setFromProjectionMatrix(projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    return frustum.intersectsBox(waterBounds)
  }

  function ensureTarget(renderer: THREE.WebGLRenderer): void {
    // Scheduled renders and explicit refreshes can both run during the animation.
    // Reuse both water passes' dimensions unless the quality scale changed.
    if (target && targetScale === rtScale && deferTargetResize?.()) return
    targetScale = rtScale
    const size = renderer.getDrawingBufferSize(_drawingSize)
    const factor = THREE.MathUtils.clamp(rtScale, 0.25, 1)
    const w = Math.max(64, Math.floor(size.x * factor))
    const h = Math.max(64, Math.floor(size.y * factor))
    if (target && targetW === w && targetH === h) return
    target?.dispose()
    target = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    })
    target.texture.colorSpace = THREE.SRGBColorSpace
    targetW = w
    targetH = h
  }

  return {
    update(renderer, scene, camera, timer) {
      if (!enabled) return
      frame++
      const scheduled = forceRefresh || updateInterval <= 1 || (frame - 1) % updateInterval === 0
      const level = getWaterLevel()
      const meshes = getWaterMeshes()
      if (activeMeshes !== meshes && (!meshes || activeMeshes?.length !== meshes.length
        || !meshes.every((mesh, i) => mesh === activeMeshes?.[i]))) {
        clearTrackedMeshes()
        activeMeshes = meshes ?? null
        if (meshes) collectMaterials(meshes)
      }
      if (level == null || !meshes || !meshes.length) {
        clearTrackedMeshes()
        if (scheduled) forceRefresh = false
        return
      }
      const visible = waterProbablyVisible(camera, meshes)
      const reentered = visible && !lastWaterVisible
      lastWaterVisible = visible
      if (!scheduled && !reentered) return
      if (!visible) return
      forceRefresh = false
      if (!mirrorCameraForPlane(camera, level, virtualCamera)) {
        for (const mat of materials) {
          mat.uniforms.uUseReflection.value = 0
          bindRefraction(mat, null)
        }
        return
      }
      reflectionMatrix.set(
        0.5, 0, 0, 0.5,
        0, 0.5, 0, 0.5,
        0, 0, 0.5, 0.5,
        0, 0, 0, 1,
      )
      reflectionMatrix.multiply(virtualCamera.projectionMatrix)
      reflectionMatrix.multiply(virtualCamera.matrixWorldInverse)
      ensureTarget(renderer)
      if (!target) return

      const hidden = new Map<THREE.Object3D, boolean>()
      const hide = (roots: readonly (THREE.Object3D | null | undefined)[]) => {
        for (const root of roots) {
          if (!root || hidden.has(root)) continue
          hidden.set(root, root.visible)
          root.visible = false
        }
      }
      let refractionHidden: Set<THREE.Material> | undefined
      const prevTarget = renderer.getRenderTarget()
      const shadowMap = renderer.shadowMap
      const { autoUpdate, needsUpdate } = shadowMap
      const refraction = refractionEnabled && [...materials].some((mat) => mat.uniforms.uHasRefractionProps?.value)
        ? ensureRefractionTarget(target.width, target.height) : null
      const activeTimer = timer?.begin('reflection') ? timer : null
      try {
        hide(meshes)
        hide(getExcludedRoots?.() ?? [])
        // The main render owns shadow-map updates. Water passes sample the existing map.
        shadowMap.autoUpdate = false
        shadowMap.needsUpdate = false
        renderer.setRenderTarget(target)
        renderer.render(scene, virtualCamera)
        if (refraction) {
          hide(getRefractionExcludedRoots?.() ?? [])
          // A translucent draw without depth would be composited here and again over the water.
          const excludedMaterials = new Set<THREE.Material>()
          refractionHidden = excludedMaterials
          scene.traverseVisible(object => {
            const material = (object as THREE.Mesh).material
            const assigned = Array.isArray(material) ? material : (material ? [material] : [])
            for (const mat of assigned) {
              if (!mat?.visible || !mat.transparent || mat.depthWrite) continue
              excludedMaterials.add(mat)
              mat.visible = false
            }
          })
          renderer.setRenderTarget(refraction)
          renderer.render(scene, camera)
        }
      } finally {
        shadowMap.autoUpdate = autoUpdate
        shadowMap.needsUpdate = needsUpdate
        for (const [object, visible] of hidden) object.visible = visible
        if (refractionHidden) for (const mat of refractionHidden) mat.visible = true
        activeTimer?.end()
        renderer.setRenderTarget(prevTarget)
      }
      for (const mat of materials) {
        mat.uniforms.uReflectionTex.value = target.texture
        mat.uniforms.uUseReflection.value = 1
        bindRefraction(mat, refraction, camera.far)
        if (mat.uniforms.uReflectionMatrix) mat.uniforms.uReflectionMatrix.value.copy(reflectionMatrix)
      }
    },
    setEnabled(on) {
      enabled = on
      if (!on) {
        clearTrackedMeshes()
        target?.dispose()
        target = null
        targetW = 0
        targetH = 0
        frame = 0
        forceRefresh = false
      }
    },
    setRefractionEnabled(on) {
      if (refractionEnabled === on) return
      refractionEnabled = on
      if (!on) releaseRefraction()
      forceRefresh = true
    },
    requestRefresh() {
      forceRefresh = true
    },
    configure(options) {
      if (typeof options?.scale === 'number' && Number.isFinite(options.scale)) rtScale = options.scale
      if (typeof options?.intervalFrames === 'number' && Number.isFinite(options.intervalFrames)) {
        updateInterval = Math.max(1, Math.floor(options.intervalFrames) || 1)
      }
    },
    debugTarget: () => target,
    dispose() {
      clearTrackedMeshes()
      target?.dispose()
      target = null
      targetW = 0
      targetH = 0
      frame = 0
      forceRefresh = false
    },
  }
}
