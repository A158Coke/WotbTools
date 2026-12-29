import * as THREE from 'three'
import { disposeObject3D } from '../../src/scene/materialDispose.js'
import { isSoftParticleActive } from '../../src/scene/particleDepth.js'
import { applyMapEffects } from '../../src/scene/playback/mapEffectClock.js'
import { buildAttachmentMeshParticles } from '../../src/scene/tankViewer/attachmentMeshParticles.js'

export function detachedMeshLayer() {
  const frame = [0, 0, 1, 1]
  const one = () => ({ keys: [[0, 1, 0, 0]], hold: [0] })
  return {
    name: 'burst', mesh: 0, texture: 0, frames: [frame], rect: frame,
    blend: 'additive', doubleSided: true, backSide: false, softDepthSlope: 4, environmentFog: true,
    position: [0, 0, 0], offset: 13, repeatCount: 1, duration: 1.25, life: .75, lifeVariation: 0,
    count: 4, countVariation: 0, radius: .00001, innerRadius: 0, emissionBasis: [0, 0, 0, 1],
    speed: 0, speedVariation: 0, velocityOverLife: [[0, 1]],
    size: [1, 1, 1], sizeVariation: [0, 0, 0], sizeOverLife: [[0, 1]],
    angleVariation: [0, 0, 0], orientation: 8, color: [1, 1, 1], alphaSegments: one(),
    uvScale: [1, 1], uvSpeed: [1, 0],
    mask: { texture: 1, frames: [frame], scale: [1, 1], speed: [2, 0] },
    vertexAnimation: { texture: 2, frames: [frame], overLife: one(), masked: false,
      scale: [1, 1], speed: [1, 0], randomFrameOnStart: false, amplitude: .5 },
    detachedBurst: { schema: 1, finish: .5, end: .25, gap: 1,
      poses: Array.from({ length: 75 }, () => [0, 0, 0, 0, 0, 0, 1]) },
  }
}

function atlas(data) {
  const map = new THREE.DataTexture(new Uint8Array(data), 2, 1)
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.minFilter = map.magFilter = THREE.LinearFilter
  map.needsUpdate = true
  return map
}

export async function verifyDetachedMesh(renderer) {
  const source = new THREE.Group()
  source.userData.wotbDetachedMeshes = { schema: 1, layers: [detachedMeshLayer()] }
  const geometry = new THREE.PlaneGeometry(.5, .5)
  // Orientation 8 maps authored Y to screen X. Every vertex reads the
  // same texel so the animated normal shifts an intact eight-pixel square.
  for (let i = 0; i < geometry.attributes.position.count; i++) {
    geometry.attributes.normal.setXYZ(i, 0, 1, 0)
    geometry.attributes.uv.setXY(i, .25, .5)
  }
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
  const maps = [
    atlas([192, 128, 64, 255, 64, 128, 192, 255]),
    atlas([255, 255, 255, 255, 255, 255, 255, 64]),
    atlas([0, 0, 0, 255, 255, 0, 0, 255]),
  ]
  const parser = { getDependency: async (kind, index) => kind === 'mesh' ? (index === 0 ? mesh : null) : maps[index] }
  const scene = new THREE.Scene().add(source)
  scene.background = new THREE.Color(0)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 7)
  camera.position.z = 4
  const previous = renderer.getRenderTarget()
  const target = new THREE.WebGLRenderTarget(32, 32)
  const pixels = new Uint8Array(32 * 32 * 4)
  const depth = new THREE.DataTexture(new Float32Array(1), 1, 1, THREE.RedFormat, THREE.FloatType)
  // A surface half a unit behind the mesh attenuates alpha by 1-exp(-1).
  const half = renderer.capabilities.logarithmicDepthBuffer ? Math.log2(5.5) / 3 : 7 * 3.5 / (4.5 * 6)
  const faded = 1 - Math.exp(-1)
  let samples = 0
  try {
    const { group, materials, builtEntries } = await buildAttachmentMeshParticles({ scene: source, parser }, undefined,
      { allowDetached: true })
    source.add(group)
    if (builtEntries !== 1 || materials.length !== 3) throw new Error('Detached mesh slot count')
    for (const { uniforms } of materials) {
      uniforms.uSoftDepth.value = depth
      uniforms.uSoftDepthClip.value.set(1, 7)
      uniforms.uSoftDepthSize.value.set(32, 32)
    }
    renderer.setRenderTarget(target)
    // At ages 0, .25, .5 the displacement is -.5, 0, +.5. The mask
    // advances twice as fast as the albedo, so only the middle sample
    // uses the 64/255 alpha texel. The last pose is in the emission tail.
    for (const [time, surface, center, color] of [
      [13, 1], [13.25, 1, 8, [192, 128, 64]], [13.5, 1, 16, [32, 32, 32]],
      [13.75, 1, 24, [64, 128, 192]], [13.75, half, 24, [64, 128, 192].map(n => n * faded)],
      [13.75, 0, 24, [0, 0, 0]], [14, 1], [14.25, 1], [13.5, 1, 16, [32, 32, 32]],
      [13.25, 1, 8, [192, 128, 64]], [13, 1],
    ]) {
      applyMapEffects({ sceneSeconds: time, battleSeconds: -1 }, materials, undefined, null)
      if (materials.filter(isSoftParticleActive).length !== (color ? 1 : 0)) throw new Error('Detached soft clock at ' + time)
      depth.image.data[0] = surface
      depth.needsUpdate = true
      renderer.render(scene, camera)
      renderer.readRenderTargetPixels(target, 0, 0, 32, 32, pixels)
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
        const inside = color && Math.abs(x + .5 - center) < 4 && Math.abs(y + .5 - 16) < 4
        const start = (y * 32 + x) * 4
        for (let c = 0; c < 3; c++) {
          const expected = inside ? color[c] : 0
          const actual = pixels[start + c]
          if (Math.abs(actual - expected) > 1) {
            throw new Error('Detached mesh pixel ' + JSON.stringify({ time, surface, x, y, c, expected, actual }))
          }
        }
      }
      samples++
    }
  } finally {
    renderer.setRenderTarget(previous)
    target.dispose()
    disposeObject3D(source)
  }
  return samples
}
