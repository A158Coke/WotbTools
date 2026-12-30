import * as THREE from 'three'
import { buildAmbientParticles } from '../src/scene/playback/ambientParticles.js'
import { applyMapEffects } from '../src/scene/playback/mapEffectClock.js'

const zero = [0, 0, 0]
const gravity = {
  center: [1.25, .75, -.5], radius: .25, power: [2, 1, 3], powerVariation: [1, 2, 3],
  spin: zero, spinVariation: zero,
}

function fixture(changes) {
  return {
    texture: 0, frames: Array.from({ length: 16 }, (_, i) => [i / 16, 0, 1 / 16, 1, 0, 0, 1, 1]),
    shape: 'rect', position: zero, rectSize: zero, radius: 0, innerRadius: 0, angleBase: 0, angleVariation: 0,
    color: [1, 1, 1], alpha: 1, size: [.125, .125], sizeVariation: [0, 0], blend: 'alpha',
    life: 1, lifeVariation: 0, offset: 0, alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
    rotation: 0, rotationVariation: 0, spin: 0, spinVariation: 0, speed: 0, speedVariation: 0, range: 0,
    randomFrameOnStart: false, loopFrames: true, blendFrames: true, frameFPS: 13,
    count: 1, countVariation: 0, prewarm: 0, duration: 3, birthWindow: [0, 3], clearOnRestart: true,
    pointGravity: gravity, ...changes,
  }
}

function check(condition, detail) {
  if (!condition) throw new Error('Point gravity mismatch ' + JSON.stringify(detail))
}

// Advance an integer emission remainder one step at a time. Never infer births
// from the instance count, a ring index, or the runtime's window calculation.
function births(row, tick) {
  const result = []
  function emit(hz, last, warm) {
    let carry = 0
    for (let i = 1; i <= last; i++) {
      carry += row.count
      const batch = Math.floor(carry / hz)
      carry -= batch * hz
      for (let j = 0; j < batch; j++) {
        result.push({ serial: result.length, initial: j / (hz * batch), warm: warm ? last - i : 0, tick: warm ? 0 : i })
      }
    }
  }
  emit(30, 30 * row.prewarm, true)
  emit(60, tick, false)
  return result.filter(b => 2 * b.warm + tick - b.tick < row.life * 60).reverse()
}

// Independent CPU evaluation of the specified unsigned 32-bit draw stream.
function draw(index) {
  let x = Math.imul(1 + index, 0x9e3779b1)
  x = Math.imul(x ^ (x >>> 15), 0x85ebca6b)
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35)
  return ((x ^ (x >>> 16)) >>> 8) / 8388608 - 1
}

function reference(row, birth, tick, fraction, target, spawn) {
  const { center: [x, y, z], radius, power, powerVariation, animation } = row.pointGravity
  // Check in absolute coordinates, independently of the shader's
  // relative integration. The scene root converts DAVA Z-up to Y-up.
  const [ox, oy, oz] = row.position
  const origin = new THREE.Vector3(ox, oz, -oy)
  const center = new THREE.Vector3(x, z, -y).add(origin)
  const goal = center.clone().addScaledVector(target, radius)
  const position = new THREE.Vector3(spawn.x, spawn.z, -spawn.y).add(origin), velocity = new THREE.Vector3()
  let age = 0, frame = 0, phase = 0, killed = false
  function advance(dt) {
    age += dt
    // Independent closed form for the smoothstep animation in this fixture.
    const t = age / row.life
    phase += dt * row.frameFPS * (animation ? 1 + t * t * (3 - 2 * t) : 1)
    if (phase > 1) {
      const whole = Math.floor(phase)
      frame += whole
      if (frame >= row.frames.length) frame = row.loopFrames ? 0 : row.frames.length - 1
      phase -= whole
    }
    position.addScaledVector(velocity, dt)
  }
  const count = birth.warm + tick - birth.tick
  for (let i = 0; i <= count; i++) {
    if (killed) return null
    const dt = i === 0 ? birth.initial : i <= birth.warm ? 1 / 30 : 1 / 60
    advance(dt)
    if (age >= row.life) return null
    if (position.distanceToSquared(center) <= radius * radius) {
      killed = true
      continue
    }
    const base = (birth.serial * 192 + i) * 3
    const force = power.map((p, axis) => p + powerVariation[axis] * draw(base + axis))
    const direction = goal.clone().sub(position).normalize()
    velocity.addScaledVector(direction.multiply(new THREE.Vector3(force[0], force[2], force[1])), dt)
  }
  if (!killed) advance(fraction)
  return age < row.life ? { position, frame, phase, killed, age } : null
}

