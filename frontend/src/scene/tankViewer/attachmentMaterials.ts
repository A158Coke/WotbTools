import * as THREE from 'three'

type Box = { center: number[]; halfSize: number[]; smoothness: number[] }

const triple = (value: unknown): value is number[] =>
  Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)

function ambientBox(value: unknown): Box | null {
  if (!value || typeof value !== 'object') return null
  const box = value as Box
  return triple(box.center) && triple(box.halfSize) && triple(box.smoothness)
    && box.halfSize.every(v => v >= 0) && box.smoothness.every(v => v >= 0) ? box : null
}

export function setupAttachmentMaterials(root: THREE.Object3D) {
  const prepared = new Set<THREE.Material>()
  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return
    // A skinned prop can leave its initial position. The attachment scene is
    // small, so retain the animated meshes until the next frame's pose.
    if (node instanceof THREE.SkinnedMesh) node.frustumCulled = false
    if (!node.geometry.hasAttribute('_wotb_ambient_local')) return
    const material = node.material
    if (!(material instanceof THREE.MeshStandardMaterial) || prepared.has(material)) return
    const box = ambientBox(material.userData.wotbAmbientAttenuationBox)
    if (!box) return
    prepared.add(material)
    const compile = material.onBeforeCompile
    const cacheKey = material.customProgramCacheKey()
    material.customProgramCacheKey = () => cacheKey + '/wotb-ambient-attenuation-box'
    material.onBeforeCompile = (shader, renderer) => {
      compile.call(material, shader, renderer)
      shader.uniforms.wotbAmbientCenter = { value: new THREE.Vector3().fromArray(box.center) }
      shader.uniforms.wotbAmbientHalfSize = { value: new THREE.Vector3().fromArray(box.halfSize) }
      shader.uniforms.wotbAmbientSmoothness = { value: new THREE.Vector3().fromArray(box.smoothness) }
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 _wotb_ambient_local;\nvarying vec3 vWotbAmbientLocal;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWotbAmbientLocal = _wotb_ambient_local;')
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWotbAmbientLocal;\n'
          + 'uniform vec3 wotbAmbientCenter, wotbAmbientHalfSize, wotbAmbientSmoothness;')
        .replace('#include <aomap_fragment>', [
          '#include <aomap_fragment>',
          'vec3 ambientDelta = abs(vWotbAmbientLocal - wotbAmbientCenter);',
          'vec3 outside = vec3(',
          '  wotbAmbientSmoothness.x > 0.0 ? smoothstep(wotbAmbientHalfSize.x - wotbAmbientSmoothness.x, wotbAmbientHalfSize.x, ambientDelta.x) : step(wotbAmbientHalfSize.x, ambientDelta.x),',
          '  wotbAmbientSmoothness.y > 0.0 ? smoothstep(wotbAmbientHalfSize.y - wotbAmbientSmoothness.y, wotbAmbientHalfSize.y, ambientDelta.y) : step(wotbAmbientHalfSize.y, ambientDelta.y),',
          '  wotbAmbientSmoothness.z > 0.0 ? smoothstep(wotbAmbientHalfSize.z - wotbAmbientSmoothness.z, wotbAmbientHalfSize.z, ambientDelta.z) : step(wotbAmbientHalfSize.z, ambientDelta.z));',
          'vec3 enclosed = 1.0 - outside;',
          'float boxOcclusion = 1.0 - enclosed.x * enclosed.y * enclosed.z;',
          'reflectedLight.indirectDiffuse *= boxOcclusion;',
          'reflectedLight.indirectSpecular *= boxOcclusion;',
        ].join('\n'))
    }
    material.needsUpdate = true
  })
}
