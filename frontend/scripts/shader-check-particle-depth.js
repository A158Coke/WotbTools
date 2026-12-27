import { buildParticleGeometry } from '../src/scene/playback/ambientParticles.js'
import { makeParticleMaterial } from '../src/scene/playback/ambientParticleShaders.js'
import * as THREE from 'three'
import { createParticleDepth } from '../src/scene/particleDepth.js'
import { makeMeshParticleMaterial } from '../src/scene/tankViewer/attachmentMeshParticles.js'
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

function drawBurst(renderer, params, camera, width, height, verify) {
  const row = {
    shape: 'point', countVariation: 0, lifeVariation: 0,
    spawnWindow: [0, 1], clearOnRestart: true, offset: 0, speed: 0, speedVariation: 0, range: 0,
    frames: [[0, 0, 1, 1, 0, 0, 1, 1]], sizeVariation: [0, 0],
    rotation: 0, rotationVariation: 0, spin: 0, alpha: 1, color: [1, 1, 1], blend: 'alpha',
    alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]], ...params,
  }
  const { geometry } = buildParticleGeometry(row)
  const texture = new THREE.DataTexture(new Uint8Array(4).fill(255), 1, 1)
  texture.needsUpdate = true
  const material = makeParticleMaterial(row, texture, row.duration)
  const scene = new THREE.Scene().add(new THREE.Mesh(geometry, material))
  camera.position.z = 3
  const target = new THREE.WebGLRenderTarget(width, height)
  const previous = renderer.getRenderTarget()
  try {
    renderer.setRenderTarget(target)
    verify(target, seconds => {
      material.uniforms.uTime.value = seconds
      renderer.render(scene, camera)
    })
  } finally {
    renderer.setRenderTarget(previous)
    target.dispose()
    geometry.dispose()
    material.uniforms.uFrameRects.value.dispose()
    material.uniforms.uSocketForces?.value.dispose()
    material.dispose()
    texture.dispose()
  }
}

// Long-lived particles cannot borrow a previous cycle when the emitter
// explicitly clears its group. Keep alpha constant so a leaked slot is white.
export function verifyClearedBurst(renderer) {
  verifySocketForce(renderer)
  const row = { count: 1, duration: 10, life: 20, size: [2, 2] }
  const camera = new THREE.PerspectiveCamera(55, 1, .1, 100)
  const pixel = new Uint8Array(4)
  drawBurst(renderer, row, camera, 16, 16, (target, render) => {
    for (const time of [.5, .999, 1, 9.999, 10, 10.5, 10.999, 11, 19.999, 20, 1, .5]) {
      render(time)
      renderer.readRenderTargetPixels(target, 8, 8, 1, 1, pixel)
      const expected = time % 10 >= 1 ? 255 : 0
      if (pixel[0] !== expected) {
        throw new Error(`Cleared burst at ${time}s expected red ${expected}, received ${pixel[0]}`)
      }
    }
  })
}

// A detached particle starts at its bone's sampled position. Its local
// acceleration flips while in flight. Compare both births to a direct
// integration and seek across the clear and the force change.
function verifySocketForce(renderer) {
  const values = Array.from({ length: 151 }, (_, tick) => [tick <= 60 ? 2 : -2, 0, 0])
  const row = {
    count: 2, duration: 3, life: 1.5, size: [.09, .09],
    simpleForce: { world: false, axes: [[[0, 2]], [[0, 0]], [[0, 0]]] },
    socketBirthPoses: [[-.8, .25, 0, 0, 0, 0, 1], [.8, -.25, 0, 0, 0, 0, 1]],
    socketForces: { frequency: 60, values },
  }
  const camera = new THREE.OrthographicCamera(-1, 1, .5, -.5, .1, 100)
  const pixels = new Uint8Array(128 * 64 * 4)
  drawBurst(renderer, row, camera, 128, 64, (target, render) => {
    for (const frame of [0, 30, 60, 75, 90, 105, 120, 150, 180, 210, 270, 90, 30, 0]) {
      render(frame / 60)
      renderer.readRenderTargetPixels(target, 0, 0, 128, 64, pixels)
      for (let slot = 0; slot < 2; slot++) {
        const birth = 30 * (slot + 1), phase = frame % 180
        let x = row.socketBirthPoses[slot][0], speed = 0
        for (let tick = birth + 1; tick <= phase; tick++) {
          x += speed / 60
          speed += values[tick][0] / 60
        }
        checkTrajectory(pixels, slot, frame, x, phase >= birth && phase < birth + 90)
      }
    }
  })
}

