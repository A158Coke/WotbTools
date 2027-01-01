import * as THREE from 'three'
import { checkDestroyedIdle, checkPaintGradients } from './paint-preview.js'
import { modelJoints } from './preview-joints.js'
import { verifyRestPose } from './attachment-rest.js'
import { checkAlarmSkins, verifyIdlePreview } from './attachment-idle.js'
import { verifySpeedPreview } from './attachment-speed.js'
import { verifySocketWinds, verifyParticleBranches } from './attachment-particle-branches.js'
import { verifyEffectCues, verifyRateBirths, verifyTimedBirths } from './particle-birth-audit.js'
import { makeWindNoiseTexture } from '../../src/scene/particleWindNoise.ts'
import { disposeObject3D } from '../../src/scene/materialDispose.ts'
import { createAppearanceScene } from '../../src/scene/tankViewer/appearanceScene.ts'
import { stripePlan } from '../../src/scene/tankViewer/attachmentStripeContract.ts'
import { comparePixels, measureParticleLayers, verifyPulses } from './particle-submission.js'

function instance(sample) {
  const scene = new THREE.Scene()
  const tank = new THREE.Group()
  const anchor = new THREE.Group()
  anchor.name = sample.part?.anchor ?? ''
  tank.add(anchor)
  scene.add(tank, new THREE.HemisphereLight(0xffffff, 0xffffff, 1))
  const observation = { angle: NaN, hidden: false }
  const host = createAppearanceScene({
    getTurretDeg: () => observation.angle,
    getScene: () => scene, getTank: () => tank, getTankId: () => 1,
    paintAllowed: () => !observation.hidden, garageAllowed: () => !!sample.garage, disposeDetachedModel: disposeObject3D,
  })
  const select = (attachmentSpeedKmh, attachmentIdleChoice) => sample.garage ? host.select({
    tankId: 1, garage: sample.garage, attachment: null, paint: null,
  }) : sample.preset ? host.select({
    tankId: 1, garage: null, attachment: null, paintState: sample.state,
    paint: { key: 'probe', names: {}, kind: [], presets: { 1: { preview: sample.preset } } },
  }) : host.select({
    tankId: 1, garage: null, paint: null, attachmentState: sample.state, attachmentSpeedKmh, attachmentIdleChoice,
    attachmentVariant: sample.part.variantScenes?.indexOf(sample.scene) ?? sample.part.variants?.indexOf(sample.file),
    attachment: { key: 'probe', names: {}, placements: { 1: { parts: sample.assembly ?? [{ ...sample.part, hangarOnly: false }] } } },
  })
  return { scene, host, select, observation }
}

// Compare only indexed vertices in the active draw range. Trailing buffer
// capacity can contain the previous frame and is never submitted to the GPU.
function snapshot(scene) {
  const values = []
  let indices = 0
  scene.traverse(node => {
    if (node.material?.name !== 'AttachmentParticleStripe') return
    const { index, attributes, drawRange } = node.geometry
    values.push(drawRange.count)
    indices += drawRange.count
    for (let i = 0; i < drawRange.count; i++) {
      for (const key of ['position', 'ribbonUv', 'ribbonColor']) {
        const attr = attributes[key]
        const start = index.array[i] * attr.itemSize
        for (let j = 0; j < attr.itemSize; j++) values.push(attr.array[start + j])
      }
    }
  })
  if (!values.every(Number.isFinite)) throw new Error('条带顶点包含非有限数值')
  return { values, indices }
}