// Retain the product's simulation, early vertex rejection, corner rotation
// and frame selection. Rasterize each quad to a separate column. The central
// pixel averages opposite corners and therefore measures the actual center.
function probe(material, width) {
  const varying = 'varying vec4 vPointProbe;\n'
  material.vertexShader = varying + material.vertexShader.replace(/}\s*$/, `
    vPointProbe = vec4(center.xyz, age);
    gl_Position = vec4(2.0 * (float(gl_InstanceID) + uv.x) / ${width}.0 - 1.0, 2.0 * uv.y - 1.0, 0.0, 1.0);
  }`)
  material.fragmentShader = varying + material.fragmentShader.replace(/}\s*$/, `
    gl_FragColor = gl_FragCoord.y < 1.0 ? vec4(vFrame, vFrameBlend, vOverLife, 1.0) : vPointProbe;
  }`)
  material.blending = THREE.NoBlending
}

// The unmodified shader must sample the right texel as well as reporting
// the right frame. A progress of exactly one retains the old unblended
// frame, and the next step advances by two. The last frame must not wrap.
function verifyAtlas(renderer, scene, camera, materials) {
  const target = new THREE.WebGLRenderTarget(1, 1)
  const pixel = new Uint8Array(4)
  const frames = [[59, -1], [60, 0], [61, 0], [62, 2], [63, 2], [74, 14], [75, 14], [76, 15],
    [80, 15], [119, 15], [120, 0], [75, 14], [61, 0], [59, -1]]
  try {
    renderer.setRenderTarget(target)
    for (const [tick, frame] of frames) {
      applyMapEffects({ sceneSeconds: tick / 60, battleSeconds: -1 }, materials, undefined, null)
      renderer.render(scene, camera)
      renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel)
      check(pixel[0] === (frame < 0 ? 0 : 8 + 16 * frame), { tick, frame, red: pixel[0] })
    }
  } finally {
    target.dispose()
  }
  return frames.length
}

async function scan(renderer, texture, camera, row, times) {
  const source = new THREE.Group()
  source.userData.ambientParticles = [row]
  const parser = { getDependency: async (kind, index) => kind === 'texture' && index === 0 ? texture : null }
  const { group, materials, builtEntries } = await buildAmbientParticles({ scene: source, parser })
  check(builtEntries === 1 && materials.length === 1, { row, builtEntries })
  const [material] = materials
  const { geometry } = group.children[0]
  const steps = geometry.getAttribute('aPointStep'), targets = geometry.getAttribute('aPointTarget')
  const width = steps.count
  const target = new THREE.WebGLRenderTarget(width, 3, { type: THREE.FloatType, depthBuffer: false })
  const pixels = new Float32Array(width * 12)
  const scene = new THREE.Scene().add(group)
  group.rotation.x = -Math.PI / 2
  const goalBySerial = new Map(), spinBySerial = new Map()
  let checks = 0
  try {
    if (!row.loopFrames) {
      checks += verifyAtlas(renderer, scene, camera, materials)
      material.needsUpdate = true
    }
    probe(material, width)
    renderer.setRenderTarget(target)
    for (const time of times) {
      applyMapEffects({ sceneSeconds: time / 60, battleSeconds: -1 }, materials, undefined, null)
      const period = (row.duration - row.prewarm) * 60
      const local = time > period ? time - period : time
      const tick = Math.floor(local), fraction = (local - tick) / 60
      const clock = material.uniforms.uPointClock.value
      const slots = births(row, tick)
      check(clock.x === tick && Math.abs(clock.y - fraction) < 1e-12 && slots.length === geometry.instanceCount,
        { time, tick, fraction, clock, slots: slots.length, instances: geometry.instanceCount })
      renderer.render(scene, camera)
      renderer.readRenderTargetPixels(target, 0, 0, width, 3, pixels)
      for (let i = 0; i < width; i++) {
        const birth = slots[i]
        const detail = { time, count: row.count, i, birth }
        let expected
        if (birth) {
          check(steps.getX(i) === Math.fround(birth.initial) && steps.getY(i) === birth.warm
            && steps.getZ(i) === birth.tick && steps.getW(i) === birth.serial, detail)
          const direction = new THREE.Vector3().fromBufferAttribute(targets, i)
          const earlier = goalBySerial.get(birth.serial)
          check(Math.abs(direction.length() - 1) < 1e-6 && (!earlier || earlier.equals(direction)), { ...detail, direction, earlier })
          goalBySerial.set(birth.serial, direction)
          const spin = new THREE.Vector3().fromBufferAttribute(geometry.getAttribute('aPointSpin'), i)
          const priorSpin = spinBySerial.get(birth.serial)
          check(!priorSpin || priorSpin.equals(spin), { ...detail, spin, priorSpin })
          if (row.randomSpinDirection) {
            check(spin.toArray().every((v, axis) => {
              const { spin: base, spinVariation } = row.pointGravity
              const low = Math.min(Math.abs(base[axis]), Math.abs(base[axis] + spinVariation[axis]))
              const high = Math.max(Math.abs(base[axis]), Math.abs(base[axis] + spinVariation[axis]))
              return v * spin.x > 0 && Math.abs(v) >= low - 1e-6 && Math.abs(v) <= high + 1e-6
            }), { ...detail, spin })
          }
          spinBySerial.set(birth.serial, spin)
          expected = reference(row, birth, tick, fraction, direction,
            new THREE.Vector3().fromBufferAttribute(geometry.getAttribute('aSpawn'), i))
        }
        const [frame, phase, colorAge, visible] = pixels.slice(i * 4, i * 4 + 4)
        check(visible === (expected ? 1 : 0), { ...detail, visible, expected })
        if (expected) {
          const xyz = new THREE.Vector3().fromArray(pixels, (width + i) * 4)
          xyz.z += camera.position.z
          const age = pixels[(width + i) * 4 + 3]
          const spin = spinBySerial.get(birth.serial)
          const angles = new THREE.Euler(spin.y * age, spin.x * age, spin.z * age, 'XYZ')
          const top = new THREE.Vector3().fromArray(pixels, (2 * width + i) * 4)
          top.z += camera.position.z
          const edge = new THREE.Vector3(0, row.size[1] / 3, 0).applyEuler(angles)
          check(top.sub(xyz).distanceTo(edge) < 2e-5, { ...detail, top, edge })
          const normalized = expected.killed ? 1 + .1 / row.life : expected.age / row.life
          check(xyz.distanceTo(expected.position) < 2e-5 && Math.abs(expected.age - age) < 2e-6
            && frame === expected.frame && Math.abs(phase - expected.phase) < 2e-5
            && Math.abs(colorAge - normalized) < 3e-6, { ...detail, xyz, age, frame, phase, colorAge, expected })
        }
        checks++
      }
    }
    if (row.randomSpinDirection) {
      const signs = new Set([...spinBySerial.values()].map(spin => Math.sign(spin.x)))
      check(signs.size === 2, 'missing spin direction')
    }
    if (goalBySerial.size > 1) check(new Set([...goalBySerial.values()].map(v => v.toArray().join())).size > 1, 'constant target')
  } finally {
    target.dispose()
    material.uniforms.uFrameRects.value.dispose()
    material.dispose()
    geometry.dispose()
  }
  return checks
}

