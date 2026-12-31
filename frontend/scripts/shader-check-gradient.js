import * as THREE from 'three'
import { makeSpriteMaterial } from '../src/scene/playback/ambientSprites.js'

// Off-screen, black destination. Each expected sample gives the independently
// calculated weights of the black, middle and white RGBA stops, in that order.
export function verifySpriteGradient(renderer) {
  const stops = {
    black: [.1, .8, .3, .6], middle: [.95, .15, .9, .95], white: [.6, .7, .1, .45],
  }
  const tint = [.75, .875, 1]
  const opacity = .8
  const geometry = new THREE.PlaneGeometry(2, 2)
  const camera = new THREE.PerspectiveCamera(90, 1, .1, 10)
  camera.position.z = 1
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0)
  const target = new THREE.WebGLRenderTarget(1, 1)
  const previous = renderer.getRenderTarget()
  const pixel = new Uint8Array(4)
  const resources = [target, geometry]
  let checked = 0
  function check(name, midpoint, texels, weights, { blendFrames = false, depth = false } = {}) {
    const texture = new THREE.DataTexture(new Uint8Array(texels.flat()), texels.length, 1)
    resources.push(texture)
    texture.minFilter = texture.magFilter = THREE.LinearFilter
    texture.needsUpdate = true
    const frames = blendFrames
      ? [[0, 0, .5, 1, 0, 0, 1, 1], [.5, 0, .5, 1, 0, 0, 1, 1]]
      : [[0, 0, 1, 1, 0, 0, 1, 1]]
    const material = makeSpriteMaterial({
      texture: 0, frames, position: [0, 0, 0], size: [2, 2], axes: 'z', blend: 'additive',
      basis: [0, 0, 0, 1], ignoreWorldScale: true, nativeLife: true,
      nativeRotation: [0, 0, Math.PI / 2], fresnel: [0, 2], softDepthSlope: 2,
      duration: 2, life: 1, start: 0, end: 2, fps: blendFrames ? 1 : 0, loopFrames: false, blendFrames,
      color: tint, alpha: opacity, gradient: { ...stops, midpoint },
    }, texture)
    resources.push(material, material.uniforms.uFrameData.value)
    material.uniforms.uTime.value = .5
    if (depth) {
      // The sampled surface is half a unit behind the sprite at z = -1.
      const { near, far } = camera
      const encoded = renderer.capabilities.logarithmicDepthBuffer
        ? Math.log2(2.5) / Math.log2(far + 1) : far * (1.5 - near) / (1.5 * (far - near))
      const surface = new THREE.DataTexture(new Float32Array([encoded]), 1, 1, THREE.RedFormat, THREE.FloatType)
      resources.push(surface)
      surface.needsUpdate = true
      material.uniforms.uSoftDepth.value = surface
      material.uniforms.uSoftDepthSize.value.set(1, 1)
      material.uniforms.uSoftDepthClip.value.set(near, far)
    }
    scene.clear().add(new THREE.Mesh(geometry, material))
    renderer.render(scene, camera)
    renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel)

    const rgba = stops.black.map((v, i) => v * weights[0] + stops.middle[i] * weights[1] + stops.white[i] * weights[2])
    const alphaByte = texels.reduce((sum, texel) => sum + texel[3], 0) / texels.length
    const fade = depth ? 1 - Math.exp(-2 * .5 ** 2) : 1
    const expected = tint.map((c, i) => Math.round(c * rgba[i] * alphaByte * rgba[3] * opacity * fade))
    if (expected.some((v, i) => Math.abs(v - pixel[i]) > 2)) {
      throw new Error('Sprite gradient mismatch ' + JSON.stringify({ name, expected, actual: [...pixel] }))
    }
    checked++
  }

  try {
    renderer.setRenderTarget(target)
    // Red alone selects the gradient. Source alpha still scales the result.
    check('black', .4, [[0, 255, 123, 232]], [1, 0, 0])
    check('lower', .4, [[51, 231, 89, 178]], [.5, .5, 0])
    check('middle', .4, [[102, 12, 210, 213]], [0, 1, 0])
    check('upper', .4, [[204, 124, 23, 189]], [0, 1 / 3, 2 / 3])
    check('white', .4, [[255, 0, 61, 206]], [0, 0, 1])
    // Only the divisors use the clamped midpoint. At .9995 the upper
    // segment fraction at full red is (1 - .9995) / (1 - .999) = .5.
    check('zero midpoint', 0, [[0, 91, 42, 247]], [0, 1, 0])
    check('unit midpoint', 1, [[255, 29, 31, 181]], [0, 1, 0])
    check('near unit midpoint', .9995, [[255, 72, 18, 255]], [0, .5, .5])
    // The center pixel averages these two texels before applying the ramp.
    // Evaluating either side first would incorrectly mix black and white.
    const pair = [[0, 51, 255, 255], [254, 17, 201, 95]]
    check('linear filtering', 127 / 255, pair, [0, 1, 0])
    check('atlas frame blending', 127 / 255, pair, [0, 1, 0], { blendFrames: true })
    check('soft depth', 127 / 255, pair, [0, 1, 0], { depth: true })
    return checked
  } finally {
    renderer.setRenderTarget(previous)
    for (const resource of resources) resource.dispose()
  }
}