async function compareHistory(renderer, sample, reference, camera, label) {
  const other = instance(sample)
  const frame = (view, time) => {
    view.host.show(time)
    view.host.renderScene(renderer, camera)
    return snapshot(view.scene)
  }
  try {
    const result = await other.select()
    if (result.attachment === 'error' || result.paint === 'error') throw new Error('第二个实例加载失败 ' + label)
    other.host.show(0)
    reference.host.show(0)
    const times = []
    for (let tick = 1; tick < 150; tick++) {
      const start = performance.now()
      reference.host.show(tick / 60)
      times.push(performance.now() - start)
    }
    times.sort((a, b) => a - b)
    const expected = frame(reference, 2.5)
    const compare = ({ values }) => {
      if (values.length !== expected.values.length || values.some((v, i) => v !== expected.values[i])) {
        throw new Error('跳转后条带顶点不一致 ' + label)
      }
    }
    compare(frame(other, 2.5))
    other.host.show(3.75)
    compare(frame(other, 2.5))
    const alternate = camera.clone()
    alternate.position.x += 1
    alternate.updateMatrixWorld()
    other.host.renderScene(renderer, alternate)
    compare(frame(other, 2.5))
    compare(frame(reference, 2.5))
    const seek = []
    for (const at of [0.25, 3.25, 1.75, 2.5, 0, 2.5]) {
      const start = performance.now()
      other.host.show(at)
      seek.push(performance.now() - start)
    }
    compare(frame(other, 2.5))
    compare(frame(reference, 2.5))
    return {
      file: sample.file, scene: sample.scene, state: sample.state, indices: expected.indices,
      updateMs: { samples: times.length, median: times[Math.floor(times.length / 2)], p95: times[Math.ceil(times.length * .95) - 1] },
      seekMs: seek, twoInstances: { ...renderer.info.memory },
    }
  } finally {
    other.host.dispose()
  }
}

// Rate layers can produce more than one mesh (one per enabled orientation).
function verifyNested(renderer, view, camera, label) {
  const groups = new Map()
  view.scene.traverse(node => {
    if (!node.userData.nestedRate) return
    const kind = node.userData.parentBurst ? 'burst' : 'path'
    if (!groups.has(kind)) groups.set(kind, [])
    groups.get(kind).push(node)
  })
  return Array.from(groups, ([kind, layers]) => {
    const times = new Map(layers.map(layer => {
      const state = layer.geometry.getAttribute('aState')
      const focus = () => new THREE.Vector3().fromBufferAttribute(layer.geometry.getAttribute('aSpawn'), 0)
        .applyMatrix4(layer.matrixWorld)
      return [layer.material.uniforms.uOffset.value + state.getX(0) + Math.min(.08, state.getY(0) / 2), focus]
    }))
    return { ...comparePixels(renderer, view, camera, label, layers, times), kind, layers: layers.length }
  })
}

function visibilityWindows(mesh, start, end) {
  const switches = []
  for (let node = mesh; node; node = node.parent) {
    if (Array.isArray(node.userData.wotbAttachmentVisibility)) switches.push(node.userData.wotbAttachmentVisibility)
  }
  if (end <= start) return []
  const edges = new Set([start, end])
  for (const keys of switches) for (const [at] of keys) if (at > start && at < end) edges.add(at)
  const ordered = [...edges].sort((a, b) => a - b)
  return ordered.slice(0, -1).flatMap((from, i) => {
    const visible = switches.every(keys => keys.findLast(([t]) => t <= from)?.[1])
    return visible ? [{ from, duration: ordered[i + 1] - from }] : []
  })
}

function socketSamples(mesh, row) {
  const start = Math.max(row.offset, row.offset + (row.parent?.start ?? row.start) - row.prewarm)
  const end = row.offset + row.end - row.prewarm
  const times = []
  for (const { from, duration } of visibilityWindows(mesh, start, end)) {
    if (row.socketHead) {
      // A detached tail can have no interior point between the two fully
      // faded ends, especially near a pause. Cover its whole active window.
      for (let step = 1; step < 8; step++) times.push(from + duration * step / 8)
    } else times.push(from + Math.min(.75, duration / 2))
  }
  return times
}

