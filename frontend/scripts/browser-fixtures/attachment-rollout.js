import * as THREE from 'three'
import { disposeObject3D } from '../../src/scene/materialDispose.ts'
import { createAppearanceScene } from '../../src/scene/tankViewer/appearanceScene.ts'
import { stripePlan } from '../../src/scene/tankViewer/attachmentStripeContract.ts'
import { nestedRateCounts } from '../../src/scene/playback/ambientParticleSchema.ts'

function instance(sample) {
  const scene = new THREE.Scene()
  const tank = new THREE.Group()
  const anchor = new THREE.Group()
  anchor.name = sample.part.anchor ?? ''
  tank.add(anchor)
  scene.add(tank, new THREE.HemisphereLight(0xffffff, 0xffffff, 1))
  const host = createAppearanceScene({
    getScene: () => scene, getTank: () => tank, getTankId: () => 1,
    paintAllowed: () => true, garageAllowed: () => false, disposeDetachedModel: root => disposeObject3D(root),
  })
  const select = () => host.select({
    tankId: 1, garage: null, paint: null, attachmentState: sample.state,
    attachmentVariant: sample.part.variantScenes?.indexOf(sample.scene) ?? sample.part.variants?.indexOf(sample.file),
    attachment: { key: 'probe', names: {}, placements: { 1: { parts: [{ ...sample.part, hangarOnly: false }] } } },
  })
  return { scene, host, select }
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
    if (result.attachment === 'error') throw new Error('第二个实例加载失败 ' + label)
    other.host.show(0)
    for (let tick = 1; tick < 150; tick++) reference.host.show(tick / 60)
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
    return { file: sample.file, scene: sample.scene, state: sample.state, indices: expected.indices }
  } finally {
    other.host.dispose()
  }
}

// Rate layers can produce more than one mesh (one per enabled orientation).
// Submission measures the first color pass, not non-transparent pixel coverage.
function hidden(mesh) {
  for (let parent = mesh; parent; parent = parent.parent) if (!parent.visible) return true
  return false
}

function observeRateMesh(mesh, counts) {
  counts.built++
  if (mesh.userData.nestedRate) {
    counts.nested++
    counts.children += mesh.geometry.instanceCount
  }
  if (hidden(mesh)) counts.hidden++
  mesh.onAfterRender = (_renderer, scene) => {
    if (!scene.overrideMaterial) counts.submitted++
  }
}

function measureRateLayers(model) {
  const counts = { expected: 0, built: 0, hidden: 0, submitted: 0, nested: 0, children: 0, invalid: 0 }
  model.traverse(node => {
    const { ambientParticles, wotbNestedRates } = node.userData
    if (!ambientParticles && wotbNestedRates === undefined) return
    const nested = nestedRateCounts(wotbNestedRates)
    counts.expected += nested.expected
    counts.invalid += nested.invalid
    for (const row of ambientParticles ?? []) {
      counts.expected += [1, 2, 4, 8].filter(bit => (row.orientation ?? 1) & bit).length
    }
    for (const group of node.children) {
      if (group.name !== 'AmbientParticles') continue
      for (const mesh of group.children) observeRateMesh(mesh, counts)
    }
  })
  return counts
}

// Isolate actual nested draws from simultaneous body animation and other
// particles. Read back a live frame, rewind across the end, then reproduce it.
function comparePixels(renderer, view, camera, label, layers, times) {
  const gl = renderer.getContext()
  function frame(t, enabled) {
    view.host.show(t)
    for (const layer of layers) layer.visible = enabled
    view.host.renderScene(renderer, camera)
    const buffer = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4)
    gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, buffer)
    return buffer
  }
  let changed = 0
  for (const [time, focus] of times) {
    view.host.show(time)
    view.scene.updateMatrixWorld(true)
    const point = focus()
    camera.position.copy(point).add(new THREE.Vector3(0.6, 0.4, 1.2))
    camera.lookAt(point)
    camera.updateMatrixWorld()
    const without = frame(time, false)
    const live = frame(time, true)
    frame(time + 10, true)
    const replay = frame(time, true)
    if (live.some((v, i) => v !== replay[i])) throw new Error('嵌套粒子倒带后像素不一致 ' + label)
    if (live.some((v, i) => v !== without[i])) changed++
  }
  return { label, samples: times.size, changed }
}

