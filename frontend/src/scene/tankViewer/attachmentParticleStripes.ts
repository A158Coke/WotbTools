import * as THREE from 'three'
import { windNoise } from '../particleWindNoise.js'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { validAlphaSegments, type AlphaSegments } from '../playback/attachmentAlphaCurve.js'
import { softParticleDistance, softParticleFragment, softParticleOutput, softParticleUniforms, softParticleVertex } from '../playback/softParticleShader.js'

type Force = {
  kind: 'drag' | 'wind' | 'pointgr'
  timing: 'const' | 'ovr_prt' | 'ovr_layer' | 'seconds'
  power: AlphaSegments[]
  turbulence: AlphaSegments
  kill: boolean
  direction: number[]
  center: number[]
  radius: number
  randomTarget: boolean
  frequency: number
  turbulenceFrequency: number
  bias: number
  backward: number
  velocityTurbulence: boolean
}

type Parent = {
  rate: number
  rateVariation: number
  life: number
  lifeVariation: number
  speed: number
  speedVariation: number
  start: number
  end: number
  radius: number
  basis: number[]
  power: number
  forces: Force[]
}

type Stripe = {
  name: string
  texture: number
  rect: [number, number, number, number]
  matrix: number[]
  blend: 'alpha'
  basis: 1 | 17 | 32 | 48
  start: number
  end: number
  duration: number
  offset: number
  repeatCount?: number
  prewarm: number
  alpha: number
  life: number
  width: number
  step: number
  tile: number
  scrollU: number
  scrollV: number
  fadeFront: number
  fadeBack: number
  perspective: boolean
  randomOffset: boolean
  softDepthSlope: number | null
  widthCurve: AlphaSegments
  color: AlphaSegments[]
  tint: AlphaSegments[]
  parent: Parent | null
  nodeVelocity?: number[]
  lod?: { distances: number[]; active: boolean[] }
}

const finite = Number.isFinite
const vec = (value: unknown, count: number): value is number[] =>
  Array.isArray(value) && value.length === count && value.every(finite)
const curves = (value: unknown, count: number): value is AlphaSegments[] =>
  Array.isArray(value) && value.length === count && value.every(validAlphaSegments)

function validForce(force: Force) {
  return force && ['drag', 'wind', 'pointgr'].includes(force.kind)
    && ['const', 'ovr_prt', 'ovr_layer', 'seconds'].includes(force.timing)
    && curves(force.power, 3) && validAlphaSegments(force.turbulence)
    && vec(force.direction, 3) && vec(force.center, 3)
    && [force.radius, force.frequency, force.turbulenceFrequency,
      force.bias, force.backward].every(finite)
    && force.radius >= 0 && force.frequency >= 0 && force.turbulenceFrequency >= 0
    && typeof force.kill === 'boolean' && typeof force.randomTarget === 'boolean' && typeof force.velocityTurbulence === 'boolean'
}

function validParent(value: Parent | null) {
  return value === null || (!!value && vec(value.basis, 4)
    && [value.rate, value.rateVariation, value.life, value.lifeVariation, value.speed,
      value.speedVariation, value.start, value.end, value.radius, value.power].every(n => finite(n) && n >= 0)
    && value.life > 0 && value.life + value.lifeVariation <= 6 && value.end > value.start
    && value.rate + value.rateVariation <= 120
    && Array.isArray(value.forces) && value.forces.length <= 4 && value.forces.every(validForce))
}