function verifyPaths(renderer, view, camera, label) {
  const groups = new Map()
  let sockets = 0
  view.scene.traverse(node => {
    if (node.userData.wotbPathStripes === undefined) return
    const { rows, invalid } = stripePlan(node.userData)
    const paths = rows.filter(row => row.parentPath)
    const emitted = node.children.filter(group => group.name === 'AttachmentParticleStripes').flatMap(group => group.children)
    const meshes = emitted.filter(mesh => mesh.userData.parentPath)
    const attached = emitted.filter(mesh => mesh.userData.socketStripe)
    const jointRows = rows.filter(row => row.socketHead || row.parent?.cone !== undefined)
    if (invalid || paths.length !== meshes.length || attached.length !== jointRows.length) {
      throw new Error('父轨迹层未完整构建 ' + label)
    }
    sockets += attached.length
    function observe(row, mesh, kind) {
      const key = kind + ':' + row.blend
      const group = groups.get(key) ?? { kind, blend: row.blend, layers: [], times: new Map() }
      groups.set(key, group)
      group.layers.push(mesh)
      if (!row.parentPath) {
        for (const at of socketSamples(mesh, row)) {
          group.times.set(at, () => new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld))
        }
        return
      }
      const tick = Math.floor(row.parentPath.length / 3)
      group.times.set(row.offset + tick / 60, () => {
        const q = new THREE.Quaternion()
        const origin = new THREE.Vector3()
        mesh.matrixWorld.decompose(origin, q, new THREE.Vector3())
        return new THREE.Vector3(...row.parentPath[tick]).applyQuaternion(q).add(origin)
      })
    }
    paths.forEach((row, i) => observe(row, meshes[i], row.flight ? 'flight' : row.opacityDuration ? 'drift' : 'path'))
    jointRows.forEach((row, i) => observe(row, attached[i], row.socketHead ? 'head' : 'socket'))
  })
  const paths = Array.from(groups.values(), ({ kind, blend, layers, times }) => ({
    ...comparePixels(renderer, view, camera, label, layers, times, { jointHead: kind === 'head' }), kind, blend, layers: layers.length,
  }))
  return { paths, sockets }
}

function verifySwitches(host, model, label) {
  const tracks = []
  const times = new Set()
  model.traverse(node => {
    const frames = node.userData.wotbAttachmentVisibility
    if (!Array.isArray(frames)) return
    tracks.push({ node, frames })
    for (const [at] of frames) {
      if (at > 0) times.add(at)
    }
  })
  if (!times.size) return undefined
  function check(time, reference = time) {
    host.show(time)
    for (const { node, frames } of tracks) {
      const cue = frames.findLast(([at]) => at <= reference)
      if (node.visible !== (cue?.[1] ?? false)) throw new Error('状态分支时间不一致 ' + label)
    }
  }
  for (const t of times) {
    const before = Math.max(0, t - 0.001)
    check(before)
    check(t)
    check(t + 0.001)
    check(before)
  }
  const period = model.userData.wotbAttachmentRelayPeriod
  if (period) {
    // Repeat the second pass at two later cycles, then rewind through it.
    for (const cycle of [2, 4, 1]) {
      for (const at of times) {
        if (at < period) continue
        for (const delta of [-.001, 0, .001]) check(at + (cycle - 1) * period + delta, at + delta)
      }
    }
  }
  check(0)
  return { label, tracks: tracks.length, transitions: times.size }
}

function fadeBases(scene) {
  const bases = new Map()
  scene.traverse(node => {
    if (node.userData.wotbMaterialFade) bases.set(node, node.material.opacity)
  })
  return bases
}

function expectedOpacity(cues, original, t) {
  let alpha = original
  for (const kind of [13, 14]) {
    const cue = cues.findLast(([at, id]) => id === kind && at <= t)
    if (!cue || t > cue[0] + cue[2] + cue[3] + cue[4]) continue
    const progress = THREE.MathUtils.clamp((t - cue[0] - cue[2]) / cue[3], 0, 1)
    alpha *= kind === 13 ? progress : 1 - progress
  }
  return alpha
}

