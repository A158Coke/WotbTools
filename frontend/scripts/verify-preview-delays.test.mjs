import { expect, it } from 'vitest'
import { GLB_BUFFER } from '@gltf-transform/core'
import { motionPoseSamples } from './verify-motion-cues.mjs'
import { Bone, Group, Skeleton, SkinnedMesh } from 'three'
import { modelJoints, jointAddress } from './browser-fixtures/preview-joints.js'
import { verifyPreviewDelays } from './verify-preview-delays.mjs'

function sample() {
  const source = '~res:/three.sc2'
  const registration = [{ part: { source, partial: true } }]
  const raw = { '#sceneComponents': { count: 0 }, '#hierarchy': [] }
  const schedule = {}
  const scene = { nodes: [0, 1, 2], extras: { wotbAttachmentMotion: schedule, wotbPreviewSupport: {
    source, partial: true, actionPartial: true, requiresDelayInputs: 2,
  } } }
  const json = { scenes: [scene], nodes: [], animations: [] }
  for (const [skin, owner, variation, fraction] of [[0, 3, .25, .75], [1, 6, .5, .375], [2, 7, 0, 0]]) {
    const components = { count: 5 }
    for (const [i, type] of ['Action', 'Motion', 'Skeleton', 'Render', 'Transform'].entries()) {
      components['000' + i] = { 'comp.typename': type + 'Component' }
    }
    Object.assign(components['0000'], { 'ac.actionCount': 1, '0000': {
      'act.event': 1, 'act.type': 6, 'act.stopAfterNRepeats': -1, 'act.entityName': '*** Self ***',
      'act.delay': 0, 'act.delayVariation': variation, 'act.stopWhenEmpty': false,
    } })
    raw['#hierarchy'].push({ id: owner, name: 'same', components })
    json.nodes.push({ mesh: skin, skin })
    const name = 'shared-' + skin
    schedule[name] = [{ at: fraction * variation, repeats: -1 }]
    const extras = { wotbMotionBinding: { schema: 2, owners: 1, skins: [skin], unboundOwners: 0 } }
    if (variation) extras.wotbPreviewDelay = { schema: 1, owner, skin, delay: 0, variation, previewFraction: fraction }
    json.animations.push({ name, extras })
  }
  const read = path => {
    if (path === 'effects/index.json') return JSON.stringify({ scenes: { 'three.sc2.dvpl': { sceneData: 'scenes/three.sc2.json' } } })
    expect(path).toBe('effects/scenes/three.sc2.json')
    return JSON.stringify(raw)
  }
  return { raw, registration, scene, json, schedule, run: () => verifyPreviewDelays(json, scene, registration, read) }
}

function movingScene() {
  const input = sample()
  const { json } = input
  const bytes = new Float32Array([0, 2, 1, 0, 0, 5, 0, 0])
  json.bufferViews = [{ buffer: 0, byteLength: 8 }, { buffer: 0, byteOffset: 8, byteLength: 24 }]
  json.accessors = ['SCALAR', 'VEC3'].map((type, bufferView) => ({ type, bufferView, count: 2, componentType: 5126 }))
  json.skins = json.animations.map((clip, i) => {
    const node = json.nodes.push({ name: 'same' }) - 1
    clip.extras.wotbMotionClock = { duration: 2, playbackRate: 1, rewindOnFinish: false }
    clip.channels = [{ sampler: 0, target: { node, path: 'translation' } }]
    clip.samplers = [{ input: 0, output: 1 }]
    return { joints: [node] }
  })
  return { ...input, doc: { json, resources: { [GLB_BUFFER]: new Uint8Array(bytes.buffer) } } }
}