function isStripe(value: unknown): value is Stripe {
  if (!value || typeof value !== 'object') return false
  const p = value as Stripe
  return typeof p.name === 'string' && p.blend === 'alpha' && [1, 17, 32, 48].includes(p.basis)
    && Number.isInteger(p.texture) && p.texture >= 0 && vec(p.rect, 4) && vec(p.matrix, 16)
    && (p.nodeVelocity === undefined || vec(p.nodeVelocity, 3))
    && [p.alpha, p.life, p.width, p.step, p.tile, p.scrollU, p.scrollV, p.fadeFront, p.fadeBack,
      p.start, p.end, p.duration, p.offset, p.prewarm].every(finite)
    && p.life > 0 && p.life <= 6 && p.width > 0 && p.step > 0 && p.duration > 0
    && p.start >= 0 && p.end > p.start && p.prewarm >= 0 && p.prewarm <= p.duration && p.offset >= 0
    && (p.repeatCount === undefined || (Number.isSafeInteger(p.repeatCount) && p.repeatCount > 0))
    && (p.softDepthSlope === null || (finite(p.softDepthSlope) && p.softDepthSlope > 0))
    && typeof p.perspective === 'boolean' && typeof p.randomOffset === 'boolean'
    && validAlphaSegments(p.widthCurve) && curves(p.color, 4) && curves(p.tint, 4) && validParent(p.parent)
    && (p.lod === undefined || (!!p.lod && vec(p.lod.distances, 4)
      && Array.isArray(p.lod.active) && p.lod.active.length === 4 && p.lod.active.every(x => typeof x === 'boolean')))
}

const { clamp, lerp } = THREE.MathUtils
const dt = 1 / 60
const randomTableSize = 1024
const f32 = Math.fround
const nativeColor = (v: number) => Math.trunc(f32(f32(clamp(v, 0, 1)) * 255)) / 255

export function stripeAtlasUv(rect: [number, number, number, number], side: number,
  distance: number, tile: number, scrollU: number, scrollV: number, distanceOffset: number) {
  // Steam 11.22.0 0xf674c3..0xf67547 uses atlas U endpoints directly,
  // with V scroll added a second time whenever the stripe has a longitudinal offset.
  return [rect[0] + rect[2] * side + scrollU,
    distance * tile + scrollV + (Math.abs(distanceOffset) > 1.1920928955078125e-7 ? distanceOffset * tile + scrollV : 0)]
}

function curveValue(curve: AlphaSegments, time: number) {
  const { keys, hold } = curve
  const next = keys.findIndex(key => time < key[0])
  const a = keys[next < 0 ? keys.length - 1 : Math.max(0, next - 1)]
  if (next <= 0 || hold[next - 1]) return a[1]
  const b = keys[next], d = b[0] - a[0], t = (time - a[0]) / d
  const p = a[1] + d * a[2] / 3, q = b[1] - d * a[3] / 3
  const mid = lerp(p, q, t)
  return lerp(lerp(lerp(a[1], p, t), mid, t), lerp(mid, lerp(q, b[1], t), t), t)
}

function random01(index: number, salt: number) {
  let x = (index + Math.imul(salt, 0x9e3779b9)) | 0
  x = Math.imul(x ^ (x >>> 16), 0x21f0aaad)
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97)
  return ((x ^ (x >>> 15)) >>> 0) / 0x100000000
}

function vanDerCorput(index: number, base: number) {
  let sum = 0, factor = 1 / base
  for (; index > 0; index = Math.floor(index / base), factor /= base) sum += (index % base) * factor
  return sum
}

function direction(theta: number, z: number) {
  const r = Math.sqrt(Math.max(0, 1 - z * z))
  return new THREE.Vector3(r * Math.cos(theta), r * Math.sin(theta), z)
}

type Point = { position: THREE.Vector3; at: number; speed?: THREE.Vector3 }
type Trail = {
  born: number
  limit: number
  seed: number
  tint: number[]
  distanceOffset: number
  position: THREE.Vector3
  speed: THREE.Vector3
  points: Point[]
  completed: boolean
}

type Checkpoint = { tick: number; births: number; serial: number; trails: Trail[] }

function checkpoint(tick: number, births: number, serial: number, trails: Trail[]): Checkpoint {
  return { tick, births, serial, trails: trails.map(trail => ({
    ...trail, position: trail.position.clone(), speed: trail.speed.clone(),
    points: trail.points.map(point => ({ ...point, position: point.position.clone() })),
  })) }
}

