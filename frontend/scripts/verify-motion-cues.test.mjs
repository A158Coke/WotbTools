import { GLB_BUFFER } from '@gltf-transform/core'
import { expect, it } from 'vitest'
import { motionPoseSamples } from './verify-motion-cues.mjs'
import { hostPoseChannels } from './verify-camouflage-host.mjs'

function fixture() {
  const values = new Float32Array([0, 5, 0, 0, 0, 5, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0])
  const clip = {
    name: 'cue', samplers: [{ input: 0, output: 1 }, { input: 0, output: 2 }],
    channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }, { sampler: 1, target: { node: 0, path: 'rotation' } }],
    extras: { wotbMotionBinding: { schema: 2 }, wotbMotionClock: { duration: 5, playbackRate: 2, rewindOnFinish: false } },
  }
  const bufferViews = [[0, 8], [8, 24], [32, 32]].map(([byteOffset, byteLength]) => ({ byteOffset, byteLength, buffer: 0 }))
  const accessors = ['SCALAR', 'VEC3', 'VEC4'].map((type, bufferView) => ({ bufferView, count: 2, componentType: 5126, type }))
  const doc = { json: { nodes: [{ name: 'arm' }], bufferViews, accessors, animations: [clip] },
    resources: { [GLB_BUFFER]: new Uint8Array(values.buffer) } }
  const scene = { extras: { wotbPreviewAnimations: [0], wotbAttachmentMotion: { cue: [
    { at: 0, repeats: 1, frameOffset: 3, restartFrame: 1 }, { at: 0, repeats: 1, restartFrame: 1 },
  ] } } }
  return { doc, scene, values, clip }
}

it('walks the first and later restart boundaries and interpolates binary glTF channels', () => {
  const { doc, scene } = fixture()
  const rows = motionPoseSamples(doc, scene)
  expect(rows).toHaveLength(9)
  expect(rows[0].expected[0]).toEqual(['arm', 'position', [0, 0, 0]])
  expect(rows[1].expected[1][2][2]).toBeCloseTo(Math.SQRT1_2)
  expect(rows[3]).toMatchObject({ at: 2.5 })
  expect(rows[6].at).toBe(4.5)
  expect(rows[6].expected[0][2]).toEqual([1, 0, 0])
  scene.extras.wotbAttachmentMotion.cue = [{ at: 0, repeats: 1, frameOffset: 3 }]
  expect(motionPoseSamples(doc, scene)).toHaveLength(3)
})

it('checks the actual frame zero of one deferred start, without sampling an unresolved tail', () => {
  const { doc, scene } = fixture()
  const at = 5.166666507720947
  scene.extras.wotbAttachmentMotion.cue = [{ at, repeats: 1 }]
  const rows = motionPoseSamples(doc, scene)
  expect(rows).toHaveLength(3)
  expect(rows[0]).toMatchObject({ at })
  expect(rows[0].expected[0]).toEqual(['arm', 'position', [0, 0, 0]])
  expect(rows[1].expected[0]).toEqual(['arm', 'position', [2.5, 0, 0]])
  expect(rows[2].at).toBeLessThan(at + 2.5)
  for (const cues of [[{ at, repeats: -1 }], [{ at, repeats: 0 }],
    [{ at, repeats: 1 }, { at: at + 1, repeats: 0 }]]) {
    scene.extras.wotbAttachmentMotion.cue = cues
    expect(motionPoseSamples(doc, scene)).toEqual([])
  }
})

it('checks actual samples even when there is no frame cue to exercise', () => {
  for (const corrupt of [
    ({ values }) => { values[1] = 0 },
    ({ values }) => { values[2] = Infinity },
    ({ values }) => { values[11] = 0 },
    ({ doc }) => { doc.json.bufferViews[2].byteLength-- },
    ({ clip }) => { clip.samplers[1].interpolation = 'STEP' },
  ]) {
    const item = fixture()
    delete item.scene.extras.wotbAttachmentMotion
    expect(motionPoseSamples(item.doc, item.scene)).toEqual([])
    corrupt(item)
    expect(() => motionPoseSamples(item.doc, item.scene)).toThrow()
  }
})