export async function verifyPointGravity(renderer) {
  const prior = renderer.getRenderTarget(), clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha()
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 10)
  camera.position.z = 5
  const colors = new Uint8Array(16 * 4).fill(255)
  for (let i = 0; i < 16; i++) colors[i * 4] = 8 + 16 * i
  const texture = new THREE.DataTexture(colors, 16, 1)
  texture.minFilter = texture.magFilter = THREE.LinearFilter
  texture.needsUpdate = true
  const animation = { keys: [[0, 1, 0, 0], [1, 2, 0, 0]], hold: [0, 0] }
  const run = (settings, times) => scan(renderer, texture, camera, fixture(settings), times)
  try {
    renderer.setClearColor(0, 0)
    let total = await run({ pointGravity: { ...gravity, animation } }, [
      0, 59, 60, 61, 62, 68, 76, 85, 90, 90.5, 107, 118, 120, 180, 181, 239, 240, 90, 60,
    ])
    // Exactly one frame of progress is retained until the following step.
    total += await run({
      frameFPS: 60, loopFrames: false, blendFrames: false, size: [2, 2],
      pointGravity: { ...gravity, power: zero, powerVariation: zero },
    }, [60, 61, 62, 63, 64, 75, 76, 90, 61])
    // Translation carries both the particle and its attractor. At the
    // shared origin the birth touches immediately, irrespective of X.
    for (const position of [zero, [1, 0, 0]]) {
      total += await run({ position, pointGravity: { ...gravity, center: zero } }, [59, 60, 61, 62, 60])
    }
    // Moving only the origin must not turn a separated target into a hit.
    for (const position of [zero, [1, -.5, .75]]) {
      total += await run({ position, pointGravity: { ...gravity, center: [1, -.5, .75] } },
        [59, 60, 61, 62, 65, 85.5, 90, 119, 120, 61])
    }
    // Step zero hits the sphere boundary. The killing step still submits
    // the particle; the next complete step must remove it.
    total += await run({ pointGravity: { ...gravity, center: [.25, 0, 0] } }, [59, 60, 61, 62, 120, 121, 60])
    total += await run({
      pointGravity: { ...gravity, center: [.25, 0, 0], radius: .125, power: [120, 0, 0], powerVariation: zero },
    }, [60, 61, 62, 63, 64, 64.5, 65, 66, 64, 63])
    total += await run({
      count: 120, life: .113, prewarm: 1, randomSpinDirection: true, rectSize: [.1, .2, .3],
      pointGravity: { ...gravity, spin: [-.4, .9, 1.4], spinVariation: [.2, .3, .6] },
    }, [0, 1, 2, 3, 7, 119, 120, 121, 122, 1, 0])
    return total
  } finally {
    renderer.setRenderTarget(prior)
    renderer.setClearColor(clear, alpha)
    texture.dispose()
  }
}
