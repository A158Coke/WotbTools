import * as THREE from 'three'
import { makeMeshParticleMaterial } from '../src/scene/tankViewer/attachmentMeshParticles.js'
import { bindMeshTimeline } from '../src/scene/tankViewer/meshParticleTimeline.js'

// Check the final blended pixel, including interpolation of the signed line.
// A uniform fade cannot reproduce the loss of low-alpha texels.
export function verifyMeshErosion(renderer) {
  const alphas = [0, 64, 128, 192, 224, 255]
  const data = new Uint8Array(alphas.flatMap(a => [255, 0, 0, a]))
  const texture = new THREE.DataTexture(data, alphas.length, 1)
  texture.needsUpdate = true
  const white = { keys: [[0, 1, 0, 0]], hold: [0] }
  const motion = {
    schema: 2, facing: new THREE.Matrix3().toArray(), lifeSpread: 0, seed: 0, size: { base: [1, 1, 1] },
    angle: { base: [0, 0, 0] }, spin: { base: [0, 0, 0] }, color: [white, white, white],
    randomFrame: false, randomSpin: false, erosionAcceleration: 4,
    erosion: { keys: [[0, 1.5, -2, -2], [1, -.5, 0, 0]], hold: [0, 0] },
  }
  const material = makeMeshParticleMaterial({
    single: true, start: 0, end: 1, life: 1, duration: 2, offset: 0, rate: 1, playOnce: true,
    blend: 'alpha', rect: [0, 0, 1, 1], color: [1, 1, 1], alphaRamp: [[0, 1, 0, 0]], alphaSteps: 0,
    motion, ignoreWorldScale: true, doubleSided: true,
  }, texture)
  const sample = bindMeshTimeline(motion, age => ({ age, life: 1, index: 0, at: 0 }), material.uniforms, 1)
  const geometry = new THREE.PlaneGeometry(2, 2)
  const scene = new THREE.Scene().add(new THREE.Mesh(geometry, material))
  scene.background = new THREE.Color(0)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 8)
  camera.position.z = 2
  const previous = renderer.getRenderTarget()
  const target = new THREE.WebGLRenderTarget(alphas.length, 1)
  const pixels = new Uint8Array(data.length)
  let checked = 0
  try {
    renderer.setRenderTarget(target)
    for (const age of [0, .25, .375, .5, .875, .375, 0]) {
      sample(age, false)
      material.uniforms.uTime.value = age
      renderer.render(scene, camera)
      renderer.readRenderTargetPixels(target, 0, 0, alphas.length, 1, pixels)
      const remaining = Math.floor(THREE.MathUtils.clamp(1.5 - 2 * age, 0, 1) * 255) / 255
      for (const [i, src] of alphas.entries()) {
        const expected = Math.max(0, src - (255 + 4 * (255 - src)) * (1 - remaining))
        const red = pixels[4 * i]
        if (Math.abs(red - expected) > 2) {
          throw new Error('Mesh erosion mismatch ' + JSON.stringify({ age, src, expected, red }))
        }
        checked++
      }
    }
    return checked
  } finally {
    renderer.setRenderTarget(previous)
    geometry.dispose()
    material.dispose()
    texture.dispose()
    target.dispose()
  }
}
