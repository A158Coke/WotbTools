import * as THREE from 'three'
import { makeGroundMaterial } from '../src/scene/groundPass.js'

function solid(r, g, b) {
  const texture = new THREE.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1)
  texture.colorSpace = THREE.NoColorSpace
  texture.magFilter = texture.minFilter = THREE.NearestFilter
  texture.generateMipmaps = false
  texture.needsUpdate = true
  return texture
}

export function sampleHeightBlend(renderer, scaledTiles = false) {
  const white = solid(255, 255, 255)
  const black = solid(0, 0, 0)
  const albedo = solid(128, 128, 128)
  const texs = {
    cm: albedo, lm: white, tile0: white, tile1: white,
    mask0: black, mask1: black, hmap0: black, hmap1: black,
  }
  const scene = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  camera.position.z = 3
  const geometry = new THREE.PlaneGeometry(2, 2)
  const target = new THREE.WebGLRenderTarget(8, 8)
  target.texture.colorSpace = THREE.NoColorSpace
  const previousTarget = renderer.getRenderTarget()
  const red = [1, 0, 0], green = [0, 1, 0], blue = [0, 0, 1], uncolored = [0, 0, 0]
  const samples = [
    { id: 'distinct-softness', weights: [0.1, 0.2, 0.3, 0.4],
      colors: [red, green, blue, uncolored], expectedRgb: [26, 51, 77] },
    { id: 'changed-softness-and-layer-colors', weights: [0.4, 0.3, 0.2, 0.1],
      colors: [blue, red, uncolored, green], expectedRgb: [77, 26, 102] },
  ]
  try {
    renderer.setRenderTarget(target)
    return samples.map(({ id, weights, colors, expectedRgb }) => {
      const material = makeGroundMaterial({
        size: 600, texs,
        layers: {
          height_blend: true, flatcolor: false, separate_lm: scaledTiles, scaled_tiles: scaledTiles,
          tiling: [1, 1], tile_scale: [1, 1, 1, 1], tile_colors: colors,
          flat_color: [1, 1, 1], lm_adjust: [0, 1, 1], tilemask_weight: 0,
          hb_scale: [0, 0, 0, 0], hb_offset: [0, 0, 0, 0], hb_softness: weights,
        },
      })
      const mesh = new THREE.Mesh(geometry, material)
      scene.add(mesh)
      try {
        renderer.render(scene, camera)
        const actual = new Uint8Array(4)
        renderer.readRenderTargetPixels(target, 4, 4, 1, 1, actual)
        // 权重总和为 1，每个 RGB 通道只由一个原色层贡献。字节值为 round(2 × 128 × 该层权重)。
        const expected = [...expectedRgb, 255]
        return {
          id, actual: [...actual], expected, defines: material.defines,
          passed: actual.every((channel, index) => Math.abs(channel - expected[index]) <= 1),
        }
      } finally {
        scene.remove(mesh)
        material.dispose()
      }
    })
  } finally {
    renderer.setRenderTarget(previousTarget)
    target.dispose()
    geometry.dispose()
    for (const texture of [white, black, albedo]) texture.dispose()
  }
}