function verifyFades(renderer, view, camera, bases, label) {
  if (!bases.size) return undefined
  const times = new Map()
  const checks = new Set()
  for (const [node] of bases) {
    for (const [at, , delay, duration, hold] of node.userData.wotbMaterialFade.cues) {
      const start = at + delay, middle = start + duration / 2
      for (const t of [at, start, middle, start + duration, start + duration + hold + .001]) checks.add(t)
      times.set(middle, () => new THREE.Box3().setFromObject(node, true).getCenter(new THREE.Vector3()))
    }
  }
  // Evaluate the raw event list independently of the viewer's cursor. A
  // retrigger can coincide with the end of a previous fade or overlap it.
  const sequence = [...checks].sort((a, b) => a - b)
  for (const t of [...sequence, ...sequence.toReversed()]) {
    view.host.show(t)
    for (const [node, original] of bases) {
      const alpha = expectedOpacity(node.userData.wotbMaterialFade.cues, original, t)
      if (!(Math.abs(node.material.opacity - alpha) < 1e-5)) throw new Error('透明度时间线不一致 ' + label + ' @ ' + t)
    }
  }
  const check = comparePixels(renderer, view, camera, label, [...bases.keys()], times)
  if (!check.samples || check.changed !== check.samples) throw new Error('渐变批次缺少可见绘制 ' + label + ' ' + JSON.stringify(check))
  view.host.show(0)
  return { ...check, batches: bases.size, checks: sequence.length * 2 }
}

function verifyGarage(renderer, view, camera, model, sample) {
  const { host, scene } = view
  const { id, anchor } = sample.garage
  if (model.userData.garageId !== id) throw new Error('车库身份不符 ' + id)
  const origin = new THREE.Vector3().fromArray(anchor.translation).applyMatrix4(model.matrixWorld)
  if (origin.length() > 1e-5) throw new Error('车辆出生点未对齐 ' + id)
  const moving = []
  model.traverse(node => {
    if (node.isMesh && node.userData.mapMotion) moving.push(node)
  })
  const drawn = new Set()
  for (const mesh of moving) mesh.onAfterRender = (_, pass) => {
    if (!pass.overrideMaterial) drawn.add(mesh)
  }
  let checks = 0
  for (const { at, poses } of [...sample.frames, ...sample.frames.toReversed()]) {
    host.show(at)
    for (const [name, prop, expected] of poses) {
      const actual = model.getObjectByName(name)?.[prop]?.toArray()
      const close = sign => expected.every((x, i) => Math.abs(sign * actual[i] - x) <= 2e-5 * Math.max(1, Math.abs(x)))
      if (!actual || !(close(1) || (prop === 'quaternion' && close(-1)))) {
        throw new Error(`车库关节姿态不符 ${id}/${name}.${prop} @ ${at} ${actual} / ${expected}`)
      }
      checks++
    }
  }
  const gl = renderer.getContext()
  function pixels(t) {
    host.show(t)
    host.renderScene(renderer, camera)
    const data = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4)
    gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, data)
    return data
  }
  camera.position.set(4, 2, 4)
  camera.lookAt(0, 1, 0)
  const first = pixels(1.5)
  const later = pixels(7.25)
  camera.position.x *= -1
  host.renderScene(renderer, camera)
  camera.position.x *= -1
  const repeat = pixels(1.5)
  if (first.some((v, i) => v !== repeat[i])) throw new Error('车库倒带像素不一致 ' + id)
  return { id, checks, moving: moving.length, submitted: drawn.size, changed: first.some((v, i) => v !== later[i]) }
}

async function verifyMotionPoses(view, model, sample, label) {
  const poses = sample.motionPoses
  if (!poses?.length) return
  const turretSamples = poses.filter(p => p.turretDeg !== undefined).length * 2
  const other = sample.preset && turretSamples ? instance(sample) : null
  try {
    const masked = other && mountedModel(sample, other.scene, await other.select(), label).model
    const checks = comparePoses(view, model, poses, label, other, masked)
    return { label, ...checks, samples: poses.length * 2, turretSamples }
  } finally {
    other?.host.dispose()
  }
}

