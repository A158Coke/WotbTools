import * as THREE from 'three'
import { buildAmbientParticles } from '../../src/scene/playback/ambientParticles.js'
import { applyMapEffects } from '../../src/scene/playback/mapEffectClock.js'
import { disposeObject3D } from '../../src/scene/materialDispose.js'

function layer() {
  const finish = 5 / 60, duration = finish + .25, q = Math.SQRT1_2
  const x = { keys: [[0, 1, 0, 0], [.04, -1, 0, 0]], hold: [1, 0] }
  const zero = { keys: [[0, 0, 0, 0]], hold: [0] }
  // The socket moves on every tick. Only poses 1, 3 and 5 can launch a pair.
  const poses = [
    [-.5, .25, 0, 0, 0, 0, 1], [-.25, .25, 0, 0, 0, 0, 1], [0, .25, 0, 0, 0, q, q],
    [.25, .25, 0, 0, 0, 0, 1], [.5, .25, 0, 0, 0, 1, 0],
  ]
  return {
    detachedBurst: { schema: 1, finish, gap: 1 / 120, end: 1 / 60, direction: [x, zero, zero], variation: [0, 0, 0], poses },
    shape: 'point', particles: true, position: [0, 0, 0], texture: 0, frames: [[0, 0, 1, 1, 0, 0, 1, 1]],
    blend: 'additive', color: [1, 1, 1], alpha: 1, alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
    alphaSegments: { keys: [[0, 1, 0, 0]], hold: [0] },
    count: 120, countVariation: 0, life: .25, lifeVariation: 0, duration, offset: 13,
    repeatCount: 1, birthWindow: [0, finish], size: [.16, .16], sizeVariation: [0, 0],
    radius: 0, innerRadius: 0, range: 0, angleBase: 0, angleVariation: 0, rotation: 0, rotationVariation: 0, spin: 0,
    speed: 2, speedVariation: 0, velocityOverLife: [[0, 1]], stretchVelocity: [1, 0],
    constantForces: [{ mode: 2, power: [9, 0, 0], window: [0, duration] }],
  }
}

// The authored direction flips before the second window. Socket rotations
// of 0, 90 and 180 degrees give velocities +X, -Y and +X respectively.
function expected(frame, slot) {
  const pair = Math.floor(slot / 2), born = 1 + pair * 2
  const initial = slot % 2 ? 1 / (pair ? 240 : 120) : 0
  const elapsed = (frame - born) / 60, age = initial + elapsed
  if (elapsed < 0 || age >= .25) return null
  // Each gravity impulse affects only the time after its own update.
  const steps = Math.floor(frame) - born
  const fall = 9 * (initial * elapsed + steps / 60 * (elapsed - (steps + 1) / 120))
  return [(pair - 1) / 2 + (pair === 1 ? 0 : 2 * age), .25 - fall - (pair === 1 ? 2 * age : 0), age]
}

export async function verifyDetachedBurst(renderer) {
  const source = new THREE.Group()
  source.userData.wotbDetachedRates = { schema: 1, layers: [layer()] }
  const texture = new THREE.DataTexture(new Uint8Array([48, 12, 6, 255]), 1, 1)
  texture.magFilter = texture.minFilter = THREE.LinearFilter
  texture.needsUpdate = true
  const previous = renderer.getRenderTarget()
  const color = new THREE.WebGLRenderTarget(64, 64)
  const probe = new THREE.WebGLRenderTarget(6, 1, { type: THREE.FloatType, depthBuffer: false })
  const scene = new THREE.Scene().add(source)
  scene.background = new THREE.Color(0)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 7)
  camera.position.z = 4
  let checks = 0
  try {
    const parser = { getDependency: async (kind, id) => kind === 'texture' && id === 0 ? texture : null }
    const { group, materials, builtEntries } = await buildAmbientParticles({ scene: source, parser })
    source.add(group)
    if (builtEntries !== 1 || group.children[0].geometry.instanceCount !== 6) throw new Error('Missing detached births')
    const draw = frame => {
      applyMapEffects({ sceneSeconds: 13 + frame / 60, battleSeconds: -1 }, materials, undefined, null)
      renderer.render(scene, camera)
    }
    renderer.setRenderTarget(color)
    const pixel = new Uint8Array(4)
    for (const [frame, red] of [[0, 0], [1, 96], [20, 0], [1, 96]]) {
      draw(frame)
      renderer.readRenderTargetPixels(color, 16, 40, 1, 1, pixel)
      if (pixel[0] !== red) throw new Error('Detached burst color ' + JSON.stringify({ frame, red, actual: pixel[0] }))
      checks++
    }
    // Preserve the real integration and rejection branches. The middle
    // of each column interpolates opposite corners to the quad center.
    const [material] = materials
    const varying = 'varying vec4 vBurstProbe;\n'
    material.vertexShader = varying + material.vertexShader.replace(/}\s*$/, `
      vBurstProbe = vec4(center.xyz, age);
      gl_Position = vec4((float(gl_InstanceID) + uv.x) / 3.0 - 1.0, 2.0 * uv.y - 1.0, 0.0, 1.0);
    }`)
    material.fragmentShader = varying + 'void main() { gl_FragColor = vBurstProbe; }'
    material.blending = THREE.NoBlending
    material.needsUpdate = true
    renderer.setRenderTarget(probe)
    const values = new Float32Array(24)
    for (const frame of [-1, 0, 1, 2, 3, 4, 5, 6.5, 12, 16, 18, 19, 20, 6.5, 3, 1]) {
      draw(frame)
      renderer.readRenderTargetPixels(probe, 0, 0, 6, 1, values)
      for (let slot = 0; slot < 6; slot++) {
        const ref = expected(frame, slot)
        const [x, y, z, age] = values.subarray(4 * slot, 4 * slot + 4)
        if (ref ? z !== -4 || ![x, y, age].every((v, i) => Math.abs(v - ref[i]) < 1e-5) : z !== 0) {
          throw new Error('Detached burst pose ' + JSON.stringify({ frame, slot, ref, x, y, z, age }))
        }
        checks++
      }
    }
  } finally {
    renderer.setRenderTarget(previous)
    color.dispose()
    probe.dispose()
    disposeObject3D(source)
  }
  return checks
}
