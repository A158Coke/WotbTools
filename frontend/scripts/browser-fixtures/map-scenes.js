import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { disposeObject3D } from '../../src/scene/materialDispose.ts'
import { matchesMapVariant } from '../../src/scene/variantFilter.ts'
import { buildParticleGeometry, particleInstanceCount } from '../../src/scene/playback/ambientParticles.ts'
import { assembleMapScenery } from '../../src/scene/playback/mapAssets.ts'
import { applyMapEffects, mapTimeAt } from '../../src/scene/playback/mapEffectClock.ts'
import { mapMotionFor, releaseMapMotion } from '../../src/scene/playback/mapMotion.ts'
import { measureParticleLayers } from './particle-submission.js'

const renderer = new THREE.WebGLRenderer()
renderer.setSize(192, 192)
const camera = new THREE.PerspectiveCamera(74, 1, .5, 6000)
camera.position.set(0, 1500, 400)
camera.lookAt(0, 0, 0)

// Exercise real scenery assembly separately from the replay/terrain gate.
// The two-second battle start is an explicit preview input.
function sampleFrame(scene, writes, time) {
  applyMapEffects(mapTimeAt(time, 2), writes.animLayerMats, mapMotionFor(writes.mapScenery), null)
  renderer.render(scene, camera)
  const gl = renderer.getContext()
  if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR || !renderer.info.render.calls) {
    throw new Error('No valid scenery render at ' + time)
  }
  const joints = []
  writes.mapScenery.traverse(node => {
    if (node.userData.mapMotionJoint) joints.push(...node.matrix.elements)
  })
  const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4)
  gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
  if (gl.getError()) throw new Error('Failed scenery readback')
  return { pixels, joints }
}

function readEmitter(probe, mesh, geometry, eye) {
  mesh.geometry = geometry
  renderer.render(probe, eye)
  const gl = renderer.getContext()
  const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4)
  gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
  if (gl.getError()) throw new Error('Emitter readback failed')
  return pixels
}

// Draw one real emitter at a time against the original fully expanded
// geometry. Keep identical textures, blending, camera and shader uniforms.
function compareEmitter(row, layer, report) {
  const probe = new THREE.Scene(), eye = camera.clone()
  const mesh = new THREE.Mesh(layer.geometry, layer.material)
  mesh.frustumCulled = false
  probe.add(mesh)
  eye.position.set(2, 2, 3)
  eye.lookAt(0, 0, 0)
  const full = buildParticleGeometry(row)
  const state = full.geometry.getAttribute('aState')
  const head = state.getX(0), last = state.getX(state.count - 1)
  const death = head + row.life, middle = state.getX(Math.floor(state.count / 2))
  try {
    for (const t of [head - .001, head, death - .001, death, middle, last, last + row.life, middle, head + row.life / 3]) {
      const time = t + row.offset - (row.prewarm ?? 0)
      applyMapEffects({ sceneSeconds: time, battleSeconds: time }, [layer.material], undefined, null)
      const reference = readEmitter(probe, mesh, full.geometry, eye)
      const actual = readEmitter(probe, mesh, layer.geometry, eye)
      if (actual.some((v, i) => v !== reference[i])) throw new Error('Particle window pixels changed at ' + t)
      if (actual.some((v, i) => i % 4 !== 3 && v)) report.visible++
      report.samples++
    }
  } finally {
    full.geometry.dispose()
  }
}

function compareWindows(scene, writes) {
  const group = writes.mapScenery.children.find(child => child.name === 'AmbientParticles')
  const rows = (scene.userData.ambientParticles ?? []).filter(row => matchesMapVariant(row, writes.variantLabel))
    .flatMap(row => [1, 2, 4, 8].filter(bit => (row.orientation ?? 1) & bit).map(bit => ({ ...row, orientation: bit })))
  const report = { slots: 0, expanded: 0, samples: 0, visible: 0 }
  if (!group || group.children.length !== rows.length) return report
  const tested = new Set()
  for (const [index, row] of rows.entries()) {
    const layer = group.children[index]
    const full = particleInstanceCount(row)
    report.expanded += full
    report.slots += layer.geometry.instanceCount
    if (full === layer.geometry.instanceCount) continue
    const key = [row.texture, row.orientation, row.count, row.life, full].join('/')
    if (tested.has(key)) continue
    tested.add(key)
    compareEmitter(row, layer, report)
  }
  return report
}

export async function exerciseMap(sample) {
  if (sample === -1) {
    const memory = { ...renderer.info.memory }
    renderer.dispose()
    renderer.forceContextLoss()
    return memory
  }
  const gltf = await new GLTFLoader().loadAsync('/pack/' + sample.path)
  const scene = new THREE.Scene()
  scene.add(new THREE.HemisphereLight(0xffffff, 0x888888, 2))
  const issues = []
  let owner
  try {
    const { writes } = await assembleMapScenery(gltf, {
      DATA: { meta: { map_id: sample.id } }, Q: { anisotropy: 1 }, DEBUG: false, scene, renderer, camera,
      heightField: null, heightMeta: null, groundLayers: null, terrainSpan: 600,
      stale: () => false, disposeObject3D, noteAsset: (key, status, detail) => issues.push({ key, status, detail }),
      sampleHeight: () => 0, onSceneryMounted: group => { owner = group },
      onRefineMaskBuilt() {}, destructDocPromise: Promise.resolve(null),
    })
    if (!owner || owner !== writes.mapScenery) throw new Error('Scenery did not mount')
    // Only count draw families. The other fields hold probe handles, which
    // need not be serializable and have no expected/submitted counters.
    const { pulses, rates, sprites, meshes } = measureParticleLayers(gltf.scene, {
      root: owner, matches: row => matchesMapVariant(row, writes.variantLabel),
    })
    const first = sampleFrame(scene, writes, 2.5)
    const draws = renderer.info.render.calls
    const layers = structuredClone({ rates, sprites, meshes })
    sampleFrame(scene, writes, 15)
    sampleFrame(scene, writes, 0)
    const again = sampleFrame(scene, writes, 2.5)
    if (first.joints.length !== again.joints.length || first.joints.some((v, i) => !Number.isFinite(v) || v !== again.joints[i])
      || first.pixels.some((v, i) => v !== again.pixels[i])) throw new Error('Scenery rewind mismatch ' + sample.id)
    const partial = Object.values(layers).some(row => row.invalid || row.expected !== row.built
      || row.built !== row.hidden + row.submitted)
    const pool = compareWindows(gltf.scene, writes)
    return { draws, variant: writes.variantLabel, layers, pool, pulses: pulses.length,
      joints: first.joints.length / 16, clips: gltf.animations.length, issues, partial }
  } finally {
    releaseMapMotion(owner)
    disposeObject3D(owner ?? gltf.scene)
    scene.clear()
    renderer.renderLists.dispose()
  }
}