function comparePoses({ host, observation, scene }, model, poses, label, other, masked) {
  const joints = modelJoints(model)
  let alarmSkins = 0
  const alternate = masked && modelJoints(masked)
  let checks = 0, revealChecks = 0
  for (const { at, expected, turretDeg } of [...poses, ...poses.toReversed()]) {
    observation.angle = turretDeg ?? NaN
    host.show(at)
    alarmSkins += checkAlarmSkins(model, scene, at, label)
    // Hide the second instance across the zero-angle alarms, then check
    // the first visible pose against the uninterrupted instance.
    const revealed = other?.observation.hidden && turretDeg !== 0
    if (other) {
      other.observation.angle = observation.angle
      other.observation.hidden = turretDeg === 0
      other.host.show(at)
      if (masked.visible === other.observation.hidden) throw new Error('涂装显隐未生效 ' + label)
    }
    for (const [name, property, value] of expected) {
      const actual = joints.get(name)?.[property].toArray()
      const near = sign => actual?.every((v, i) => Math.abs(sign * v - value[i]) <= 2e-5 * Math.max(1, Math.abs(v)))
      if (!near(1) && (property !== 'quaternion' || !near(-1))) {
        throw new Error('动画重入姿态不符 ' + JSON.stringify({ label, at, name, property, actual, value }))
      }
      if (revealed) {
        const resumed = alternate.get(name)?.[property].toArray()
        if (!resumed?.every((x, i) => x === actual[i])) throw new Error('重显后关节姿态不一致 ' + label)
        revealChecks++
      }
      checks++
    }
  }
  host.show(0)
  return { checks, revealChecks, ...(alarmSkins ? { alarmSkins } : {}) }
}

function mountedModel(sample, scene, result, label) {
  const layer = scene.children[2]
  const single = sample.preset || sample.garage
  const model = single || sample.assembly ? layer : layer?.children[0]?.children[0]
  const status = sample.garage ? result.garage : sample.preset ? result.paint : result.attachment
  if (status === 'error' || !model || scene.children.length !== 3 || (!single && layer.children.length !== (sample.assembly?.length ?? 1))) {
    throw new Error('挂载失败或出现多个挂件 ' + label)
  }
  if (!single && !sample.assembly && JSON.stringify(model.userData.wotbPreviewAnimations) !== JSON.stringify(sample.clips)) {
    throw new Error('动画归属不一致 ' + label)
  }
  return { model, status }
}

