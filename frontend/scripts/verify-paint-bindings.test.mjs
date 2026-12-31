import { GLB_BUFFER } from '@gltf-transform/core'
import { expect, it } from 'vitest'
import { verifyPaintBindings } from './verify-paint-bindings.mjs'

function gradientFixture() {
  const row = {
    texture: 0, frames: [[.25, .5, .25, .5, 0, 0, 1, 1]], position: [0, 0, 0], sortOrigin: [0, 0, 0],
    size: [.3, .4], emitterOffset: [1, 2, 3], axes: 'x', nativeRotation: [0, 0, .5], basis: [0, 0, 0, 1],
    blend: 'additive', color: [1, 1, 1], alpha: [[0, .75]], nativeLife: true, ignoreWorldScale: true,
    start: 0, duration: 4, end: 5, life: .5, prewarm: 1, loopFrames: false, blendFrames: false, fps: 0,
    fresnel: [0, 1], softDepthSlope: 3, lod: { distances: [1, 3, 5, 9], active: [true, true, false, false] },
    gradient: { black: [0, 0, 0, 1], middle: [1, .2, 0, .8], white: [1, 1, 1, 1], midpoint: .35 },
  }
  const layers = [row, { ...structuredClone(row), axes: 'z' }]
  const particles = { rendered_gradient_sprite: 2 }
  const scene = { nodes: [0], extras: { wotbPreviewSupport: { schema: 1, particles } } }
  const socket = { wotbGradientSprites: { schema: 1, layers } }
  const json = {
    scenes: [scene], nodes: [{ extras: socket }], textures: [{ source: 0, sampler: 0 }],
    samplers: [{ wrapS: 33071, wrapT: 33071, minFilter: 9729, magFilter: 9729 }],
    images: [{ bufferView: 0, mimeType: 'image/png' }], bufferViews: [{ buffer: 0, byteOffset: 4, byteLength: 8 }],
  }
  const doc = { json, resources: { [GLB_BUFFER]: new Uint8Array(12) } }
  return { layers, particles, scene, socket, json, run: () => verifyPaintBindings(doc, scene, 'battle', []) }
}

it('counts complete crossed planes on both static and joint hosts', () => {
  const x = gradientFixture()
  expect(x.run()).toBeUndefined()
  x.scene.extras.wotbGradientSprites = structuredClone(x.socket.wotbGradientSprites)
  x.particles.rendered_gradient_sprite = 4
  expect(x.run()).toBeUndefined()
})

it.each([
  ['forged count', x => { x.particles.rendered_gradient_sprite = 4 }],
  ['undeclared planes', x => { delete x.particles.rendered_gradient_sprite }],
  ['missing planes', x => { delete x.socket.wotbGradientSprites }],
  ['legacy fallback', x => { x.socket.ambientSprites = [x.layers[0]] }],
  ['odd plane', x => { x.layers.pop(); x.particles.rendered_gradient_sprite = 1 }],
  ['swapped axes', x => x.layers.reverse()],
  ['different stops', x => { x.layers[1].gradient.midpoint = .6 }],
  ['dangling texture', x => x.layers.forEach(row => { row.texture = 7 })],
  ['missing sampler', x => { x.json.textures[0].sampler = 1 }],
  ['wrapping sampler', x => { x.json.samplers[0].wrapS = 10497 }],
  ['nearest filtering', x => { x.json.samplers[0].magFilter = 9728 }],
  ['missing image', x => { x.json.textures[0].source = 1 }],
  ['missing buffer', x => { x.json.images[0].bufferView = 1 }],
  ['truncated image', x => { x.json.bufferViews[0].byteOffset = 5 }],
  ['cropped atlas', x => x.layers.forEach(row => { row.frames[0][6] = .5 })],
  ['outside atlas', x => x.layers.forEach(row => { row.frames[0][2] = 1 })],
  ['zero width', x => x.layers.forEach(row => { row.frames[0][2] = 0 })],
  ['missing offset', x => x.layers.forEach(row => { delete row.emitterOffset })],
  ['animated alpha', x => x.layers.forEach(row => row.alpha.push([1, 0]))],
  ['invalid RGBA', x => x.layers.forEach(row => { row.gradient.middle[2] = .5 })],
])('rejects invalid gradient bindings: %s', (_, corrupt) => {
  const x = gradientFixture()
  corrupt(x)
  expect(x.run).toThrow()
})

