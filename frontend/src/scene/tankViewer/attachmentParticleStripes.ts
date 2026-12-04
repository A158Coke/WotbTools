import * as THREE from 'three'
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
const noiseSize = 59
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

// DAVA's two-octave noise. Steam 11.22.0 fills a 59 × 59 table at 0xf77e10.
function perlin(x: number, y: number, wrap: number) {
  const a = Math.floor(x), b = Math.floor(y), u = x - a, v = y - b
  const permute = (n: number) => (34 * n * n + n) % 289
  function dot(ix: number, iy: number, dx: number, dy: number) {
    const seed = f32(permute(permute(ix % wrap) + iy % wrap) / 41)
    const g = 2 * Math.abs(seed - Math.floor(seed)) - 1
    const gx = g - Math.floor(g + 0.5), gy = Math.abs(g) - 0.5
    return (gx * dx + gy * dy) * (1.792842914 - 0.853734721 * (gx * gx + gy * gy))
  }
  const s = u * u * (3 - 2 * u), t = v * v * (3 - 2 * v)
  return 2.3 * lerp(lerp(dot(a, b, u, v), dot(a + 1, b, u - 1, v), s),
    lerp(dot(a, b + 1, u, v - 1), dot(a + 1, b + 1, u - 1, v - 1), s), t)
}

const noiseGrid: THREE.Vector3[] = []
function windNoise(age: number, frequency: number, seed: number, out: THREE.Vector3) {
  const column = seed % noiseSize
  const coord = age * frequency * noiseSize + column
  const row = Math.floor(coord)
  function lookup(i: number) {
    const index = (i % noiseSize) * noiseSize + column
    return noiseGrid[index] ??= new THREE.Vector3().fromArray(
      [[0, 0], [123.4, 129845.6], [-9519, 9051]].map(([ox, oy]) => {
        const x = f32(f32(ox) + f32((i % noiseSize) * f32(2 / (noiseSize - 1))))
        const y = f32(f32(oy) + f32(column * f32(2 / (noiseSize - 1))))
        return perlin(x, y, 8) + 0.5 * perlin(x, y, 16)
      }))
  }
  return out.copy(lookup(row)).lerp(lookup(row + 1), coord - row)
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
  const scratch = new THREE.Vector3(), along = new THREE.Vector3(), across = new THREE.Vector3(),
    origin = new THREE.Vector3(), head = new THREE.Vector3(), forward = new THREE.Vector3()
  const originQuat = new THREE.Quaternion(), originScale = new THREE.Vector3()
  const nodeVelocity = new THREE.Vector3().fromArray(p.nodeVelocity ?? [0, 0, 0])
  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    geometry.setDrawRange(0, 0)
    const elapsed = material.uniforms.uTime.value - p.offset + p.prewarm
    if (elapsed < p.prewarm || (p.repeatCount && elapsed >= p.duration * p.repeatCount)) return
    const nextCycle = Math.floor(elapsed / p.duration)
    const now = elapsed - nextCycle * p.duration
    const goal = Math.floor(now / dt)
    if (nextCycle !== cycle || goal < tick) {
      tick = 0; serial = 0; births = 0; trails = []; cycle = nextCycle
    }
    mesh.matrixWorld.decompose(origin, originQuat, originScale)
    for (; tick < goal; ) {
      const time = ++tick * dt
      if (parent && parent.start < time && time <= parent.end) {
        births += (parent.rate + parent.rateVariation * random01(tick, 8)) * dt
        while (births >= 1) {
          births--
          trails.push(trailAt(p, serial++, time))
        }
      } else if (!parent && trails.length === 0 && p.start < time && time <= p.end) {
        trails.push(trailAt(p, serial++, time))
      }
      trails = trails.filter(trail => {
        const age = time - trail.born
        if (parent && !trail.completed && age > 0 && age < trail.limit) {
          trail.completed = advanceParent(trail, parent, time, age, scratch)
        }
        if (!trail.completed && age < trail.limit && time <= p.end) {
          head.copy(trail.position).applyQuaternion(originQuat).add(origin)
          const previous = trail.points.at(-1)
          if (!previous || head.distanceToSquared(previous.position) > p.step * p.step) {
            trail.points.push({ position: head.clone(), at: time,
              speed: nodeVelocity.lengthSq() > 0 ? nodeVelocity.clone().applyQuaternion(originQuat) : undefined })
          }
        } else {
          trail.completed = true
        }
        while (trail.points.length && time - trail.points[0].at >= p.life) trail.points.shift()
        for (const point of trail.points) if (point.speed) point.position.addScaledVector(point.speed, dt)
        return !trail.completed || trail.points.length > 0
      })
    }
    if (p.lod) {
      const distance = scratch.setFromMatrixPosition(camera.matrixWorld).distanceTo(origin)
      const first = p.lod.distances.slice(0, 3).findIndex(d => distance < d)
      if (!p.lod.active[first < 0 ? 3 : first]) return
    }
    camera.getWorldDirection(forward)
    let vertex = 0, indices = 0
    for (const trail of trails) {
      const points = trail.points.slice().reverse()
      if (!trail.completed) {
        head.copy(trail.position).applyQuaternion(originQuat).add(origin)
        if (points.length && !points[0].position.equals(head)) points.unshift({ position: head, at: now })
      }
      if (points.length < 2 || (vertex + points.length * 2) > position.count) continue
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
        if (i > 0) {
          const a = start + (i - 1) * 2
          index.array.set([a, a + 3, a + 1, a, a + 2, a + 3], indices)
          indices += 6
        }
      }
    }
    position.needsUpdate = uv.needsUpdate = color.needsUpdate = index.needsUpdate = true
    geometry.setDrawRange(0, indices)
  }
  return mesh
}

export async function buildAttachmentParticleStripes({ scene, parser }: { scene: THREE.Object3D; parser?: GLTF['parser'] }) {
  const group = new THREE.Group()
  group.name = 'AttachmentParticleStripes'
  const materials: THREE.ShaderMaterial[] = []
  const rows: unknown = scene.userData.attachmentStripes
  if (!parser || !Array.isArray(rows)) return { group, materials }
  const meshes = await Promise.all(rows.filter(isStripe).map(async p => {
    const texture = await parser.getDependency('texture', p.texture).catch(() => null)
    return texture instanceof THREE.Texture ? buildStripe(p, texture) : null
  }))
  for (const mesh of meshes) {
    if (!mesh) continue
    group.add(mesh)
    materials.push(mesh.material)
  }
  return { group, materials }
}