async function renderPart(renderer, sample) {
  const view = instance(sample)
  const { host, scene } = view
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 150)
  const { file, state } = sample
  const label = file + '#' + (sample.scene ?? 'default')
  try {
    const result = await view.select()
    const bases = fadeBases(scene)
    host.show(0)
    scene.updateMatrixWorld(true)
    const { model, status } = mountedModel(sample, scene, result, label)
    const bounds = new THREE.Box3().setFromObject(model)
    const center = bounds.getCenter(new THREE.Vector3())
    const span = Math.max(0.5, bounds.getSize(new THREE.Vector3()).length())
    camera.position.copy(center).addScaledVector(new THREE.Vector3(1, 0.5, 1), span * 1.3)
    camera.lookAt(center)
    // Raw mesh particles can be much larger than their shader-scaled
    // poses. Cover the same bounds used for framing, including the back
    // of the enclosing sphere, before checking first-pass submissions.
    const far = Math.max(camera.far, camera.position.distanceTo(center) + span / 2)
    camera.far = host.garageFarPlane(camera, far) * 1.01
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    const { rates, sprites, meshes, pulses, timelines, timedSprites, effects, droppedCurves, curvedRates, socketWinds } = measureParticleLayers(model)
    host.renderScene(renderer, camera)
    const firstFrame = { rates: { ...rates }, sprites: { ...sprites }, meshes: { ...meshes } }
    const draws = renderer.info.render.calls
    const gradients = sample.preset && checkPaintGradients(renderer, view, model, camera, label)
    const destroyedIdle = checkDestroyedIdle(renderer, view, model, camera, sample, label, status)
    const garage = sample.garage ? verifyGarage(renderer, view, camera, model, sample) : undefined
    const restPreview = verifyRestPose(renderer, view, model, sample, camera, label, status)
    const motionPoses = await verifyMotionPoses(view, model, sample, label)
    const branches = verifyParticleBranches(renderer, view, camera, label, model)
    const socketBursts = verifySocketWinds(renderer, view, camera, label, socketWinds)
    const effectCues = verifyEffectCues(view, label, effects)
    const pulseReads = verifyPulses(renderer, view, camera, label, pulses)
    const meshBirths = verifyTimedBirths(renderer, view, camera, label, timelines)
    const spriteBirths = verifyTimedBirths(renderer, view, camera, label, timedSprites)
    const rateBirths = verifyRateBirths(renderer, view, camera, label, curvedRates)
    const fades = verifyFades(renderer, view, camera, bases, label)
    const switches = verifySwitches(host, model, label)
    const nested = rates.nested ? verifyNested(renderer, view, camera, label) : undefined
    const { paths, sockets } = verifyPaths(renderer, view, camera, label)
    let history
    if (snapshot(scene).values.length) {
      // Keep the first-frame framing above. A close view can disable the
      // entire ribbon LOD, so exercise history from a separate mid-range view.
      camera.position.copy(center).add(new THREE.Vector3(4, 2, 4))
      camera.lookAt(center)
      camera.updateMatrixWorld()
      history = await compareHistory(renderer, sample, view, camera, label)
    }
    const speedPreview = await verifySpeedPreview(sample, model, view, renderer, camera, label)
    const idlePreview = await verifyIdlePreview(sample, view, label)
    if (renderer.getContext().getError() !== 0) throw new Error('WebGL 错误 ' + label)
    return { file, state, scene: sample.scene, speedPreview, idlePreview, restPreview, gradients, destroyedIdle, partial: status === 'unsupported',
      draws, fades, history, nested, paths, sockets, switches, branches, socketBursts, droppedCurves, ...firstFrame, pulseReads, meshBirths, spriteBirths, rateBirths, motionPoses, effectCues, garage }
  } finally {
    host.dispose()
    if (scene.children.length !== 2) throw new Error('卸载后仍有残留 ' + label)
  }
}

export async function renderPreviews(samples) {
  const renderer = new THREE.WebGLRenderer({ antialias: false })
  renderer.setSize(128, 128)
  const results = []
  const wind = makeWindNoiseTexture()
  let windDisposals = 0
  const disposed = () => { windDisposals++ }
  wind.addEventListener('dispose', disposed)
  try {
    // The shared wind table belongs to the renderer lifetime, not to any GLB.
    renderer.initTexture(wind)
    // Populate the renderer's shared DFG lookup texture before measuring
    // per-model allocations. The probe mesh itself owns no retained resources.
    const warmup = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 3
    renderer.render(new THREE.Scene().add(warmup), camera)
    disposeObject3D(warmup)
    for (const sample of samples) {
      const { textures, geometries } = renderer.info.memory
      results.push(await renderPart(renderer, sample))
      if (windDisposals) throw new Error('卸载模型误释放共享风场纹理 ' + sample.file)
      const memory = renderer.info.memory
      if (textures !== memory.textures || geometries !== memory.geometries) {
        throw new Error(`卸载后资源计数未恢复 ${sample.file} 纹理 ${textures}→${memory.textures} 几何 ${geometries}→${memory.geometries}`)
      }
    }
    return results
  } finally {
    wind.removeEventListener('dispose', disposed)
    renderer.dispose()
    renderer.forceContextLoss()
  }
}