function trailAt(p: Stripe, serial: number, time: number) {
  const parent = p.parent
  const orbit = direction(vanDerCorput(serial + 1, 3) * Math.PI * 2, vanDerCorput(serial + 1, 5) * 2 - 1)
  if (parent) orbit.applyQuaternion(new THREE.Quaternion().fromArray(parent.basis))
  return {
    born: time, limit: parent ? parent.life + parent.lifeVariation * random01(serial, 1) : Infinity,
    seed: Math.floor(random01(serial, 3) * 0x100000000),
    tint: p.tint.map(curve => curveValue(curve, random01(serial, 4))),
    distanceOffset: p.randomOffset && p.tile !== 0 ? random01(serial, 5) / p.tile : 0,
    position: orbit.clone().multiplyScalar(parent?.radius ?? 0),
    speed: orbit.multiplyScalar(parent ? parent.power * (parent.speed + parent.speedVariation * random01(serial, 2)) : 0),
    points: [], completed: false,
  } satisfies Trail
}

function advanceParent(trail: Trail, parent: Parent, time: number, age: number, scratch: THREE.Vector3) {
  const { position, speed } = trail
  position.addScaledVector(speed, dt)
  const phase = age / trail.limit
  const layerTime = time - parent.start
  for (const f of parent.forces) {
    const t = f.timing === 'const' ? 0 : f.timing === 'ovr_prt' ? phase
      : f.timing === 'seconds' ? age : layerTime / (parent.end - parent.start)
    const power = f.power.map(curve => curveValue(curve, t))
    if (f.kind === 'drag') {
      speed.multiply(scratch.fromArray(power).multiplyScalar(-dt).addScalar(1).max(new THREE.Vector3()))
    } else if (f.kind === 'pointgr') {
      scratch.fromArray(f.center).sub(position)
      if (scratch.lengthSq() <= f.radius * f.radius) {
        if (f.kill) return true
        position.copy(scratch.normalize().multiplyScalar(-f.radius).add(new THREE.Vector3().fromArray(f.center)))
        continue
      }
      if (f.randomTarget) {
        const index = trail.seed % randomTableSize
        scratch.addScaledVector(direction(random01(index, 6) * Math.PI * 2, 1 - 2 * random01(index, 7)), f.radius)
      }
      speed.add(scratch.normalize().multiply(new THREE.Vector3().fromArray(power)).multiplyScalar(dt))
    } else {
      const wind = new THREE.Vector3().fromArray(f.direction)
      const strength = curveValue(f.turbulence, t)
      if (strength !== 0) {
        windNoise(phase, f.turbulenceFrequency, trail.seed, scratch)
        if (trail.seed % 100 < 100 - f.backward && wind.dot(scratch) < 0) scratch.negate()
        scratch.multiplyScalar(strength * dt)
        if (f.velocityTurbulence) {
          const length = speed.length()
          speed.add(scratch).normalize().multiplyScalar(length)
        } else {
          position.addScaledVector(scratch, dt)
        }
      }
      const multiplier = f.frequency === 0 ? 1 : f.bias + windNoise(phase, f.frequency, trail.seed, scratch).x
      speed.addScaledVector(wind, power[0] * 100 * dt * dt * multiplier)
    }
  }
  return false
}