function checkTrajectory(pixels, slot, frame, x, alive) {
  const y = slot ? 16 : 48
  const visible = alive && Math.abs(x) < 1
  let count = 0, sum = 0
  for (let i = 0; i < 128; i++) {
    if (!pixels[(y * 128 + i) * 4]) continue
    count++
    sum += i + .5
  }
  if (visible !== (count > 0) || (visible && Math.abs(sum / count - 64 * (1 + x)) > 1)) {
    throw new Error('Unexpected socket trajectory ' + JSON.stringify({ slot, frame, x, count, sum }))
  }
}

function pulseSamples() {
  const cases = [[0, false], [7 / 60, true], [127 / 60, false], [194 / 60, true]]
  for (const i of [1, 2, 5, 15, 30]) {
    const tick = 194 + i * 187
    const t = tick / 60
    const step = 2 ** (Math.floor(Math.log2(t)) - 52)
    cases.push([t - step, false], [t, true], [t + step, true], [(tick + 120) / 60, false])
  }
  for (const origin of [3, 103]) {
    const t = origin + 7 / 60
    const step = 2 ** (Math.floor(Math.log2(t)) - 52)
    const end = origin + 127 / 60
    cases.push([t - step, false, 3], [t, true, 3], [end - 2 * step, true, 3], [end, false, 3])
  }
  const life = 8 / 60, ulp = 2 ** -55
  for (const origin of [0, 3, 103]) {
    const offset = origin === 0 ? 0 : 3
    for (const value of [life - ulp, life, life + ulp]) {
      cases.push([origin + 15 / 60, value > life, offset, value])
    }
  }
  return [...cases, ...cases.toReversed()]
}

// Both adjacent doubles round to the same WebGL float. Sampling the
// schedule in a shader would therefore miss one side of this boundary.
export function verifyPulseSteps(renderer) {
  const clock = {
    duration: 100, start: .1, end: .2, life: 2, offset: 0, singleLoop: { gap: 3, finish: 99 },
    blend: 'alpha', color: [1, 1, 1], softDepthSlope: 2,
  }
  const white = new THREE.DataTexture(new Uint8Array(4).fill(255), 1, 1)
  white.needsUpdate = true
  const sprite = makeSpriteMaterial({ ...clock, axes: 'camera', size: [2, 2], nativeLife: true,
    frames: [[0, 0, 1, 1, 0, 0, 1, 1]], fps: 0, loopFrames: false, blendFrames: false, alpha: 1 }, white)
  const mesh = makeMeshParticleMaterial({ ...clock, single: true, rate: 1, rect: [0, 0, 1, 1],
    alphaRamp: [[0, 1, 0, 0]], alphaSteps: 0 }, white)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(55, 1, .1, 100)
  camera.position.z = 3
  const surface = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshBasicMaterial({ color: 0 }))
  surface.position.z = -2
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), sprite)
  scene.add(surface, plane)
  let captures = 0
  scene.onBeforeRender = () => { if (scene.overrideMaterial) captures++ }
  const previous = renderer.getRenderTarget()
  const target = new THREE.WebGLRenderTarget(32, 32)
  const pixel = new Uint8Array(4)
  const depth = createParticleDepth()
  let checks = 0
  try {
    renderer.setRenderTarget(target)
    const cases = pulseSamples()
    for (const material of [sprite, mesh]) {
      plane.material = material
      for (const [time, active, offset = 0, life = clock.life] of cases) {
        if (material === sprite) material.uniforms.uLife.value = life
        else material.uniforms.uTiming.value.z = life
        material.uniforms.uOffset.value = offset
        material.uniforms.uTime.value = time
        captures = 0
        depth.render(renderer, scene, camera, [plane], () => renderer.render(scene, camera))
        renderer.readRenderTargetPixels(target, 16, 16, 1, 1, pixel)
        if (captures !== Number(active) || (active ? pixel[0] < 250 : pixel[0] !== 0)) {
          throw new Error('Pulse mismatch ' + JSON.stringify({ sprite: material === sprite, time, life, active, captures, red: pixel[0] }))
        }
        checks++
      }
    }
  } finally {
    renderer.setRenderTarget(previous)
    depth.dispose()
    target.dispose()
    plane.geometry.dispose()
    surface.geometry.dispose()
    surface.material.dispose()
    sprite.uniforms.uFrameData.value.dispose()
    sprite.dispose()
    mesh.dispose()
    white.dispose()
  }
  return checks
}
