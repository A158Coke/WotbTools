import * as THREE from 'three'
import { disposeObject3D } from '../../src/scene/materialDispose.js'
import { applyMapEffects } from '../../src/scene/playback/mapEffectClock.js'
import { buildAttachmentMeshParticles } from '../../src/scene/tankViewer/attachmentMeshParticles.js'
import { sparseBirthTicks } from '../../src/scene/tankViewer/sparseMesh.js'

export function sparseMeshLayer() {
  const frame = [0, 0, 1, 1]
  return {
    name: 'moving stripe', mesh: 0, texture: 0, frames: [frame], rect: frame,
    mask: { texture: 1, frames: [frame], scale: [1, 1] },
    matrix: new THREE.Matrix4().toArray(), orientation: 8, ignoreWorldScale: true,
    blend: 'additive', doubleSided: false, backSide: false, color: [1, 1, 1],
    alphaSegments: { keys: [[0, .5, 0, 0], [.25, 1, 0, 0], [.75, .5, 0, 0]], hold: [1, 0, 0] },
    uvScale: [1, 1], uvSpeed: [Math.fround(.55), 0], size: [1, 1, 1],
    duration: 10000, life: Math.fround(1.7), offset: 0, prewarm: 0,
    count: 0, countVariation: .5, clearOnRestart: true,
    lod: { distances: [2, 25, 70, 150], active: [false, true, true, false] },
  }
}

// Integrate the full preview draw sequence as an integer numerator. No
// production hash, threshold accumulator or seek helper enters the reference.
function referenceTicks() {
  let sum = 0n
  const ticks = []
  for (let t = 1n; t <= 600000n; t++) {
    let x = ((t + 1n) * 3n * 0x9e3779b1n) & 0xffffffffn
    x = ((x ^ (x >> 15n)) * 0x85ebca6bn) & 0xffffffffn
    x = ((x ^ (x >> 13n)) * 0xc2b2ae35n) & 0xffffffffn
    sum += x ^ (x >> 16n)
    if (sum / (120n << 32n) > BigInt(ticks.length)) ticks.push(Number(t))
  }
  const actual = sparseBirthTicks(.5)
  if (actual.length !== ticks.length || ticks.some((tick, i) => tick !== actual[i])) {
    throw new Error('Sparse mesh birth sequence mismatch')
  }
  return ticks
}

function texture(data, wrap) {
  const tex = new THREE.DataTexture(new Uint8Array(data), 2, 2)
  tex.wrapS = tex.wrapT = wrap
  tex.minFilter = tex.magFilter = THREE.LinearFilter
  tex.needsUpdate = true
  return tex
}

async function setup(row) {
  const bone = new THREE.Bone()
  bone.name = 'fixture'
  bone.scale.setScalar(.01)
  // The offset follows the scaled bone. The dimensions do not.
  row.matrix[12] = 25
  bone.userData.wotbSparseMeshes = { schema: 1, jointUid: bone.name, layers: [row] }
  const geometry = new THREE.PlaneGeometry(.5, .25).rotateY(Math.PI)
  const uv = geometry.attributes.uv
  // V=1.25 selects the low row on the repeated albedo, the high row on
  // the clamped mask. A moving mask or a shared sampler changes the color.
  for (let i = 0; i < uv.count; i++) uv.setXY(i, .125, 1.25)
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
  const textures = [
    texture([240, 0, 255, 255, 0, 240, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255], THREE.RepeatWrapping),
    texture([0, 0, 0, 255, 0, 0, 0, 255, 128, 255, 255, 255, 0, 0, 0, 255], THREE.ClampToEdgeWrapping),
  ]
  const parser = { getDependency: async (kind, index) => kind === 'mesh' ? (index === 0 ? mesh : null) : textures[index] }
  const built = await buildAttachmentMeshParticles({ scene: bone, parser }, undefined, { allowSparse: true })
  bone.add(built.group)
  if (built.builtEntries !== 1 || built.materials.length !== 1 || !built.materials[0].defines.MESH_SPARSE) {
    disposeObject3D(bone)
    throw new Error('Sparse mesh fixture not built')
  }
  const scene = new THREE.Scene().add(bone)
  scene.background = new THREE.Color(0)
  return { scene, bone, materials: built.materials }
}

function expected(age, row) {
  const t = age / row.life
  const s = (t - .25) * 2
  const opacity = t < .25 || t >= .75 ? .5 : 1 - .5 * s * s * (3 - 2 * s)
  const byte = Math.trunc(255 * opacity)
  const ramp = 2 * (.125 + (1 + age) * row.uvSpeed[0]) - .5
  const green = Math.abs(ramp - 2 * Math.round(ramp / 2))
  return [240 * (1 - green) * 128 / 255 * byte / 255, 240 * green * byte / 255, byte]
}

function verifyPixels(pixels, time, turned, rgb) {
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    // Y,X,-Z facing maps the long side to screen Y, then to X after a quarter turn.
    const inside = turned ? x >= 12 && x < 20 && y >= 18 && y < 22 : x >= 18 && x < 22 && y >= 12 && y < 20
    const start = 4 * (32 * y + x)
    for (let k = 0; k < 3; k++) {
      const value = inside && rgb ? rgb[k] : 0
      // Blue has no filtering error. Half-opacity must truncate to 127.
      if (Math.abs(pixels[start + k] - value) > (k === 2 || !value ? 0 : 2)) {
        throw new Error('Sparse pixel mismatch ' + JSON.stringify({ time, turned, x, y, k, value, pixel: pixels[start + k] }))
      }
    }
  }
}

export async function verifySparseMesh(renderer) {
  const ticks = referenceTicks()
  const previous = renderer.getRenderTarget()
  const target = new THREE.WebGLRenderTarget(32, 32)
  const pixels = new Uint8Array(32 * 32 * 4)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 100)
  let samples = 0
  try {
    renderer.setRenderTarget(target)
    for (const once of [false, true]) {
      const row = sparseMeshLayer()
      if (once) Object.assign(row, { offset: .5, duration: 5, repeatCount: 1 })
      const { scene, bone, materials } = await setup(row)
      const first = row.offset + ticks[0] / 60, second = row.offset + ticks[1] / 60
      const finish = row.offset + row.duration
      try {
        for (const [time, age, turn = false, distance = 4] of [
          [0], [first - 1e-6], [first, 0], [first + .125, .125], [first + .5, .5, true],
          [first + .5, .5, false, 35], [first + .5, null, false, 1], [first + .5, null, true, 75],
          [first + 1, 1], [first + row.life], [second, once ? null : 0],
          [finish + .125, once ? finish + .125 - first : null],
          [finish + ticks[0] / 60 + .125, once ? null : .125],
          [first + .5, .5, true], [first, 0], [first - 1e-6],
        ]) {
          bone.rotation.z = turn ? Math.PI / 2 : 0
          camera.position.z = distance
          applyMapEffects({ sceneSeconds: time, battleSeconds: -1 }, materials, undefined, null)
          renderer.render(scene, camera)
          renderer.readRenderTargetPixels(target, 0, 0, 32, 32, pixels)
          verifyPixels(pixels, time, turn, age == null ? null : expected(age, row))
          samples++
        }
      } finally {
        disposeObject3D(scene)
      }
    }
  } finally {
    renderer.setRenderTarget(previous)
    target.dispose()
  }
  return samples
}