function makeMaterial(p: Stripe, texture: THREE.Texture) {
  return new THREE.ShaderMaterial({
    name: 'AttachmentParticleStripe',
    uniforms: { uSprite: { value: texture },
      uTime: { value: 0 }, ...softParticleUniforms(p.softDepthSlope ?? undefined) },
    defines: { SOFT_PARTICLES: p.softDepthSlope === null ? 0 : 1 },
    vertexShader: [
      'attribute vec3 ribbonUv; attribute vec4 ribbonColor;',
      'varying vec3 vStripeUv; varying vec4 vStripeColor;',
      '#include <common>', '#include <logdepthbuf_pars_vertex>', softParticleDistance,
      'void main() {',
      '  vec4 center = viewMatrix * vec4(position, 1.0);',
      '  vStripeColor = ribbonColor; vStripeUv = ribbonUv;',
      softParticleVertex, '  gl_Position = projectionMatrix * center;',
      '#include <logdepthbuf_vertex>', '}',
    ].join('\n'),
    fragmentShader: [
      'uniform sampler2D uSprite;',
      'varying vec3 vStripeUv; varying vec4 vStripeColor;',
      '#include <logdepthbuf_pars_fragment>', softParticleFragment,
      'void main() {', '#include <logdepthbuf_fragment>',
      '  vec2 uv = vStripeUv.xy / max(vStripeUv.z, 0.000001);',
      '  gl_FragColor = texture2D(uSprite, uv) * vStripeColor;',
      softParticleOutput('alpha'), '}',
    ].join('\n'),
    side: THREE.DoubleSide, transparent: true, depthWrite: false, depthFunc: THREE.LessDepth,
  })
}

