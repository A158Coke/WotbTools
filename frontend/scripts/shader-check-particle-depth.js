import { buildParticleGeometry } from '../src/scene/playback/ambientParticles.js'
import { makeParticleMaterial } from '../src/scene/playback/ambientParticleShaders.js'
import * as THREE from 'three'
import { createParticleDepth } from '../src/scene/particleDepth.js'
import { makeSpriteMaterial } from '../src/scene/playback/ambientSprites.js'

// A white sprite over a black surface. With slope 2 and separation 0.5,
// the shader should write round(255 * (1 - exp(-2 * 0.5²))) = 100.
export function sampleParticleDepth(renderer) {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 100)
  camera.position.z = 3
  const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)
  white.needsUpdate = true
  const material = makeSpriteMaterial({
    frames: [[0, 0, 1, 1, 0, 0, 1, 1]], size: [2, 2], axes: 'camera', blend: 'alpha',
    color: [1, 1, 1], duration: 2, life: 2, start: 0, end: 2, offset: 1, repeatCount: 1,
    fps: 0, loopFrames: false, blendFrames: false, alpha: 1, softDepthSlope: 2,
  }, white)
  const root = new THREE.Group()
  const sprite = new THREE.Mesh(new THREE.PlaneGeometry(), material)
  root.add(sprite)
  const surface = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshBasicMaterial({ color: 0 }))
  scene.add(root, surface)
  const depth = createParticleDepth()
  const size = renderer.getDrawingBufferSize(new THREE.Vector2())
  const target = new THREE.WebGLRenderTarget(size.x, size.y)
  const previous = renderer.getRenderTarget()
  let captures = 0
  scene.onBeforeRender = () => { if (scene.overrideMaterial) captures++ }
  const pixel = new Uint8Array(4)
  function sample(time, visible, gap, expected, expectedCaptures) {
    captures = 0
    material.uniforms.uTime.value = time
    root.visible = visible
    surface.position.z = -gap
    depth.render(renderer, scene, camera, [root], () => renderer.render(scene, camera))
    renderer.readRenderTargetPixels(target, Math.floor(size.x / 2), Math.floor(size.y / 2), 1, 1, pixel)
    const detached = material.uniforms.uSoftDepth.value === null && material.uniforms.uSoftDepthSize.value.lengthSq() === 0
    const passed = captures === expectedCaptures && Math.abs(pixel[0] - expected) <= 1 && detached
    return { time, visible, gap, expected, red: pixel[0], captures, detached, passed }
  }
  try {
    renderer.setRenderTarget(target)
    return [
      sample(0, true, 0.5, 0, 0), sample(1.5, true, 0.5, 100, 1), sample(1.5, true, 2, 255, 1),
      sample(1.5, false, 0.5, 0, 0), sample(3, true, 0.5, 0, 0), sample(1.5, true, 0.5, 100, 1),
    ]
  } finally {
    renderer.setRenderTarget(previous)
    depth.dispose()
    target.dispose()
    sprite.geometry.dispose()
    surface.geometry.dispose()
    surface.material.dispose()
    material.uniforms.uFrameData.value.dispose()
    material.dispose()
    white.dispose()
  }
}

// Long-lived particles cannot borrow a previous cycle when the emitter
// explicitly clears its group. Keep alpha constant so a leaked slot is white.
export function verifyClearedBurst(renderer) {
  const row = {
    shape: 'point', count: 1, countVariation: 0, duration: 10, life: 20, lifeVariation: 0,
    spawnWindow: [0, 1], clearOnRestart: true, offset: 0, speed: 0, speedVariation: 0, range: 0,
    frames: [[0, 0, 1, 1, 0, 0, 1, 1]], size: [2, 2], sizeVariation: [0, 0],
    rotation: 0, rotationVariation: 0, spin: 0, alpha: 1, color: [1, 1, 1], blend: 'alpha',
    alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
  }
  const { geometry } = buildParticleGeometry(row)
  const texture = new THREE.DataTexture(new Uint8Array(4).fill(255), 1, 1)
  texture.needsUpdate = true
  const material = makeParticleMaterial(row, texture, row.duration)
  const scene = new THREE.Scene().add(new THREE.Mesh(geometry, material))
  const camera = new THREE.PerspectiveCamera(55, 1, .1, 100)
  camera.position.z = 3
  const target = new THREE.WebGLRenderTarget(16, 16), pixel = new Uint8Array(4)
  const previous = renderer.getRenderTarget()
  try {
    renderer.setRenderTarget(target)
    for (const time of [.5, .999, 1, 9.999, 10, 10.5, 10.999, 11, 19.999, 20, 1, .5]) {
      material.uniforms.uTime.value = time
      renderer.render(scene, camera)
      renderer.readRenderTargetPixels(target, 8, 8, 1, 1, pixel)
      const expected = time % 10 >= 1 ? 255 : 0
      if (pixel[0] !== expected) {
        throw new Error(`Cleared burst at ${time}s expected red ${expected}, received ${pixel[0]}`)
      }
    }
  } finally {
    renderer.setRenderTarget(previous)
    target.dispose()
    geometry.dispose()
    material.uniforms.uFrameRects.value.dispose()
    material.dispose()
    texture.dispose()
  }
}