function destroyedFixture() {
  const branch = { node: 1, entity: 21, state: 1, clip: 'open', duration: 5 }
  const idle = { node: 2, entity: 22, state: 0 }
  const draw = { owner: 17, entry: 'start', node: 'choice', n: 2, value: 2, ordinal: 0 }
  const nextDraw = { owner: 17, entry: 'alarm', node: 'choice', n: 2, at: 3, ordinal: 0 }
  const stops = [{ owner: 21, targets: [71, 72] }, { owner: 22, targets: [73] }]
  const proof = { schema: 1, branch, idle, draw, nextDraw, stops, equivalentUntil: 5,
    signals: ['TankDeadInBattle', 'TankDeadInHangar'] }
  const support = { schema: 1, partial: true, actionPartial: true, unboundChannels: 0, particles: {} }
  const scene = { nodes: [0], extras: { wotbPreviewSupport: support, wotbPreviewAnimations: [0],
    wotbDestroyedIdle: proof, wotbCosmeticsPartial: true, wotbAttachmentMotion: { open: [{ at: 0, repeats: 1 }] } } }
  const nodes = [
    { children: [1, 2] },
    { children: [3, 4], extras: { wotbDestroyedRole: 'branch', wotbAttachmentVisibility: [[0, true], [5, false]] } },
    { mesh: 0, extras: { wotbDestroyedRole: 'idle', wotbAttachmentVisibility: [[0, false], [5, true]] } },
    { name: 'joint' }, { name: 'skin', mesh: 0, skin: 0 },
  ]
  const clip = { name: 'open', channels: [{ sampler: 0, target: { node: 3, path: 'translation' } }],
    samplers: [{ input: 0, output: 1 }], extras: { wotbMotionBinding: { schema: 2 },
      wotbMotionClock: { duration: 5, playbackRate: 1, rewindOnFinish: false } } }
  const json = {
    scenes: [{ nodes: [] }, scene], nodes, animations: [clip], skins: [{ joints: [3] }], meshes: [{}],
    accessors: ['SCALAR', 'VEC3'].map((type, bufferView) => ({ type, bufferView, componentType: 5126, count: 2 })),
    bufferViews: [{ buffer: 0, byteLength: 8 }, { buffer: 0, byteOffset: 8, byteLength: 24 }],
  }
  const keys = new Float32Array([0, 5, 0, 0, 0, 10, 0, 0])
  const doc = { json, resources: { [GLB_BUFFER]: new Uint8Array(keys.buffer) } }
  const states = [['destroyed', { scene: 0 }], ['destroyed-idle', { scene: 1, partial: true }]]
  return { states, scene, support, proof, stops, nodes, clip, json, keys,
    run: () => verifyPaintBindings(doc, scene, 'destroyed-idle', states) }
}

it('samples only the active skeleton before switching to the stopped idle actor', () => {
  const samples = destroyedFixture().run()
  expect(samples.find(s => s.at === 3)).toEqual({ at: 3, role: 'branch', expected: [['joint', 'position', [6, 0, 0]]] })
  expect(samples.at(-3).role).toBe('branch')
  expect(samples.at(-2)).toEqual({ at: 5, role: 'idle', expected: [] })
  expect(samples.at(-1).role).toBe('idle')
})

it.each([
  ['shared wreck', x => { x.states[0][1].scene = 1 }],
  ['overwritten wreck', x => { x.json.scenes[0].extras = { wotbDestroyedIdle: x.proof } }],
  ['unmarked preview', x => { x.states[1][1].partial = false }],
  ['unbound channels', x => { x.support.unboundChannels = 1 }],
  ['missing actor', x => { x.proof.idle.entity = x.proof.branch.entity }],
  ['invented next draw', x => { x.proof.nextDraw.value = 0 }],
  ['empty event', x => { x.proof.draw.entry = '' }],
  ['invalid draw time', x => { x.proof.nextDraw.at = '3' }],
  ['missing signal', x => x.proof.signals.pop()],
  ['no idle stop', x => x.stops.pop()],
  ['no branch stop', x => { x.stops[0].owner = 23 }],
  ['overlapping targets', x => x.stops[1].targets.push(72)],
  ['duplicate stop', x => x.stops.push({ owner: 21, targets: [74] })],
  ['empty group', x => { x.stops[0].targets = [] }],
  ['reported particles', x => { x.support.particles.rendered = 2 }],
  ['scene emitters', x => { x.scene.extras.ambientSprites = [{}] }],
  ['nested emitters', x => { x.nodes[4].extras = { wotbSparseMeshes: {} } }],
  ['duplicate role', x => { x.nodes[4].extras = { wotbDestroyedRole: 'branch' } }],
  ['different parents', x => { x.nodes[0].children.pop(); x.nodes[1].children.push(2) }],
  ['overlapping visibility', x => { x.nodes[2].extras.wotbAttachmentVisibility[1][0] = 4 }],
  ['repeating motion', x => { x.scene.extras.wotbAttachmentMotion.open[0].repeats = -1 }],
  ['changed rate', x => { x.clip.extras.wotbMotionClock.playbackRate = 2 }],
  ['non-joint descendant', x => { x.clip.channels[0].target.node = 4 }],
  ['missing skinned draw', x => { delete x.nodes[4].mesh }],
  ['foreign joint', x => { x.json.skins[0].joints = [2] }],
  ['no tracks', x => { x.clip.channels = [] }],
  ['out-of-range key', x => { x.keys[1] = 6 }],
])('rejects invalid destroyed-idle bindings: %s', (_, corrupt) => {
  const x = destroyedFixture()
  corrupt(x)
  expect(x.run).toThrow()
})