function buildStripe(p: Stripe, texture: THREE.Texture) {
  const parent = p.parent
  const maxTrails = parent ? Math.ceil((parent.rate + parent.rateVariation) * (parent.life + parent.lifeVariation + p.life)) + 2 : 1
  const maxPoints = Math.ceil(p.life / dt) + 3
  const geometry = new THREE.BufferGeometry()
  const position = new THREE.BufferAttribute(new Float32Array(maxTrails * maxPoints * 6), 3).setUsage(THREE.DynamicDrawUsage)
  const uv = new THREE.BufferAttribute(new Float32Array(position.array.length), 3).setUsage(THREE.DynamicDrawUsage)
  const color = new THREE.BufferAttribute(new Float32Array(maxTrails * maxPoints * 8), 4).setUsage(THREE.DynamicDrawUsage)
  const index = new THREE.BufferAttribute(new Uint32Array(maxTrails * (maxPoints - 1) * 6), 1).setUsage(THREE.DynamicDrawUsage)
  geometry.setAttribute('position', position).setAttribute('ribbonUv', uv).setAttribute('ribbonColor', color).setIndex(index)
  const material = makeMaterial(p, texture)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = p.name
  mesh.matrixAutoUpdate = false
  mesh.matrix.fromArray(p.matrix)
  mesh.frustumCulled = false
  mesh.userData.attachmentParticleSortOrigin = new THREE.Vector3().setFromMatrixPosition(mesh.matrix)
  let tick = 0, serial = 0, births = 0, cycle = -1
  let trails: Trail[] = []
  const history: Checkpoint[] = []
  let loop = 0
  const scratch = new THREE.Vector3(), along = new THREE.Vector3(), across = new THREE.Vector3(),
    origin = new THREE.Vector3(), head = new THREE.Vector3(), forward = new THREE.Vector3()
  const originQuat = new THREE.Quaternion(), originScale = new THREE.Vector3()
  const nodeVelocity = new THREE.Vector3().fromArray(p.nodeVelocity ?? [0, 0, 0])
  let now = 0
  geometry.setDrawRange(0, 0)

  function reset() {
    tick = 0; serial = 0; births = 0; trails = []; cycle = -1
    history.length = 0
    geometry.setDrawRange(0, 0)
  }

  function emit(time: number) {
    if (parent && parent.start < time && time <= parent.end) {
      births += (parent.rate + parent.rateVariation * random01(tick, 8)) * dt
      while (births >= 1) {
        births--
        trails.push(trailAt(p, serial++, time))
      }
    } else if (!parent && trails.length === 0 && p.start < time && time <= p.end) {
      trails.push(trailAt(p, serial++, time))
    }
  }

  function sampleHead(trail: Trail, time: number) {
    head.copy(trail.position).applyQuaternion(originQuat).add(origin)
    const previous = trail.points.at(-1)
    if (previous && head.distanceToSquared(previous.position) <= p.step * p.step) return
    trail.points.push({ position: head.clone(), at: time,
      speed: nodeVelocity.lengthSq() > 0 ? nodeVelocity.clone().applyQuaternion(originQuat) : undefined })
  }

  // The tail keeps drifting after the emitter stops. Its lifetime belongs to
  // each sampled point, independent of the parent particle's lifetime.
  function agePoints(points: Point[], time: number) {
    while (points.length && time - points[0].at >= p.life) points.shift()
    for (const point of points) if (point.speed) point.position.addScaledVector(point.speed, dt)
  }

  function updateTrail(trail: Trail, time: number) {
    const age = time - trail.born
    if (parent && !trail.completed && age > 0 && age < trail.limit) {
      trail.completed = advanceParent(trail, parent, time, age, scratch)
    }
    if (age >= trail.limit || time > p.end) trail.completed = true
    if (!trail.completed) sampleHead(trail, time)
    agePoints(trail.points, time)
    return !trail.completed || trail.points.length > 0
  }

  function rewind(goal: number) {
    while (history.length && history.at(-1)!.tick > goal) history.pop()
    // Consume the snapshot so simulation never mutates a retained checkpoint.
    const saved = history.pop()
    if (saved) ({ tick, births, serial, trails } = saved)
    else reset()
  }

  function readOrigin() {
    // The stripe has a fixed local matrix, but its parent joint can move.
    mesh.matrixWorldNeedsUpdate = true
    mesh.updateWorldMatrix(true, false)
    mesh.matrixWorld.decompose(origin, originQuat, originScale)
  }

  function step(time: number) {
    emit(time)
    trails = trails.filter(trail => updateTrail(trail, time))
    // Retain at most six seconds of checkpoints. Dense emitters can always
    // replay from an earlier tick instead of retaining an unbounded copy.
    if (tick % 60 || trails.reduce((n, t) => n + 1 + t.points.length, 0) > 2048) return
    if (history.length === 6) history.shift()
    history.push(checkpoint(tick, births, serial, trails))
  }

  function advance(samplePose?: (elapsed: number) => void, loopStart = 0) {
    const elapsed = material.uniforms.uTime.value - p.offset + p.prewarm
    if (!finite(elapsed) || elapsed < p.prewarm || (p.repeatCount && elapsed >= p.duration * p.repeatCount)) {
      reset()
      return
    }
    const nextCycle = Math.floor(elapsed / p.duration)
    now = elapsed - nextCycle * p.duration
    const goal = Math.floor(now / dt)
    if (nextCycle !== cycle || loop !== loopStart) reset()
    else if (goal < tick) rewind(goal)
    cycle = nextCycle
    loop = loopStart
    if (!samplePose || tick === goal) {
      readOrigin()
      while (tick < goal) step(++tick * dt)
      return
    }
    // Prewarm before the first available pose holds that pose. Render and
    // sibling particle layers must always see the caller's target time.
    const start = cycle * p.duration + p.offset - p.prewarm
    try {
      while (tick < goal) {
        const time = ++tick * dt
        samplePose(loopStart + Math.max(0, start + time))
        readOrigin()
        step(time)
      }
    } finally {
      samplePose(loopStart + material.uniforms.uTime.value)
      readOrigin()
    }
  }

  function drawPoints(trail: Trail) {
    const points = trail.points.slice().reverse()
    if (!trail.completed) {
      head.copy(trail.position).applyQuaternion(originQuat).add(origin)
      if (points.length && !points[0].position.equals(head)) points.unshift({ position: head, at: now })
    }
    return points
  }

  let vertex = 0, indices = 0
  function writeTrail(trail: Trail, points: Point[], camera: THREE.Camera) {
    const distance = [0]
    for (let i = 1; i < points.length; i++) {
      distance.push(distance[i - 1] + points[i].position.distanceTo(points[i - 1].position))
    }
    const length = distance[distance.length - 1]
    const start = vertex
    const age = now - trail.born
    for (const [i, point] of points.entries()) {
      if (p.basis & 32) {
        along.subVectors(points[Math.max(0, i - 1)].position, points[Math.min(points.length - 1, i + 1)].position)
        across.crossVectors(forward, along).normalize()
      } else {
        across.setFromMatrixColumn(camera.matrixWorld, 0)
      }
      const phase = clamp((now - point.at) / p.life, 0, 1)
      const width = Math.max(0, p.width * curveValue(p.widthCurve, phase))
      const fromFront = p.fadeFront > 0 ? clamp(distance[i] / p.fadeFront, 0, 1) : 1
      const fromBack = p.fadeBack > 0 ? clamp((length - distance[i]) / p.fadeBack, 0, 1) : 1
      const rgba = p.color.map((curve, j) => curveValue(curve, phase) * trail.tint[j])
      const alpha = nativeColor(rgba[3] * p.alpha * fromFront * fromBack)
      for (const side of [0, 1]) {
        scratch.copy(point.position).addScaledVector(across, (0.5 - side) * width)
        position.setXYZ(vertex, scratch.x, scratch.y, scratch.z)
        const q = p.perspective ? width : 1
        const [u, v] = stripeAtlasUv(p.rect, side, distance[i], p.tile, age * p.scrollU, age * p.scrollV, trail.distanceOffset)
        uv.setXYZ(vertex, u * q, v * q, q)
        color.setXYZW(vertex++, nativeColor(rgba[0]), nativeColor(rgba[1]), nativeColor(rgba[2]), alpha)
      }
    }
    for (let a = start; a + 3 < vertex; a += 2) {
      index.array.set([a, a + 3, a + 1, a, a + 2, a + 3], indices)
      indices += 6
    }
  }

  // Set drawRange before Three builds the render list and uploads attributes.
  function prepare(camera: THREE.Camera) {
    geometry.setDrawRange(0, 0)
    if (!trails.length) return
    camera.getWorldDirection(forward)
    if (p.lod) {
      const distance = scratch.setFromMatrixPosition(camera.matrixWorld).distanceTo(origin)
      const first = p.lod.distances.slice(0, 3).findIndex(d => distance < d)
      if (!p.lod.active[first < 0 ? 3 : first]) return
    }
    vertex = indices = 0
    for (const trail of trails) {
      const points = drawPoints(trail)
      if (points.length < 2 || (vertex + points.length * 2) > position.count) continue
      writeTrail(trail, points, camera)
    }
    position.needsUpdate = uv.needsUpdate = color.needsUpdate = index.needsUpdate = true
    geometry.setDrawRange(0, indices)
  }
  return { mesh, advance, prepare, reset }
}

export async function buildAttachmentParticleStripes({ scene, parser }: { scene: THREE.Object3D; parser?: GLTF['parser'] }) {
  const group = new THREE.Group()
  group.name = 'AttachmentParticleStripes'
  const materials: THREE.ShaderMaterial[] = []
  const rows: unknown = scene.userData.attachmentStripes
  const stripes: ReturnType<typeof buildStripe>[] = []
  if (parser && Array.isArray(rows)) {
    const built = await Promise.all(rows.filter(isStripe).map(async p => {
      const texture = await parser.getDependency('texture', p.texture).catch(() => null)
      return texture instanceof THREE.Texture ? buildStripe(p, texture) : null
    }))
    for (const stripe of built) {
      if (!stripe) continue
      group.add(stripe.mesh)
      materials.push(stripe.mesh.material)
      stripes.push(stripe)
    }
  }
  return { group, materials, stripes }
}
