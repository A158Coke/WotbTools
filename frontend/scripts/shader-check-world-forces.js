import * as THREE from 'three'
import { windNoiseSize } from '../src/scene/particleWindNoise.js'
import { particlesEntry } from '../src/scene/playback/ambientParticleSchema.js'
import { makeParticleMaterial } from '../src/scene/playback/ambientParticleShaders.js'
import { buildParticleGeometry, particleCycle } from '../src/scene/playback/ambientParticles.js'

const width = 384, height = 192, scale = 256
const ages = [-1, 0, 12, 36, 48, 59, 74, 76, 59, 36, 12, 0, -1]

function fixture(frequency) {
  const moving = frequency === 0.5
  return {
    texture: 0, frames: [[0, 0, 1, 1, 0, 0, 1, 1]], shape: 'point', position: [0, 0, 0],
    radius: 0, innerRadius: 0, angleBase: 0, angleVariation: 0, range: 0,
    count: 60, countVariation: 0, birthWindow: [0, 1 / 60], repeatCount: 1,
    countSegments: { keys: [[0, 60, 0, 0]], hold: [0] },
    countVariationSegments: { keys: [[0, 0, 0, 0]], hold: [0] },
    life: 1.25, lifeVariation: 0, duration: 2, offset: 0,
    size: [1 / 32, 1 / 32], sizeVariation: [0, 0], rotation: 0, rotationVariation: 0, spin: 0,
    alpha: 1, color: [1, 1, 1], blend: 'alpha', alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
    speed: .2, speedVariation: 0, birthSpeed: [[0, .2], [1 / 60, 1.2]],
    velocitySegments: { keys: [[0, 1, 0, -3], [1, -.5, 0, 0]], hold: [0, 0] },
    orderedWorldForces: 1,
    constantForces: [
      { mode: 1, power: [.7, 2.2, 6], window: [0, 2] },
      moving ? {
        mode: 2, power: [0, 0, 0], window: [0, 2],
        gravitySegments: { keys: [[0, 2.4, 0, 0], [.5, -1.2, 0, 0], [1, -1.2, 0, 0]], hold: [1, 1, 0] },
      } : { mode: 2, power: [2.4, 0, 0], window: [0, 2] },
    ],
    frequencyWinds: [{
      direction: [-1, .6, .2], window: [0, 2], power: .4, frequency, bias: .25,
      turbulence: 0, turbulenceFrequency: moving ? .25 : 0, backward: moving ? 0 : 100,
      velocityTurbulence: !moving,
      turbulenceSegments: { keys: [[0, .12, 0, .32], [1, .28, 0, 0]], hold: [0, 0] },
    }],
  }
}

// Columns zero and seven contain phase-aligned ramps. Interpolation at phase * frequency
// gives (1 - phase * frequency, .5, .35) in DAVA axes without wrapping.
function controlledNoise() {
  const data = new Float32Array(windNoiseSize * windNoiseSize * 4)
  for (let i = 0; i < windNoiseSize; i++) {
    for (const column of [0, 7]) {
      const row = (i + column) % windNoiseSize
      data.set([1 - i / windNoiseSize, .5, .35, 1], (row * windNoiseSize + column) * 4)
    }
  }
  const texture = new THREE.DataTexture(data, windNoiseSize, windNoiseSize, THREE.RGBAFormat, THREE.FloatType)
  texture.needsUpdate = true
  return texture
}

// Closed-form Hermite polynomials and noise avoid sharing any force, curve
// or time sampling code with the shader. The emitter rotates +Z to +X.
// Turbulence steers the post-drag velocity before gravity, so the forces
// would yield a different trajectory if gravity ran first.
function reference(age, moving, flip) {
  const p = new THREE.Vector3()
  const v = new THREE.Vector3(1.2, 0, 0)
  const wind = new THREE.Vector3(-1, .2, -.6)
  const drag = new THREE.Vector3(1 - .7 / 60, 1 - 6 / 60, 1 - 2.2 / 60)
  for (let tick = 1; tick <= age; tick++) {
    const t = tick / 75
    p.addScaledVector(v, (1 - 1.5 * t * t) / 60)
    v.multiply(drag)
    // The dot product is negative throughout. Flip all axes only when
    // the independent percentile is below the authored threshold.
    const noise = new THREE.Vector3(moving ? 1 - .25 * t : 1, .35, -.5)
    if (flip) noise.negate()
    noise.multiplyScalar(.12 + .16 * t * t)
    if (!moving) {
      const speed = v.length()
      v.add(noise).setLength(speed)
    }
    p.addScaledVector(noise, 1 / 60)
    v.addScaledVector(wind, .4 * 100 / 3600 * (moving ? 1.25 - .5 * t : 1))
    // The held gravity flips at half of the 75-tick life, first on tick 38.
    v.y -= (moving && tick >= 38 ? -1.2 : 2.4) / 60
  }
  return p
}

