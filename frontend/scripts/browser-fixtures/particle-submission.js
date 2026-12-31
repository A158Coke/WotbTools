import * as THREE from 'three'
import { detachedMeshSlots } from '../../src/scene/tankViewer/detachedMeshMotion.ts'
import { nestedRateCounts } from '../../src/scene/playback/ambientParticleSchema.ts'

// Submission measures the first color pass, not non-transparent pixel coverage.
function hidden(mesh) {
  for (let parent = mesh; parent; parent = parent.parent) if (!parent.visible) return true
  return false
}

function observeMesh(mesh, counts) {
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

function slotCount(row) {
  if (row.lifeVariation === undefined) return 1
  const window = Math.min(row.duration, row.end) - row.start
  return Math.ceil(row.rate * Math.min(window, row.life + row.lifeVariation))
}

function specialSlot(mesh) {
  const { MESH_DETACHED_BURST, MESH_SPARSE, MESH_TIMELINE } = mesh.material.defines
  if ((MESH_DETACHED_BURST === 1 || MESH_SPARSE === 1) && MESH_TIMELINE !== 1) {
    throw new Error('网格粒子槽位缺失材质时间轴')
  }
  if (MESH_DETACHED_BURST === 1 && MESH_SPARSE === 1) throw new Error('网格粒子槽位同时绑定两种时钟')
  return MESH_SPARSE === 1 ? 'sparse' : MESH_DETACHED_BURST === 1 ? 'detached' : null
}

function timedPlanes(group, meshLayer, entries, timed) {
  const bound = group.children.filter(mesh => meshLayer
    ? mesh.material.defines.MESH_TIMELINE && !specialSlot(mesh) : mesh.material.defines.SPRITE_TIMELINE)
  const timedRows = entries.filter(row => (meshLayer ? row.motion : row.follow)?.schema === 2)
  if (bound.length !== timedRows.length) throw new Error('粒子时间轴绑定数量不符')
  for (const [i, mesh] of bound.entries()) if (!hidden(mesh)) timed.push([mesh, timedRows[i]])
}

function rateOrientations(ambientParticles, matches) {
  const orientations = []
  for (const row of ambientParticles ?? []) {
    if (!matches(row)) continue
    const count = [1, 2, 4, 8].filter(bit => (row.orientation ?? 1) & bit).length
    for (let i = 0; i < count; i++) orientations.push(row)
  }
  return orientations
}

export function measureParticleLayers(model, map) {
  const sprites = { expected: 0, built: 0, hidden: 0, submitted: 0 }
  const meshes = { ...sprites }
  const pulses = [], curvedRates = [], socketWinds = []
  const timelines = [], timedSprites = [], effects = [], droppedCurves = []
  const counts = { expected: 0, built: 0, hidden: 0, submitted: 0, nested: 0, children: 0, invalid: 0 }
  const matches = map?.matches ?? (() => true)
  function observePlanes(group, totals, entries, timed) {
    const meshLayer = totals === meshes
    timedPlanes(group, meshLayer, entries, timed)
    let entryIndex = 0, nextSlot = 0
    for (const [index, mesh] of group.children.entries()) {
      observeMesh(mesh, totals)
      const dropped = mesh.material.userData.curveBudgetDropped
      if (dropped?.length) droppedCurves.push({ group: group.parent?.name, index, fields: dropped })
      if (meshLayer && specialSlot(mesh)) continue
      if (mesh.material.defines.SINGLE_LOOP && !hidden(mesh)) pulses.push(mesh)
      if (index === nextSlot && entryIndex < entries.length) {
        nextSlot += meshLayer ? slotCount(entries[entryIndex]) : 1
        entryIndex++
      }
      const cues = entries[entryIndex - 1]?.effectCues
      if (cues) effects.push([mesh, cues.keys])
    }
  }
  function collectMeshLayers(groups, node) {
    const { ambientMeshParticles, wotbDetachedMeshes, wotbSparseMeshes } = node.userData
    const ambientSprites = node.userData.wotbGradientSprites
      ? [...(node.userData.ambientSprites ?? []), ...node.userData.wotbGradientSprites.layers]
      : node.userData.ambientSprites
    if (!ambientSprites && !ambientMeshParticles && !wotbDetachedMeshes && !wotbSparseMeshes) return
    if (wotbSparseMeshes && !node.isBone) throw new Error('稀疏网格粒子缺少骨骼挂点')
    sprites.expected += ambientSprites?.filter(matches).length ?? 0
    const rows = (ambientMeshParticles ?? []).filter(matches)
    const ordinary = rows.reduce((n, row) => n + slotCount(row), 0)
    const detached = (wotbDetachedMeshes?.layers ?? []).reduce((n, row) => n + detachedMeshSlots(row), 0)
    const sparse = wotbSparseMeshes?.layers.length ?? 0
    meshes.expected += ordinary + detached + sparse
    // A detached row may reserve multiple slots. Each sparse row owns one.
    // An extra legacy mesh must not hide a missing slot of either kind.
    const slots = groups.filter(group => group.name === 'AttachmentMeshParticles').flatMap(group => group.children)
    const expected = i => i < ordinary ? null : i < ordinary + detached ? 'detached' : 'sparse'
    if ((detached || sparse || slots.some(specialSlot)) && (slots.length !== ordinary + detached + sparse
      || slots.some((mesh, index) => specialSlot(mesh) !== expected(index)))) {
      throw new Error('挂件网格粒子槽位的类型、数量或顺序不符')
    }
    for (const group of groups) {
      if (group.name === 'AmbientSprites') observePlanes(group, sprites, (ambientSprites ?? []).filter(matches), timedSprites)
      if (group.name === 'AttachmentMeshParticles') {
        observePlanes(group, meshes, rows, timelines)
      }
    }
  }
  function collect(node) {
    const { ambientParticles, wotbNestedRates, wotbDetachedRates } = node.userData
    const groups = (map?.root ?? node).children
    collectMeshLayers(groups, node)
    const jointRows = node.userData.wotbJointBursts?.layers ?? []
    const bursts = groups.filter(group => group.name === 'JointBursts').flatMap(group => group.children)
    if (bursts.length !== jointRows.length || bursts.some(m => !m.material.defines.JOINT_BURST)) {
      throw new Error('挂点发射层数量或类型不匹配')
    }
    counts.expected += jointRows.length
    for (const mesh of bursts) observeMesh(mesh, counts)
    if (!ambientParticles && wotbNestedRates === undefined && wotbDetachedRates === undefined) return
    const nested = nestedRateCounts(wotbNestedRates)
    counts.expected += nested.expected
    counts.invalid += nested.invalid
    const orientations = rateOrientations(ambientParticles, matches)
    counts.expected += wotbDetachedRates?.layers?.length ?? 0
    counts.expected += orientations.length
    for (const group of groups) {
      if (group.name !== 'AmbientParticles') continue
      for (const [i, mesh] of group.children.entries()) {
        observeMesh(mesh, counts)
        if (orientations[i]?.countSegments && !hidden(mesh)) curvedRates.push([mesh, orientations[i]])
        if (orientations[i]?.orderedWorldForces && orientations[i].socketStepPoses && !hidden(mesh)) {
          socketWinds.push([mesh, orientations[i]])
        }
        if (orientations[i]?.effectCues) effects.push([mesh, orientations[i].effectCues.keys])
      }
    }
  }
  if (map) collect(model)
  else model.traverse(collect)
  return { rates: counts, sprites, meshes, pulses, timelines, timedSprites, effects, droppedCurves, curvedRates, socketWinds }
}

// Isolate actual nested draws from simultaneous body animation and other
// particles. Read back a live frame, rewind across the end, then reproduce it.
function hasRibbonAlpha(mesh) {
  if (hidden(mesh)) return false
  const { index, attributes, drawRange } = mesh.geometry
  for (let i = 0; i < drawRange.count; i++) {
    if (attributes.ribbonColor.getW(index.array[i]) > 0) return true
  }
  return false
}

export function comparePixels(renderer, view, camera, label, layers, times, { jointHead = false, opposite = false, distance = 0 } = {}) {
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
  const transparent = [], unchanged = []
  for (const [time, focus] of times) {
    view.host.show(time)
    view.scene.updateMatrixWorld(true)
    const point = focus()
    const eye = opposite ? new THREE.Vector3(-.6, .4, -1.2) : new THREE.Vector3(.6, .4, 1.2)
    if (distance) eye.setLength(distance)
    const lod = layers[0].material.uniforms?.uLodMask?.value.toArray()
    const level = lod?.indexOf(1) ?? -1
    if (level > 0) eye.setLength(layers[0].material.uniforms.uLodDistances.value.getComponent(level - 1) + eye.length())
    camera.position.copy(point).add(eye)
    camera.lookAt(point)
    camera.updateMatrixWorld()
    const without = frame(time, false)
    const live = frame(time, true)
    frame(time + 10, true)
    const replay = frame(time, true)
    if (live.some((v, i) => v !== replay[i])) throw new Error('场景倒带后像素不一致 ' + label)
    const contributed = live.some((v, i) => v !== without[i])
    if (jointHead && !layers.some(hasRibbonAlpha)) {
      if (contributed) throw new Error('全透明条带改变了颜色缓冲 ' + label)
      transparent.push(time)
    } else if (contributed) changed++
    else unchanged.push(time)
  }
  return { label, samples: times.size - transparent.length, changed, ...(unchanged.length ? { unchanged } : {}), ...(jointHead ? { transparent } : {}) }
}

// Probe both windows. A submitted layer may still be transparent, occluded
// or outside the active LOD. Report contributions separately from submission.
export function verifyPulses(renderer, view, camera, label, pulses) {
  const groups = new Map()
  for (const mesh of pulses) {
    const { uOffset, uPrewarm, uPulse, uLife, uTiming, uDuration } = mesh.material.uniforms
    const kind = uTiming ? 'mesh' : 'sprite'
    const life = uTiming?.value.z ?? uLife.value
    const { x: first, y: next, w: finish } = uPulse.value
    function addWindow(window, birth) {
      if (birth > finish || birth >= uDuration.value) return
      const at = uOffset.value - uPrewarm.value + birth + Math.min(life, uDuration.value - birth) / 3
      if (at < uOffset.value) return
      const key = kind + '-' + window
      if (!groups.has(key)) groups.set(key, { layers: new Set(), times: new Map() })
      const { layers, times } = groups.get(key)
      layers.add(mesh)
      times.set(at, () => mesh.getWorldPosition(new THREE.Vector3()))
    }
    addWindow('first', first)
    addWindow('next', next)
  }
  return Array.from(groups, ([kind, { layers, times }]) => ({
    kind, layers: layers.size, ...comparePixels(renderer, view, camera, label, [...layers], times),
  }))
}
