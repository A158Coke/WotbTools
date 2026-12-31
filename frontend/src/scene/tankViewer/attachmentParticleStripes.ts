import * as THREE from 'three'
import { completedCycles, completedTicks, particleHz, ticksUntil } from '../playback/particleTicks.js'
import { registerTextureDependency } from '../materialDispose.js'
import { applyParticleWind } from '../particleWindNoise.js'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { curveValue } from '../playback/attachmentAlphaCurve.js'
import { stripePlan, makeMaterial, type Stripe, type Parent } from './attachmentStripeContract.js'

const finite = Number.isFinite
const { clamp } = THREE.MathUtils
const dt = 1 / particleHz
const randomTableSize = 1024
// DAVA world coordinates (x, y, z) map to Three (x, z, -y) independently
// of the tank, turret and attachment transforms.
const davaWorldToThree = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2)
const f32 = Math.fround
const nativeColor = (v: number) => Math.trunc(f32(f32(clamp(v, 0, 1)) * 255)) / 255

export function stripeAtlasUv(rect: [number, number, number, number], side: number,
  distance: number, tile: number, scrollU: number, scrollV: number, distanceOffset: number) {
  // Steam 11.22.0 0xf674c3..0xf67547 uses atlas U endpoints directly,
  // with V scroll added a second time whenever the stripe has a longitudinal offset.
  return [rect[0] + rect[2] * side + scrollU,
    distance * tile + scrollV + (Math.abs(distanceOffset) > 1.1920928955078125e-7 ? distanceOffset * tile + scrollV : 0)]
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
  bornTick: number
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

function trailAt(p: Stripe, serial: number, bornTick: number) {
  const parent = p.parent
  const orbit = parent?.cone === undefined
    ? direction(vanDerCorput(serial + 1, 3) * Math.PI * 2, vanDerCorput(serial + 1, 5) * 2 - 1)
    : direction(random01(serial, 8) * Math.PI * 2, Math.cos(random01(serial, 9) * parent.cone))
  if (parent) orbit.applyQuaternion(new THREE.Quaternion().fromArray(parent.basis))
  return {
    bornTick, limit: parent ? parent.life + parent.lifeVariation * random01(serial, 1) : Infinity,
    seed: Math.floor(random01(serial, 3) * 0x100000000),
    tint: p.tint.map(curve => curveValue(curve, random01(serial, 4))),
    distanceOffset: p.randomOffset && p.tile !== 0 ? random01(serial, 5) / p.tile : 0,
    position: orbit.clone().multiplyScalar(parent?.radius ?? 0),
    speed: orbit.multiplyScalar(parent ? parent.power * (parent.speed + parent.speedVariation * random01(serial, 2)) : 0),
    points: [], completed: false,
  } satisfies Trail
}

function advanceParent(trail: Trail, parent: Parent, time: number, age: number, scratch: THREE.Vector3,
  worldToLocal: THREE.Quaternion) {
  const { position, speed } = trail
  position.addScaledVector(speed, dt)
  const phase = age / trail.limit
  const layerTime = time - parent.start
  for (const f of parent.forces) {
    if (f.window && (time < f.window[0] || time > f.window[1])) continue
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
      if (f.world) wind.applyQuaternion(worldToLocal)
      applyParticleWind(trail, wind, power[0], curveValue(f.turbulence, t), phase, scratch, f)
    }
  }
  return false
}

type SamplePose = (elapsed: number) => void
type StripeStep = { readOrigin: () => void; integrate: () => void }
type PoseWindow = { start: number; from: number; goal: number; seconds: number; layers: StripeStep[] }

// A pose is shared only within this call, for one skeleton and exactly
// matching tick ranges. Each layer still samples its own world transform.
function simulate(window: PoseWindow, sample: SamplePose, loopStart: number) {
  const { start, from, goal, seconds, layers } = window
  try {
    for (let tick = from + 1; tick <= goal; tick++) {
      sample(loopStart + Math.max(0, start + tick / particleHz))
      for (const layer of layers) layer.integrate()
    }
  } finally {
    sample(loopStart + seconds)
    for (const layer of layers) layer.readOrigin()
  }
}