function verifyPosition(pixels, age, frequency, side, flip) {
  let count = 0, x = 0, y = 0
  for (let i = 0; i < width * height; i++) {
    if (!pixels[4 * i]) continue
    count++
    x += i % width + .5
    y += Math.floor(i / width) + .5
  }
  const p = reference(age, frequency === .5, flip)
  const expectedX = width / 2 + scale * (side ? -p.z : p.x)
  const expectedY = height / 2 + scale * p.y
  const visible = age >= 0 && age < 75
  if (!!count !== visible || count && (Math.abs(x / count - expectedX) > 1 || Math.abs(y / count - expectedY) > 1)) {
    throw new Error('Unexpected world forces ' + JSON.stringify({
      age, frequency, side, visible, expectedX, expectedY, count, x: x / count, y: y / count,
    }))
  }
}

// Six births from the paired Lightning curves, the first at tick 1.
// Compare a one-shot sibling and a cleared group. The offsets around
// 1000 s are exactly representable on either side of the first birth.
function verifyCurvedRestart(renderer, target, camera, white) {
  const end = .3499999940395355
  const samples = [
    [0, false], [.03125, true], [.75, false], [999.96875, false],
    [1000, false], [1000.0078125, false], [1000.03125, true], [1000.75, false],
    [2000.03125, true], [1000.03125, true], [1000.0078125, false], [.03125, true], [0, false],
  ]
  const pixel = new Uint8Array(4)
  camera.position.z = 3
  for (const loop of [false, true]) {
    const row = {
      ...fixture(0), orderedWorldForces: undefined, frequencyWinds: undefined,
      birthSpeed: undefined, velocitySegments: undefined, speed: 0,
      duration: 1000, repeatCount: loop ? undefined : 1, clearOnRestart: loop ? true : undefined,
      birthWindow: [0, end], count: 70, countVariation: 30, life: .1, lifeVariation: .25,
      countSegments: { keys: [[0, 70, -619.8377075195312, 0], [end, 0, 0, 0]], hold: [0, 0] },
      countVariationSegments: { keys: [[0, 30, -290.0545959472656, -.03429095819592476], [end, 0, 0, 0]], hold: [0, 0] },
      constantForces: [{ mode: 1, power: [1, 1, 1], window: [0, 15] }],
    }
    if (!particlesEntry(row)) throw new Error('Invalid curved restart fixture')
    const { geometry, instances } = buildParticleGeometry(row)
    const material = makeParticleMaterial(row, white, row.duration)
    const scene = new THREE.Scene().add(new THREE.Mesh(geometry, material))
    scene.background = new THREE.Color(0)
    try {
      if (instances !== 6) throw new Error('Unexpected Lightning birth count: ' + instances)
      for (const [time, on] of samples) {
        material.uniforms.uTime.value = time
        renderer.render(scene, camera)
        renderer.readRenderTargetPixels(target, width / 2, height / 2, 1, 1, pixel)
        if (pixel[0] !== (on && (loop || time < 1000) ? 255 : 0)) {
          throw new Error('Unexpected curved restart ' + JSON.stringify({ time, loop, red: pixel[0] }))
        }
      }
    } finally {
      geometry.dispose()
      material.uniforms.uFrameRects.value.dispose()
      material.dispose()
    }
  }
  return 2 * samples.length
}