it('samples the zero-variation sibling on every loop and preserves legacy behavior', () => {
  const { run, doc, scene } = movingScene()
  run()
  const poses = motionPoseSamples(doc, scene)
  const values = poses.flatMap(({ at, expected }) => expected
    .filter(([key]) => key === jointAddress(2, 0)).map(([, , v]) => [at, v[0]]))
  expect(values).toHaveLength(9)
  for (const [at, x] of [...values, ...values.slice().reverse()]) expect(x).toBeCloseTo(1 + 2 * (at % 2), 6)
  expect(values.filter(([, x]) => x === 3).map(([at]) => at)).toEqual([1, 3, 7])
  expect(poses).toHaveLength(29)
  for (const clip of doc.json.animations) delete clip.extras.wotbPreviewDelay
  delete scene.extras.wotbPreviewSupport.requiresDelayInputs
  expect(motionPoseSamples(doc, scene)).toEqual([])
})

it('addresses both fixed siblings even if their clip is shared', () => {
  const { json, doc, scene, raw, run } = movingScene()
  const fixed = json.animations[2]
  const sibling = structuredClone(raw['#hierarchy'][2])
  sibling.id = 8
  raw['#hierarchy'].push(sibling)
  scene.nodes.push(json.nodes.push({ mesh: 3, skin: 3 }) - 1)
  const node = json.nodes.push({ name: 'same' }) - 1
  json.skins.push({ joints: [node] })
  fixed.channels.push({ sampler: 0, target: { node, path: 'translation' } })
  Object.assign(fixed.extras.wotbMotionBinding, { owners: 2, skins: [2, 3] })
  run()
  const shared = motionPoseSamples(doc, scene).filter(pose => pose.expected.length === 2)
  expect(shared).toHaveLength(9)
  for (const pose of shared) expect(pose.expected.map(([key]) => key)).toEqual(['@skin:2/0', '@skin:3/0'])
  json.skins[3].joints = [json.skins[2].joints[0]]
  expect(() => motionPoseSamples(doc, scene)).toThrow('Ambiguous delay joint')
})

it('verifies source ownership even with equal start times and repeated names', () => {
  sample().run()
  for (const mutate of [
    x => { x.scene.nodes.reverse() },
    x => { x.json.nodes[1].skin = 0 },
    x => { x.json.animations[1].extras.wotbPreviewDelay.owner = 3 },
    x => { x.json.animations[0].extras.wotbPreviewDelay.previewFraction = .375 },
    x => { x.json.animations[0].extras.wotbMotionBinding.owners = 2 },
    x => { x.json.animations[2].extras.wotbPreviewDelay = {} },
    x => { delete x.json.animations[1].extras.wotbPreviewDelay },
    x => { x.schedule['shared-1'][0].at = .25 },
    x => { x.schedule['shared-2'][0].at = .25 },
    x => { x.raw['#hierarchy'][0].components['0000']['0000']['act.type'] = 7 },
    x => { x.raw['#hierarchy'][0].components['0000']['0000']['act.delayVariation'] = .125 },
    x => { x.scene.extras.wotbPreviewSupport.actionPartial = false },
    x => { x.registration.push({ part: { source: '~res:/three.sc2', partial: false } }) },
  ]) {
    const x = sample()
    mutate(x)
    expect(x.run).toThrow()
  }
})

it('does not reuse an identically named bone belonging to another drawn skin', () => {
  const model = new Group()
  model.userData.wotbPreviewSupport = { requiresDelayInputs: 2 }
  const actors = [0, 1].map(() => {
    const bone = new Bone(), mesh = new SkinnedMesh()
    bone.userData.name = 'same'
    mesh.bind(new Skeleton([bone]))
    model.add(new Group().add(bone, mesh))
    return { bone, mesh }
  })
  const joints = modelJoints(model)
  expect(joints.get('same')).toBeNull()
  for (const [i, { bone, mesh }] of actors.entries()) {
    expect(joints.get(jointAddress(i, 0))).toBe(bone)
    mesh.skeleton.dispose()
    mesh.geometry.dispose()
    mesh.material.dispose()
  }
})