export function advanceStripes(stripes: ReturnType<typeof buildStripe>[], sample: SamplePose | undefined, loopStart: number) {
  if (!sample || stripes.length < 2) {
    for (const stripe of stripes) stripe.advance(sample, loopStart)
    return
  }
  const windows: PoseWindow[] = []
  for (const stripe of stripes) stripe.advance(sample, loopStart, windows)
  for (const window of windows) simulate(window, sample, loopStart)
}

function buildStripe(p: Stripe, texture: THREE.Texture, noise: THREE.Texture | null) {
  const parent = p.parent
  const maxTrails = parent ? Math.ceil((parent.rate + parent.rateVariation) * (parent.life + parent.lifeVariation + p.life)) + 2 : 1
  const pointTicks = ticksUntil(p.life)
  const maxPoints = (pointTicks + 3) * (p.basis === 33 ? 2 : 1)
  const geometry = new THREE.BufferGeometry()
  const position = new THREE.BufferAttribute(new Float32Array(maxTrails * maxPoints * 6), 3).setUsage(THREE.DynamicDrawUsage)
  const uv = new THREE.BufferAttribute(new Float32Array(position.array.length), 3).setUsage(THREE.DynamicDrawUsage)
  const color = new THREE.BufferAttribute(new Float32Array(maxTrails * maxPoints * 8), 4).setUsage(THREE.DynamicDrawUsage)
  const index = new THREE.BufferAttribute(new Uint32Array(maxTrails * (maxPoints - 1) * 6), 1).setUsage(THREE.DynamicDrawUsage)
  geometry.setAttribute('position', position).setAttribute('ribbonUv', uv).setAttribute('ribbonColor', color).setIndex(index)
  const material = makeMaterial(p, texture, noise)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = p.name
  if (p.parentPath) mesh.userData.parentPath = true
  if (p.parent?.cone !== undefined || p.socketHead) mesh.userData.socketStripe = true
  mesh.matrixAutoUpdate = false
  mesh.matrix.fromArray(p.matrix)
  mesh.frustumCulled = false
  mesh.userData.attachmentParticleSortOrigin = new THREE.Vector3().setFromMatrixPosition(mesh.matrix)
  let tick = 0, serial = 0, births = 0, cycle = -1
  let trails: Trail[] = []
  const history: Checkpoint[] = []
  const scroll = [0]
  if (p.scrollCurve && p.opacityDuration) {
    for (let i = 1; i <= Math.ceil((p.end + p.life) / dt); i++) {
      scroll.push(scroll[i - 1] + dt * curveValue(p.scrollCurve, Math.min(1, i * dt / p.opacityDuration)))
    }
  }
  let loop = 0
  const scratch = new THREE.Vector3(), along = new THREE.Vector3(), across = new THREE.Vector3(),
    origin = new THREE.Vector3(), head = new THREE.Vector3(), forward = new THREE.Vector3()
  const originQuat = new THREE.Quaternion(), originScale = new THREE.Vector3()
  const worldToLocal = new THREE.Quaternion()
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
        trails.push(trailAt(p, serial++, tick))
      }
    } else if (!parent && trails.length === 0 && p.start < time && time <= p.end) {
      trails.push(trailAt(p, serial++, tick))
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
  function agePoints(points: Point[]) {
    while (points.length && tick - Math.round(points[0].at * particleHz) >= pointTicks) points.shift()
    for (const point of points) if (point.speed) point.position.addScaledVector(point.speed, dt)
  }

  function updateTrail(trail: Trail, time: number) {
    const age = (tick - trail.bornTick) / particleHz
    if (parent && !trail.completed && age > 0 && age < trail.limit) {
      trail.completed = advanceParent(trail, parent, time, age, scratch, worldToLocal)
    }
    if (p.parentPath) trail.position.fromArray(p.parentPath[Math.min(tick, p.parentPath.length - 1)])
    if (age >= trail.limit || time > p.end) trail.completed = true
    if (!trail.completed) sampleHead(trail, time)
    agePoints(trail.points)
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
    if (parent?.cone !== undefined) {
      // Speed is stored in the moving socket's local frame. Convert the
      // world impulse once at the pose of this step, without joint scale.
      worldToLocal.copy(originQuat).invert().multiply(davaWorldToThree)
    }
  }

  function step(time: number) {
    emit(time)
    trails = trails.filter(trail => updateTrail(trail, time))
    // Retain at most six seconds of checkpoints. Dense emitters can always
    // replay from an earlier tick instead of retaining an unbounded copy.
    if (tick % particleHz || trails.reduce((n, t) => n + 1 + t.points.length, 0) > 2048) return
    if (history.length === 6) history.shift()
    history.push(checkpoint(tick, births, serial, trails))
  }

  const layer: StripeStep = {
    readOrigin,
    integrate() {
      readOrigin()
      step(++tick / particleHz)
    },
  }

  function advance(samplePose?: SamplePose, loopStart = 0, windows?: PoseWindow[]) {
    const seconds = material.uniforms.uTime.value
    const originTime = p.offset - p.prewarm
    if (!finite(seconds) || seconds < p.offset || (p.repeatCount && seconds >= originTime + p.duration * p.repeatCount)) {
      reset()
      return
    }
    const nextCycle = completedCycles(seconds, originTime, p.duration)
    const start = originTime + nextCycle * p.duration
    const goal = completedTicks(seconds, start)
    now = seconds - start
    if (nextCycle !== cycle || loop !== loopStart) reset()
    else if (goal < tick) rewind(goal)
    cycle = nextCycle
    loop = loopStart
    // Baked keys are local displacements. Their host can still be animated.
    if (!samplePose || tick === goal) {
      readOrigin()
      while (tick < goal) step(++tick / particleHz)
      return
    }
    const shared = windows?.find(w => w.start === start && w.from === tick && w.goal === goal && w.seconds === seconds)
    if (shared) {
      shared.layers.push(layer)
      return
    }
    const window = { start, from: tick, goal, seconds, layers: [layer] }
    if (windows) windows.push(window)
    else simulate(window, samplePose, loopStart)
  }

  function drawPoints(trail: Trail) {
    const points = trail.points.slice().reverse()
    if (!trail.completed) {
      head.copy(trail.position).applyQuaternion(originQuat).add(origin)
      if (points.length && !points[0].position.equals(head)) points.unshift({ position: head, at: now })
    }
    return points
  }

  function pointOpacity(trail: Trail, point: Point) {
    if (!p.opacity) return p.alpha
    const fraction = p.opacityDuration ? (point.at - trail.bornTick / particleHz) / p.opacityDuration : point.at / p.end
    return curveValue(p.opacity, clamp(fraction, 0, 1))
  }

  let vertex = 0, indices = 0
  function edgeWidth(at: number) {
    const width = p.widthSamples ? p.widthSamples[Math.min(p.widthSamples.length - 1, Math.round(at / dt))] : p.width
    return Math.max(0, width * curveValue(p.widthCurve, clamp((now - at) / p.life, 0, 1)))
  }

  function edgeAlpha(alpha: number, distance: number, length: number) {
    const front = p.fadeFront > 0 ? clamp(distance / p.fadeFront, 0, 1) : 1
    const back = p.fadeBack > 0 ? clamp((length - distance) / p.fadeBack, 0, 1) : 1
    return nativeColor(alpha * front * back)
  }

  function writeTrail(trail: Trail, points: Point[], camera: THREE.Camera, spherical: boolean) {
    const distance = [0]
    for (let i = 1; i < points.length; i++) {
      distance.push(distance[i - 1] + points[i].position.distanceTo(points[i - 1].position))
    }
    const length = distance[distance.length - 1]
    const start = vertex
    const age = now - trail.bornTick / particleHz
    const vScroll = p.scrollCurve ? scroll[Math.min(scroll.length - 1, tick)] : age * p.scrollV
    for (const [i, point] of points.entries()) {
      if (spherical) {
        along.subVectors(points[Math.max(0, i - 1)].position, points[Math.min(points.length - 1, i + 1)].position)
        across.crossVectors(forward, along).normalize()
      } else {
        across.setFromMatrixColumn(camera.matrixWorld, 0)
      }
      const phase = clamp((now - point.at) / p.life, 0, 1)
      const width = edgeWidth(point.at)
      const rgba = p.color.map((curve, j) => curveValue(curve, phase) * trail.tint[j])
      const alpha = edgeAlpha(rgba[3] * pointOpacity(trail, point), distance[i], length)
      for (const side of [0, 1]) {
        scratch.copy(point.position).addScaledVector(across, (0.5 - side) * width)
        position.setXYZ(vertex, scratch.x, scratch.y, scratch.z)
        const q = p.perspective ? width : 1
        const [u, v] = stripeAtlasUv(p.rect, side, distance[i], p.tile, age * p.scrollU, vScroll, trail.distanceOffset)
        uv.setXYZ(vertex, u * q, v * q, q)
        color.setXYZW(vertex++, nativeColor(rgba[0]), nativeColor(rgba[1]), nativeColor(rgba[2]), alpha)
      }
    }
    for (let a = start; a + 3 < vertex; a += 2) {
      index.array.set([a, a + 3, a + 1, a, a + 2, a + 3], indices)
      indices += 6
    }
  }

  function inRange(camera: THREE.Camera) {
    if (!p.lod) return true
    const distance = scratch.setFromMatrixPosition(camera.matrixWorld).distanceTo(origin)
    const first = p.lod.distances.slice(0, 3).findIndex(d => distance < d)
    return p.lod.active[first < 0 ? 3 : first]
  }

  // Set drawRange before Three builds the render list and uploads attributes.
  function prepare(camera: THREE.Camera) {
    geometry.setDrawRange(0, 0)
    if (!trails.length) return
    // getWorldDirection also refreshes matrixWorld for a moved camera.
    camera.getWorldDirection(forward)
    if (!inRange(camera)) return
    vertex = indices = 0
    for (const trail of trails) {
      const points = drawPoints(trail)
      if (points.length < 2 || vertex + points.length * (p.basis === 33 ? 4 : 2) > position.count) continue
      if (p.basis & 1) writeTrail(trail, points, camera, false)
      if (p.basis & 32) writeTrail(trail, points, camera, true)
    }
    position.needsUpdate = uv.needsUpdate = color.needsUpdate = index.needsUpdate = true
    geometry.setDrawRange(0, indices)
  }
  return { mesh, advance, prepare, reset }
}

export async function buildAttachmentParticleStripes({ scene, parser }: {
  scene: THREE.Object3D; parser?: GLTF['parser']
}) {
  const group = new THREE.Group()
  group.name = 'AttachmentParticleStripes'
  const materials: THREE.ShaderMaterial[] = []
  const { rows, invalid } = stripePlan(scene.userData)
  const stripes: ReturnType<typeof buildStripe>[] = []
  if (parser && rows.length) {
    const built = await Promise.all(rows.map(async p => {
      const texture = await parser.getDependency('texture', p.texture).catch(() => null)
      if (texture instanceof THREE.Texture) registerTextureDependency(scene, texture)
      const noise = p.noise ? await parser.getDependency('texture', p.noise.texture).catch(() => null) : null
      if (noise instanceof THREE.Texture) registerTextureDependency(scene, noise)
      if (!(texture instanceof THREE.Texture) || (p.noise && !(noise instanceof THREE.Texture))) return null
      return buildStripe(p, texture, noise)
    }))
    for (const stripe of built) {
      if (!stripe) continue
      group.add(stripe.mesh)
      materials.push(stripe.mesh.material)
      stripes.push(stripe)
    }
  }
  return { group, materials, stripes, partial: invalid > 0 || rows.length !== stripes.length }
}
