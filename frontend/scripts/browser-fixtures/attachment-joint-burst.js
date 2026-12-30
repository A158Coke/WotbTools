import * as THREE from 'three'
import { buildJointBursts } from '../../src/scene/playback/jointBursts.js'
import { applyMapEffects } from '../../src/scene/playback/mapEffectClock.js'
import { isSoftParticleActive } from '../../src/scene/particleDepth.js'
import { disposeObject3D } from '../../src/scene/materialDispose.js'

export function jointLayer() {
  return {
    texture: 0, frames: [[0, 0, 1, 1, 0, 0, 1, 1]], count: 50,
    position: [0, 0, 0], basis: [0, 0, 0, 1], direction: [0, 1, 0], range: 0,
    birthWindow: [Math.fround(.65), 2.25], duration: 100, life: .5, lifeVariation: 0,
    speed: .1, size: [.25, .75], sizeVariation: [0, 0], pivot: [0, -1],
    spinYZ: [Math.PI / 3, -Math.PI / 6], variationYZ: [0, 0], stretchVelocity: [1, .1],
    softDepthSlope: 50, alphaSegments: { keys: [[0, 1, 0, 0]], hold: [0] },
    lod: { distances: [2, 25, 70, 150], active: [false, true, true, false] },
  }
}

export async function verifyJointBurst(renderer) {
  const joint = new THREE.Bone(), layer = jointLayer()
  joint.scale.setScalar(.01)
  joint.userData.wotbJointBursts = { schema: 1, jointUid: 'reaction', layers: [layer] }
  const tex = new THREE.DataTexture(new Uint8Array([90, 45, 30, 255]), 1, 1)
  tex.magFilter = tex.minFilter = THREE.LinearFilter
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping
  tex.needsUpdate = true
  const scene = new THREE.Scene().add(joint)
  scene.background = new THREE.Color(0)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 7)
  camera.position.z = 4
  const prior = renderer.getRenderTarget()
  const color = new THREE.WebGLRenderTarget(32, 32)
  const probe = new THREE.WebGLRenderTarget(240, 3, { type: THREE.FloatType, depthBuffer: false })
  let checks = 0
  try {
    const fx = await buildJointBursts(joint, { getDependency: async () => tex }, true)
    joint.add(fx.group)
    const [material] = fx.materials
    if (fx.partial || fx.group.children[0].geometry.instanceCount !== 80) throw new Error('Joint burst count')
    function draw(time) {
      applyMapEffects({ sceneSeconds: time, battleSeconds: -1 }, fx.materials, undefined, null)
      renderer.render(scene, camera)
    }
    const pixel = new Uint8Array(4)
    renderer.setRenderTarget(color)
    for (const [tick, red] of [[39, 0], [40, 90], [165, 0], [40, 90]]) {
      draw(tick / 60)
      renderer.readRenderTargetPixels(color, 16, 20, 1, 1, pixel)
      if (pixel[0] !== red || isSoftParticleActive(material) !== Boolean(red)) {
        throw new Error('Joint burst coverage ' + JSON.stringify({ tick, red, pixel: pixel[0] }))
      }
      checks++
    }

    // Rasterize a 3x3 patch per slot after computing the actual view-space
    // vertices. Read all axes, including the displacement out of the plane.
    material.vertexShader = 'varying vec3 vProbe;\n' + material.vertexShader.replace(/}\s*$/, `
      vProbe = center.xyz;
      gl_Position = vec4(2.0 * (float(gl_InstanceID) + uv.x) / 80.0 - 1.0, 2.0 * uv.y - 1.0, 0.0, 1.0);
    }`)
    material.fragmentShader = 'varying vec3 vProbe; void main() { gl_FragColor = vec4(vProbe, 1.0); }'
    material.blending = THREE.NoBlending
    material.needsUpdate = true
    renderer.setRenderTarget(probe)
    const pixels = new Float32Array(240 * 3 * 4)
    const ticks = []
    let sum = 0
    for (let step = 1; step <= 135; step++) {
      if (step / 60 <= Math.fround(.65)) continue
      sum += 50
      if (sum >= 60) { ticks.push(step); sum -= 60 }
    }
    for (const turn of [0, Math.PI / 2]) {
      joint.rotation.z = turn
      for (const frame of [39, 40, 42, 55.5, 69, 70, 134, 135, 150, 164, 55.5, 40]) {
        draw(frame / 60)
        renderer.readRenderTargetPixels(probe, 0, 0, 240, 3, pixels)
        for (const [slot, born] of ticks.entries()) {
          const age = (frame - born) / 60
          const y = age * Math.PI / 3, z = -age * Math.PI / 6
          for (const [i, j] of [[1, 1], [0, 0], [2, 2]]) {
            const k = (240 * j + 3 * slot + i) * 4
            const active = age >= 0 && age < .5
            if ((pixels[k + 2] < -2) !== active) throw new Error('Joint life ' + [slot, frame, age])
            if (active) {
              const u = (i - 1) / 3 * .25, v = (1 - (j + .5) / 3) * .75
              const point = new THREE.Vector3(
                u * Math.cos(z) - v * Math.cos(y) * Math.sin(z),
                age * .1 + 1.01 * (u * Math.sin(z) + v * Math.cos(y) * Math.cos(z)),
                v * Math.sin(y),
              ).applyAxisAngle(new THREE.Vector3(0, 0, 1), turn)
              point.z -= 4
              const actual = new THREE.Vector3().fromArray(pixels, k)
              if (actual.distanceTo(point) > 2e-5) throw new Error('Joint pose ' + JSON.stringify({ slot, age, point, actual }))
            }
            checks++
          }
        }
      }
    }
    return checks
  } finally {
    renderer.setRenderTarget(prior)
    color.dispose()
    probe.dispose()
    disposeObject3D(scene)
  }
}