// Exercise the two timelines exported for a finite clearing effect and a
// stationary stretch with a long period. Check both sides, then rewind.
function verifyClearingBirths(renderer, target, camera, white) {
  const base = { ...fixture(0), frequencyWinds: undefined, orderedWorldForces: undefined,
    birthSpeed: undefined, velocitySegments: undefined, speed: 0, count: 3, life: 2,
    countSegments: undefined, countVariationSegments: undefined, constantForces: undefined,
    birthWindow: undefined, spawnWindow: [0, .5] }
  const prefix = { ...base, duration: 1, repeatCount: 2 }
  const tail = { ...base, duration: 2.5, repeatCount: 1, offset: 2 }
  const steady = { ...base, count: 2, speed: .0001, stretchVelocity: [1, 0], life: 2.5, lifeVariation: .6,
    spawnWindow: undefined, birthWindow: [0, 10000], duration: 10000, repeatCount: undefined, clearOnRestart: true }
  const pixel = new Uint8Array(4)
  let checks = 0
  for (const [row, samples] of [
    [prefix, [[.25, false], [.5, true], [.99, true], [1, false], [1.25, false], [1.5, true], [2, false]]],
    [tail, [[2, false], [2.5, true], [3.25, true], [4.25, true], [4.5, false]]],
    [steady, [[.25, false], [.5, true], [9999.75, true], [10000, false], [10000.25, false], [10000.5, true]]],
  ]) {
    if (!particlesEntry(row)) throw new Error('Invalid clearing clock fixture')
    const { geometry, instances } = buildParticleGeometry(row)
    if (row === steady) for (let i = 0; i < instances; i++) geometry.getAttribute('aMotion').setXYZ(i, 0, 1, 0)
    const material = makeParticleMaterial(row, white, particleCycle(row, instances))
    const scene = new THREE.Scene().add(new THREE.Mesh(geometry, material))
    scene.background = new THREE.Color(0)
    try {
      for (const [time, on] of [...samples, ...samples.toReversed()]) {
        material.uniforms.uTime.value = time
        renderer.render(scene, camera)
        renderer.readRenderTargetPixels(target, width / 2, height / 2, 1, 1, pixel)
        if (!!pixel[0] !== on) throw new Error('Incorrect particle clearing at ' + time)
        checks++
      }
    } finally {
      geometry.dispose()
      material.uniforms.uFrameRects.value.dispose()
      material.dispose()
    }
  }
  return checks
}

export function verifyWorldForces(renderer) {
  const white = new THREE.DataTexture(new Uint8Array(4).fill(255), 1, 1)
  white.needsUpdate = true
  const noise = controlledNoise()
  const previous = renderer.getRenderTarget()
  const target = new THREE.WebGLRenderTarget(width, height)
  const pixels = new Uint8Array(width * height * 4)
  const camera = new THREE.OrthographicCamera(-.75, .75, .375, -.375, .1, 10)
  let checks = 0
  try {
    renderer.setRenderTarget(target)
    checks += verifyCurvedRestart(renderer, target, camera, white)
    checks += verifyClearingBirths(renderer, target, camera, white)
    for (const [frequency, column, percent, backward, flip] of [
      [0, 0, 0, 100, false], [2 ** -23, 0, 0, 100, false], [.5, 0, 99, 0, true],
      [.5, 7, 84, 15, true], [.5, 7, 85, 15, false],
    ]) {
      const row = fixture(frequency)
      row.frequencyWinds[0].backward = backward
      if (!particlesEntry(row)) throw new Error('Invalid ordered world force fixture')
      const { geometry } = buildParticleGeometry(row)
      geometry.getAttribute('aWindColumn').setX(0, column)
      geometry.getAttribute('aWindPercent').setX(0, percent)
      const material = makeParticleMaterial(row, white, row.duration)
      material.uniforms.uWindNoise.value = noise
      const mesh = new THREE.Mesh(geometry, material)
      mesh.rotation.y = Math.PI / 2
      mesh.frustumCulled = false
      const scene = new THREE.Scene().add(mesh)
      scene.background = new THREE.Color(0)
      try {
        for (const side of [false, true]) {
          camera.position.set(side ? 3 : 0, 0, side ? 0 : 3)
          camera.lookAt(0, 0, 0)
          for (const age of ages) {
            material.uniforms.uTime.value = (1 + age) / 60
            renderer.render(scene, camera)
            renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels)
            verifyPosition(pixels, age, frequency, side, flip)
            checks++
          }
        }
      } finally {
        geometry.dispose()
        material.uniforms.uFrameRects.value.dispose()
        material.dispose()
      }
    }
  } finally {
    renderer.setRenderTarget(previous)
    target.dispose()
    white.dispose()
    noise.dispose()
  }
  return checks
}