function verifyNested(renderer, view, camera, label) {
  const layers = []
  view.scene.traverse(node => { if (node.userData.nestedRate) layers.push(node) })
  const times = new Map(layers.map(layer => {
    const birth = layer.geometry.getAttribute('aState').getX(0)
    const focus = () => new THREE.Vector3().fromBufferAttribute(layer.geometry.getAttribute('aSpawn'), 0)
      .applyMatrix4(layer.matrixWorld)
    return [layer.material.uniforms.uOffset.value + birth + 0.08, focus]
  }))
  return comparePixels(renderer, view, camera, label, layers, times)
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
    const attached = emitted.filter(mesh => mesh.userData.socketStripe).length
    if (invalid || paths.length !== meshes.length || attached !== rows.filter(row => row.parent?.cone !== undefined).length) {
      throw new Error('父轨迹层未完整构建 ' + label)
    }
    sockets += attached
    paths.forEach((row, i) => {
      const mesh = meshes[i]
      const group = groups.get(row.blend) ?? { layers: [], times: new Map() }
      group.layers.push(mesh)
      const tick = Math.floor(row.parentPath.length / 3)
      group.times.set(row.offset + tick / 60, () => {
        const q = new THREE.Quaternion()
        const origin = new THREE.Vector3()
        mesh.matrixWorld.decompose(origin, q, new THREE.Vector3())
        return new THREE.Vector3(...row.parentPath[tick]).applyQuaternion(q).add(origin)
      })
      groups.set(row.blend, group)
    })
  })
  const paths = Array.from(groups, ([blend, { layers, times }]) => ({
    ...comparePixels(renderer, view, camera, label, layers, times), blend, layers: layers.length,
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
  function check(time) {
    host.show(time)
    for (const { node, frames } of tracks) {
      const cue = frames.findLast(([at]) => at <= time)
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
  check(0)
  return { label, tracks: tracks.length, transitions: times.size }
}

async function renderPart(renderer, sample) {
  const view = instance(sample)
  const { host, scene } = view
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 150)
  const { file, state, clips } = sample
  const label = file + '#' + (sample.scene ?? 'default')
  try {
    const result = await view.select()
    host.show(0)
    scene.updateMatrixWorld(true)
    const layer = scene.children[2]
    const model = layer?.children[0]?.children[0]
    if (result.attachment === 'error' || !model || scene.children.length !== 3 || layer.children.length !== 1) {
      throw new Error('挂载失败或出现多个挂件 ' + label)
    }
    if (JSON.stringify(model.userData.wotbPreviewAnimations) !== JSON.stringify(clips)) {
      throw new Error('动画归属不一致 ' + label)
    }
    const bounds = new THREE.Box3().setFromObject(model)
    const center = bounds.getCenter(new THREE.Vector3())
    const span = Math.max(0.5, bounds.getSize(new THREE.Vector3()).length())
    camera.position.copy(center).addScaledVector(new THREE.Vector3(1, 0.5, 1), span * 1.3)
    camera.lookAt(center)
    camera.updateMatrixWorld()
    const rates = measureRateLayers(model)
    host.renderScene(renderer, camera)
    const firstFrame = { ...rates }
    const draws = renderer.info.render.calls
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
    if (renderer.getContext().getError() !== 0) throw new Error('WebGL 错误 ' + label)
    return { file, state, scene: sample.scene, partial: result.attachment === 'unsupported',
      draws, history, nested, paths, sockets, switches, rates: firstFrame }
  } finally {
    host.dispose()
    if (scene.children.length !== 2) throw new Error('卸载后仍有残留 ' + label)
  }
}

export async function renderPreviews(samples) {
  const renderer = new THREE.WebGLRenderer({ antialias: false })
  renderer.setSize(128, 128)
  const results = []
  try {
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
      if (textures !== renderer.info.memory.textures || geometries !== renderer.info.memory.geometries) {
        throw new Error('卸载后纹理或几何体计数未恢复 ' + sample.file)
      }
    }
    return results
  } finally {
    renderer.dispose()
    renderer.forceContextLoss()
  }
}
