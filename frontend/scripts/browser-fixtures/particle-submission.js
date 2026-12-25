import * as THREE from 'three'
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

export function measureParticleLayers(model, map) {
  const sprites = { expected: 0, built: 0, hidden: 0, submitted: 0 }
  const meshes = { ...sprites }
  const pulses = []
  const counts = { expected: 0, built: 0, hidden: 0, submitted: 0, nested: 0, children: 0, invalid: 0 }
  const matches = map?.matches ?? (() => true)
  function observePlanes(group, totals) {
    for (const mesh of group.children) {
      observeMesh(mesh, totals)
      if (mesh.material.defines.SINGLE_LOOP && !hidden(mesh)) pulses.push(mesh)
    }
  }
  function collectMeshLayers(groups, ambientSprites, ambientMeshParticles) {
    if (!ambientSprites && !ambientMeshParticles) return
    sprites.expected += ambientSprites?.filter(matches).length ?? 0
    for (const row of ambientMeshParticles ?? []) if (matches(row)) meshes.expected += slotCount(row)
    for (const group of groups) {
      if (group.name === 'AmbientSprites') observePlanes(group, sprites)
      if (group.name === 'AttachmentMeshParticles') observePlanes(group, meshes)
    }
  }
  function collect(node) {
    const { ambientParticles, wotbNestedRates, ambientSprites, ambientMeshParticles } = node.userData
    const groups = (map?.root ?? node).children
    collectMeshLayers(groups, ambientSprites, ambientMeshParticles)
    if (!ambientParticles && wotbNestedRates === undefined) return
    const nested = nestedRateCounts(wotbNestedRates)
    counts.expected += nested.expected
    counts.invalid += nested.invalid
    for (const row of ambientParticles ?? []) {
      if (!matches(row)) continue
      counts.expected += [1, 2, 4, 8].filter(bit => (row.orientation ?? 1) & bit).length
    }
    for (const group of groups) {
      if (group.name !== 'AmbientParticles') continue
      for (const mesh of group.children) observeMesh(mesh, counts)
    }
  }
  if (map) collect(model)
  else model.traverse(collect)
  return { rates: counts, sprites, meshes, pulses }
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

export function comparePixels(renderer, view, camera, label, layers, times, jointHead = false) {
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
  const transparent = []
  for (const [time, focus] of times) {
    view.host.show(time)
    view.scene.updateMatrixWorld(true)
    const point = focus()
    const eye = new THREE.Vector3(0.6, 0.4, 1.2)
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
  }
  return { label, samples: times.size - transparent.length, changed, ...(jointHead ? { transparent } : {}) }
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
