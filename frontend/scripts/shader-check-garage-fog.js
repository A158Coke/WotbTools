import * as THREE from 'three'
import { buildParticleGeometry } from '../src/scene/playback/ambientParticles.js'
import { makeParticleMaterial } from '../src/scene/playback/ambientParticleShaders.js'
import { makeSpriteMaterial } from '../src/scene/playback/ambientSprites.js'
import { makeMeshParticleMaterial } from '../src/scene/tankViewer/attachmentMeshParticles.js'
import { makeMaterial as stripeMaterial } from '../src/scene/tankViewer/attachmentStripeContract.js'
import { bindGarageParticleFog } from '../src/scene/tankViewer/garageParticleFog.js'

function quads(texture, blend = 'alpha') {
  const row = {
    environmentFog: true, color: [1, 1, 1], blend, texture: 0, position: [0, 0, 0],
    frames: [[0, 0, 1, 1, 0, 0, 1, 1]], size: [2, 2], alpha: 1, duration: 2, offset: 0,
    life: 1, start: 0, end: 1, playOnce: true,
  }
  const burst = {
    ...row, shape: 'point', radius: 0, innerRadius: 0, angleBase: 0, angleVariation: 0,
    range: 0, speed: 0, speedVariation: 0, rotation: 0, rotationVariation: 0, spin: 0,
    count: 60, countVariation: 0, lifeVariation: 0, birthWindow: [0, 1 / 60], mapSingleCycle: true,
    sizeVariation: [0, 0], alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
  }
  const sprite = { ...row, axes: 'camera', fps: 1, loopFrames: false, blendFrames: false }
  const mesh = { ...row, rate: 1, single: true, alphaRamp: [[0, 1, 0, 0]], alphaSteps: 0, rect: [0, 0, 1, 1] }
  const stripe = new THREE.PlaneGeometry(2, 2)
  stripe.setAttribute('ribbonUv', new THREE.BufferAttribute(new Float32Array(12).fill(1), 3))
  stripe.setAttribute('ribbonColor', new THREE.BufferAttribute(new Float32Array(16).fill(1), 4))
  return [
    ['rate', buildParticleGeometry(burst).geometry, makeParticleMaterial(burst, texture, 1)],
    ['sprite', new THREE.PlaneGeometry(), makeSpriteMaterial(sprite, texture)],
    ['mesh', new THREE.PlaneGeometry(2, 2), makeMeshParticleMaterial(mesh, texture)],
    ['stripe', stripe, stripeMaterial({ ...row, softDepthSlope: null }, texture, null)],
  ]
}

// Check the framebuffer, including the destination term. With complete
// blue fog on black, covered alpha modes keep coverage, additive modes
// contribute nothing. A fully fogged multiply layer must leave white alone.
function verifyBlends(renderer, target, camera, pixel) {
  let samples = 0
  const full = { mode: 'linear', start: 0, end: 1, limit: 1, color: [0, 0, 1] }
  camera.position.z = 4
  for (const blend of ['premultiplied', 'alpha', 'additive', 'rgb-add', 'multiply', 'fuse-add']) {
    const texture = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    const layers = quads(texture, blend)
    try {
      for (const [kind, geometry, material] of layers) {
        if (kind === 'stripe' && !['alpha', 'additive'].includes(blend)) continue
        if (kind === 'mesh' && ['multiply', 'fuse-add'].includes(blend)) continue
        const scene = new THREE.Scene().add(new THREE.Mesh(geometry, material))
        const multiply = blend === 'multiply'
        scene.background = new THREE.Color(multiply ? 0xffffff : 0)
        const binding = bindGarageParticleFog([material])
        if (!binding || binding.partial) throw new Error('Unbound blend ' + blend)
        material.uniforms.uTime.value = .25
        for (const alpha of [0, 128, 255]) {
          texture.image.data.set([alpha, 0, 0, alpha])
          texture.needsUpdate = true
          binding.apply(full)
          renderer.render(scene, camera)
          renderer.readRenderTargetPixels(target, 8, 8, 1, 1, pixel)
          const blue = ['alpha', 'premultiplied', 'fuse-add'].includes(blend) ? alpha : 0
          const expected = multiply ? [255, 255, 255] : [0, 0, blue]
          if (expected.some((v, i) => Math.abs(pixel[i] - v) > 1)) {
            throw new Error('Fog blend mismatch ' + JSON.stringify({ kind, blend, alpha, expected, actual: [...pixel] }))
          }
          samples++
        }
      }
    } finally {
      release(layers, texture)
    }
  }
  return samples
}

function release(layers, texture) {
  for (const [, geometry, material] of layers) {
    geometry.dispose()
    material.uniforms.uFrameData?.value.dispose()
    material.uniforms.uFrameRects?.value.dispose()
    material.dispose()
  }
  texture.dispose()
}

// All four vertices have equal distance. The center pixel must interpolate
// their fog factor, not evaluate distance at the center of the particle.
export function verifyGarageFog(renderer) {
  const previous = renderer.getRenderTarget()
  const target = new THREE.WebGLRenderTarget(16, 16)
  const pixel = new Uint8Array(4)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 50)
  const texture = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1)
  texture.needsUpdate = true
  const layers = quads(texture)
  const linear = { mode: 'linear', start: 3, end: 6, limit: .7, color: [0, 0, 1] }
  const exp = { mode: 'exponential', density: .2, limit: 1, color: [0, 0, 1] }
  let samples = 0
  try {
    renderer.setRenderTarget(target)
    for (const [kind, geometry, material] of layers) {
      const scene = new THREE.Scene().add(new THREE.Mesh(geometry, material))
      const binding = bindGarageParticleFog([material])
      if (!binding || binding.partial) throw new Error('Unbound garage fog ' + kind)
      material.uniforms.uTime.value = .25
      for (const [z, profile, weight] of [
        [4, undefined, 0], [2, linear, 0], [4, linear, (Math.sqrt(18) - 3) / 3],
        [8, linear, .7], [4, exp, 1 - Math.exp(-.2 * Math.sqrt(18))],
        [4, { mode: 'off' }, 0], [4, linear, (Math.sqrt(18) - 3) / 3], [4, undefined, 0],
      ]) {
        camera.position.z = z
        binding.apply(profile)
        renderer.render(scene, camera)
        renderer.readRenderTargetPixels(target, 8, 8, 1, 1, pixel)
        const expected = [255 * (1 - weight), 0, weight * 255, 255]
        if (expected.some((v, i) => Math.abs(pixel[i] - v) > 1)) {
          throw new Error('Garage fog mismatch ' + JSON.stringify({ kind, z, profile, pixel: [...pixel], expected }))
        }
        samples++
      }
    }
    samples += verifyBlends(renderer, target, camera, pixel)
  } finally {
    renderer.setRenderTarget(previous)
    release(layers, texture)
    target.dispose()
  }
  return samples
}