it('probes turret poses from the binary track with an independent signed input sequence', () => {
  const { doc, scene, clip } = fixture()
  delete scene.extras.wotbAttachmentMotion
  clip.extras.wotbMotionClock.playbackRate = 1
  const cue = { period: .25, thresholdDeg: 72 }
  scene.extras.wotbTurretMotion = { schema: 1, bindings: { cue } }
  const poses = motionPoseSamples(doc, scene)
  expect(poses.map(row => row.turretDeg)).toEqual([72, 72, 0, 0, -72, -72, -72, -72, 0, 0])
  expect(poses.map(row => row.expected[0][2][0])).toEqual([0, 0, .125, .25, .125, 0, .125, .25, .5, .375])
  for (const invalid of [{ cue: { ...cue, period: 0 } }, { unknown: cue }, { cue: { ...cue, thresholdDeg: 181 } }]) {
    scene.extras.wotbTurretMotion.bindings = invalid
    expect(() => motionPoseSamples(doc, scene)).toThrow()
  }
  scene.extras.wotbTurretMotion.bindings = { cue }
  scene.extras.wotbAttachmentMotion = { cue: [] }
  expect(() => motionPoseSamples(doc, scene)).toThrow()
})

it('rejects incompatible legacy clocks or concurrent writes in a turret scene', () => {
  const { doc, scene, clip } = fixture()
  delete scene.extras.wotbAttachmentMotion
  clip.extras.wotbMotionClock.playbackRate = 1
  scene.extras.wotbTurretMotion = { schema: 1, bindings: { cue: { period: 1, thresholdDeg: 100 } } }
  for (const fault of [{ wotbAttachmentOnce: [] }, { wotbAttachmentLoopStart: 0 }, { wotbAttachmentRelayPeriod: 0 }]) {
    const conflict = { extras: { ...scene.extras, ...fault } }
    expect(() => motionPoseSamples(doc, conflict)).toThrow(/conflicts/)
  }
  doc.json.animations.push({ ...clip, name: 'another' })
  scene.extras.wotbPreviewAnimations.push(1)
  expect(() => motionPoseSamples(doc, scene)).toThrow(/Competing/)
  scene.extras.wotbPreviewAnimations.pop()
  expect(motionPoseSamples(doc, scene)).toHaveLength(10)
})

it('predicts the observed turn from binary channels and exact alarm instants', () => {
  const { doc, scene, clip } = fixture()
  delete scene.extras.wotbAttachmentMotion
  clip.extras.wotbMotionClock.playbackRate = 1
  scene.extras.wotbTurretMotion = { schema: 1, bindings: { cue: { period: .25, thresholdDeg: 100 } } }
  const input = { start: 0, early: .3, turn: .5, reveal: 2.25, later: 8, angleDeg: 100 }
  const checks = hostPoseChannels(doc, scene, input)
  expect(checks[0]).toEqual({ name: 'arm', property: 'position', rest: [0, 0, 0], reveal: [1.75, 0, 0], later: [5, 0, 0] })
  expect(checks[1].later).toEqual([0, 0, 1, 0])
  expect(hostPoseChannels(doc, scene, { ...input, turn: .5000000000000001 })[0].reveal).toEqual([1.5, 0, 0])
  expect(hostPoseChannels(doc, scene, { ...input, angleDeg: 99.99 })[0].reveal).toEqual([0, 0, 0])
})

it('samples the idle from zero at its own activation deadline after a separate intro', () => {
  const { doc, scene, clip } = fixture()
  scene.extras.wotbAttachmentMotion = {
    cue: [{ at: 0, repeats: 0 }, { at: 3, repeats: -1 }],
    intro: [{ at: 0, repeats: 1 }],
    deferred: [{ at: 5.166666507720947, repeats: 1 }],
  }
  doc.json.animations.push({ ...clip, name: 'intro' })
  doc.json.nodes.push({ name: 'door' })
  doc.json.animations.push({ ...clip, name: 'deferred', channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }] })
  scene.extras.wotbPreviewAnimations.push(1, 2)
  const rows = motionPoseSamples(doc, scene)
  expect(rows.slice(0, 6).map(row => row.at)).toEqual([3, 4.25, 3 + 2.5 * .999, 0, 1.25, 2.5 * .999])
  const later = rows.filter(row => row.expected[0][0] === 'door')
  expect(later.map(row => row.at)).toEqual([5.166666507720947, 6.416666507720947, 7.664166507720948])
  expect(later[1].expected[0][2]).toEqual([2.5, 0, 0])
  for (const i of [0, 3]) expect(rows[i].expected[0][2][0]).toBe(0)
})
