import * as THREE from 'three'
import { calculate, withGapOrigin } from '../../src/scene/penetration.js'
import { penetrationChance } from '../../src/scene/armorInspectorChance.ts'
import { populateSpacedArmorScene } from '../../src/scene/viewer/armorPlateModel.ts'
import { createArmorShaderContext, createDepthStencilTexture } from '../../src/scene/viewer/armorShaders.ts'
import { createHeatmapPasses } from '../../src/scene/viewer/heatmapPasses.ts'
import { createJudgmentHits } from '../../src/scene/viewer/judgmentHits.ts'
import { createSpacedSecondTargets } from '../../src/scene/viewer/spacedSecondTargets.ts'

export function probeHeatLayerPixels(floatCapable = true) {
  const size = 31
  const center = (size - 1) / 2
  const penetration = 200
  const renderer = new THREE.WebGLRenderer({ antialias: false })
  renderer.setSize(size, size)
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
  camera.updateMatrixWorld()
  const ctx = createArmorShaderContext()
  const depthRT = new THREE.WebGLRenderTarget(size, size, {
    type: floatCapable ? THREE.HalfFloatType : THREE.UnsignedByteType, depthTexture: createDepthStencilTexture(size, size), stencilBuffer: true,
  })
  const stateRT = new THREE.WebGLRenderTarget(size, size)
  const readRT = new THREE.WebGLRenderTarget(size, size, { type: THREE.FloatType })
  const targets = createSpacedSecondTargets(() => renderer, () => floatCapable, () => true)
  const omit = new THREE.MeshBasicMaterial({ colorWrite: false })
  const spacedOmit = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide })
  const reader = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D source; void main() { gl_FragColor = texture2D(source, vec2(0.5)); }',
    uniforms: { source: { value: null } },
  }))
  const sampleScene = new THREE.Scene()
  sampleScene.add(reader)
  const readPixel = (scene) => {
    renderer.setRenderTarget(readRT)
    renderer.autoClear = true
    renderer.render(scene, camera)
    const pixel = new Float32Array(4)
    renderer.readRenderTargetPixels(readRT, center, center, 1, 1, pixel)
    return Array.from(pixel)
  }
  const sampleLayer = (texture) => {
    reader.material.uniforms.source.value = texture
    return readPixel(sampleScene)[0] * penetration
  }
  const makePlate = (distance, thickness, id, section = 'spaced', back = false) => {
    const geometry = new THREE.PlaneGeometry(4, 4)
    if (back) geometry.rotateY(Math.PI)
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
    mesh.position.z = -distance
    mesh.userData = { armorSection: section, armorSectionOrig: section === 'spaced' ? 'gun' : section,
      armorPlateId: id, armorThickness: thickness }
    return mesh
  }

  function runCase(spaced, primary, external = []) {
    const source = new THREE.Scene()
    const primaryScene = new THREE.Scene()
    const spacedScene = new THREE.Scene()
    const primaryMaterial = ctx.penetrationMaterial(primary.userData.armorThickness)
    const primaryMesh = new THREE.Mesh(primary.geometry, primaryMaterial)
    const observed = new Set([primaryMaterial, primary.material])
    source.add(primary, ...spaced, ...external)
    source.updateMatrixWorld(true)
    primaryMesh.position.copy(primary.position)
    primaryScene.add(primaryMesh)
    primaryMaterial.transparent = false
    primaryMaterial.uniforms.isExplosive.value = true
    primaryMaterial.uniforms.penetration.value = penetration
    primaryMaterial.uniforms.ricochet.value = Math.PI / 2
    primaryMaterial.uniforms.resolution.value.set(size, size)
    // 读取生产片元着色器算出的概率，沿用 readArmorPixels 的调试输出方式。
    primaryMaterial.fragmentShader = primaryMaterial.fragmentShader.replace(
      'gl_FragColor.a *= opacity;', 'gl_FragColor = vec4(penChance, 0.0, 0.0, 1.0);',
    )
    populateSpacedArmorScene(spacedScene, { primary: [primary], spaced, external }, {
      omit, spacedOmit, externalDepth: omit, spacedMaterial: ctx.spacedMaterial, externalMaterial: ctx.externalMaterial,
    }, penetration, null)
    for (const mesh of spacedScene.children) {
      if (mesh.material !== omit && mesh.material !== spacedOmit) observed.add(mesh.material)
    }
    const pass = createHeatmapPasses({
      getRenderer: () => renderer, getCamera: () => camera, getSelectedShell: () => ({ type: 'HEAT' }),
      getPrimaryArmorScene: () => primaryScene, getSpacedArmorScene: () => spacedScene, getSpacedStateScene: () => null,
      ensureSpacedSecondTargets: targets.ensure, syncPenetrationRT: () => depthRT, ensureSpacedStateRT: () => stateRT,
      syncCloneMatrices() {}, computeGunClipPlane() {}, getGunClipPlane: () => null,
      spacedRTFloatCapable: () => floatCapable, rcUniforms: ctx.rcUniforms,
    })
    const raycaster = new THREE.Raycaster()
    raycaster.setFromCamera(new THREE.Vector2(0, 0), camera)
    const judgment = createJudgmentHits({ models: { armorModel: source },
      hm: { getGunClipPlane: () => null }, getPlateThickness: () => 0 })
    try {
      pass.renderSpacedArmorPass()
      const gpu = readPixel(primaryScene)
      const { near, second } = targets.ensure()
      const intersects = judgment.intersectArmorDoubleSidedSpaced([source], raycaster)
      const { hits, firstContact } = judgment.collectJudgmentHits(intersects, raycaster.ray.direction)
      const result = calculate({
        shell_type: 'HEAT', penetration, caliber: 120, view_dir: raycaster.ray.direction.clone().negate().toArray(),
        hits: withGapOrigin(hits, firstContact).map(hit => ({
          section: hit.section, plate_id: hit.plateId, thickness: hit.thickness,
          point: hit.point.toArray(), normal: hit.normal.toArray(), part_name: hit.partName,
        })),
      })
      return {
        gpuChance: gpu[0], covered: gpu[3] === 1, cpuChance: penetrationChance(penetration, result.probability_layers),
        armorCount: result.probability_layers.filter(layer => layer.section === 'spaced').length,
        nearMm: sampleLayer(near.texture), secondMm: sampleLayer(second.texture), totalMm: sampleLayer(depthRT.texture),
      }
    } finally {
      for (const mesh of [primary, ...spaced, ...external]) {
        observed.add(mesh.material)
        mesh.geometry.dispose()
      }
      for (const material of observed) material.dispose()
    }
  }

  try {
    if (!floatCapable) {
      const track = runCase([], makePlate(4.08, 35, 0, 'hull'), [
        makePlate(2, 20, 'leftTrack', 'chassis'), makePlate(2, 40, 'rightTrack', 'chassis'),
        makePlate(2.4, 30, 'rightTrack', 'chassis'),
      ])
      const coplanarModules = runCase([], makePlate(4.08, 35, 0, 'hull'), [
        makePlate(2, 20, 'leftTrack', 'chassis'), makePlate(2, 35, 'gun', 'gunBarrel'),
        makePlate(2.4, 20, 'rightTrack', 'chassis'), makePlate(2.6, 35, 'gun', 'gunBarrel'),
      ])
      return { track, coplanarModules }
    }
    const depthToDistance = (depth) => -new THREE.Vector3(0, 0, depth * 2 - 1)
      .applyMatrix4(camera.projectionMatrixInverse).z
    const start = new THREE.Vector3(0, 0, -20).project(camera).z * 0.5 + 0.5
    const openPlate = runCase([makePlate(2, 100, 1, 'spaced', true), makePlate(2.5, 100, 1)], makePlate(3, 35, 0, 'hull'))
    const closePlates = runCase([
      makePlate(20, 10, 1),
      makePlate(depthToDistance(start + 0.8e-6), 60, 2),
      makePlate(depthToDistance(start + 1.5e-6), 10, 3),
    ], makePlate(21, 46, 0, 'hull'))
    const coplanarNear = runCase([
      makePlate(2, 60, 1),
      makePlate(2, 60, 2),
    ], makePlate(3, 30, 0, 'hull'))
    const coplanarSecond = runCase([
      makePlate(1.75, 6, 1),
      makePlate(2, 60, 2, 'spaced', true),
      makePlate(2, 60, 2),
      makePlate(2, 60, 3),
    ], makePlate(2.8, 20, 0, 'hull'))
    const duplicateTrack = runCase([], makePlate(3, 60, 0, 'hull'), [
      makePlate(2, 60, 'leftTrack', 'chassis'), makePlate(2, 80, 'rightTrack', 'chassis'),
    ])
    const duplicateGun = runCase([makePlate(1.75, 10, 1)], makePlate(3, 45, 0, 'hull'), [
      makePlate(2, 60, 'gun', 'gunBarrel'), makePlate(2, 80, 'gun', 'gunBarrel'),
    ])
    const distinctModules = runCase([], makePlate(2.9, 60, 0, 'hull'), [
      makePlate(2, 20, 'leftTrack', 'chassis'), makePlate(2.4, 20, 'rightTrack', 'chassis'),
      makePlate(2.4, 35, 'gun', 'gunBarrel'), makePlate(2.6, 35, 'gun', 'gunBarrel'),
    ])
    return { openPlate, closePlates, coplanarNear, coplanarSecond, duplicateTrack, duplicateGun, distinctModules }
  } finally {
    renderer.setRenderTarget(null)
    targets.dispose()
    ctx.dispose()
    for (const target of [depthRT, stateRT, readRT]) target.dispose()
    depthRT.depthTexture.dispose()
    for (const material of [omit, spacedOmit, reader.material]) material.dispose()
    reader.geometry.dispose()
    renderer.dispose()
  }
}
