import { createHash } from 'node:crypto'
import { referenceSpeedBirths } from './browser-fixtures/attachment-speed.js'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { verifyGarages } from './verify-garage-rollout.mjs'
import { collectSupport, openMapExamples, verifySceneBindings } from './verify-scene-assets.mjs'
import { companionSamples, presetStates, verifyRollout, verifyCamouflage } from './verify-attachment-rollout.mjs'

const roots = []
const render = vi.hoisted(() => vi.fn())
vi.mock('./browser-attachment-rollout.mjs', () => ({ renderAttachments: render }))
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function sceneDoc() {
  return {
    asset: { version: '2.0' },
    scenes: [0, 1].map(i => ({ nodes: [i], extras: { wotbPreviewAnimations: [i] } })),
    nodes: [{ name: 'socket' }, { name: 'socket' }],
    animations: [0, 1].map(node => ({ name: 'same', channels: [{ target: { node } }] })),
  }
}

it('rejects an incomplete second pass and relay cues belonging to a different scene', () => {
  const doc = sceneDoc()
  const scene = doc.scenes[0].extras
  const pair = [{ at: 1.5, repeats: -1 }, { at: 20, repeats: -1 }]
  scene.wotbAttachmentRelayPeriod = 18.5
  scene.wotbAttachmentMotion = { same: pair }
  expect(verifySceneBindings(doc, [0, 1]).clips).toBe(2)
  for (const cues of [[pair[0]], [pair[0], { ...pair[1], at: 20.5 }], [pair[0], { ...pair[1], repeats: 1 }]]) {
    scene.wotbAttachmentMotion = { same: cues }
    expect(() => verifySceneBindings(doc, [0, 1])).toThrow('Invalid attachment relay')
  }
  scene.wotbAttachmentMotion = { same: pair }
  doc.scenes[1].extras.wotbAttachmentRelayPeriod = 18.5
  expect(() => verifySceneBindings(doc, [0, 1])).toThrow('Invalid attachment relay')
})

it('checks clock metadata against actual sampler endpoints and accepts legacy clips', () => {
  const doc = sceneDoc()
  doc.accessors = [{ max: [1] }]
  const clip = doc.animations[0]
  clip.samplers = [{ input: 0 }]
  const clock = { duration: 1.125, playbackRate: .25, rewindOnFinish: false }
  clip.extras = { wotbMotionClock: clock }
  expect(verifySceneBindings(doc, [0, 1]).clips).toBe(2)
  for (const edit of [{ duration: .5 }, { playbackRate: 0 }, { rewindOnFinish: 'true' }]) {
    clip.extras.wotbMotionClock = { ...clock, ...edit }
    expect(() => verifySceneBindings(doc, [0, 1])).toThrow('Invalid source motion clock')
  }
})

function fixture(states, { legacyStatic, legacyPartial, partPartial, placementPartial, shared, doc } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'attachment-rollout-'))
  roots.push(root)
  const candidate = join(root, 'candidate')
  mkdirSync(join(root, 'attachments'))
  mkdirSync(join(candidate, 'parts'), { recursive: true })
  function write(dir, path, data) {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data))
    writeFileSync(join(dir, path), bytes)
    return { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  }
  function index(file, selectors, partial, placementFlag) {
    const part = { file, slot: 'slot', anchor: null, source: 'example.sc2', matrix: Array(16).fill(0), states: selectors, partial }
    const parts = shared ? shared.map(slot => ({ ...part, slot, partial: slot === 'A' })) : [part]
    return { schema: 1, gameVersion: 'fixture', items: [{ key: 'prop', placements: { 1: { parts, partial: placementFlag } } }] }
  }
  function previousSelectors() {
    if (shared) return { battle: { scene: 0 }, shoot: { scene: 1, partial: false } }
    if (!legacyStatic) return { battle: { file: 'parts/old.glb' } }
  }
  const legacy = index('parts/old.glb', previousSelectors(), legacyPartial)
  const json = Buffer.from(JSON.stringify(doc ?? sceneDoc()))
  const glb = Buffer.alloc(20 + Math.ceil(json.length / 4) * 4, 32)
  glb.write('glTF')
  glb.writeUInt32LE(2, 4)
  glb.writeUInt32LE(glb.length, 8)
  glb.writeUInt32LE(glb.length - 20, 12)
  glb.write('JSON', 16)
  json.copy(glb, 20)
  mkdirSync(join(root, 'attachments/parts'))
  const manifest = write(root, 'manifest.json', { files: [
    write(root, 'attachments/index.json', legacy),
    shared ? write(root, 'attachments/parts/old.glb', glb) : { path: 'attachments/parts/old.glb' },
  ] })
  write(root, 'version.json', { release: 'previous', manifest_sha256: manifest.sha256 })
  write(candidate, 'inventory.json', { files: [
    write(candidate, 'index.json', index('parts/next.glb', states, partPartial, placementPartial)), write(candidate, 'parts/next.glb', glb),
  ] })
  function writePreview(index) {
    write(candidate, 'inventory.json', { files: [
      write(candidate, 'index.json', index), write(candidate, 'parts/next.glb', glb),
    ] })
  }
  return { root, candidate, writePreview, run: () => verifyRollout(root, candidate), writePresetIndex(items) {
    writePreview({ schema: 1, items })
  } }
}

function speedFixture() {
  const doc = sceneDoc()
  doc.textures = [{ source: 0 }]
  const extras = doc.scenes[0].extras
  const row = { shape: 'rect', blend: 'additive', clearOnRestart: true, texture: 0, orientation: 15, offset: 0,
    count: 11, countVariation: 9, life: .05, lifeVariation: .15, speed: 0, speedVariation: 0,
    birthWindow: [7.263, 1000], duration: 1000, position: [0, 0, 0], rectSize: [.2, .1, .75],
    radius: 0, innerRadius: 0, range: 0, angleBase: 0, angleVariation: 0, color: [1, 1, 1],
    size: [1, 1], sizeVariation: [.5, .5], rotation: 0, rotationVariation: 0, spin: 0, alpha: 1,
    alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]], frames: [[0, 0, 1, 1, 0, 0, 1, 1]],
    speedModifier: { keys: [[0, 0, 4 / 3, 4 / 3], [.75, 1, 0, 0]], hold: [0, 0] },
    countSegments: { keys: [[0, 11, 0, 0]], hold: [0] },
    countVariationSegments: { keys: [[0, 9, 0, 0]], hold: [0] } }
  extras.wotbSpeedRates = { schema: 1, layers: [row] }
  extras.wotbPreviewSupport = { schema: 1, source: 'example.sc2', partial: true, actionPartial: false,
    unboundChannels: 0, particles: { requires_vehicle_speed: 1 } }
  const states = { battle: { scene: 0, speedPreview: true, partial: true }, shoot: { scene: 1 } }
  return { doc, row, states, extras, proof: extras.wotbPreviewSupport }
}

it('keeps point gravity limitations and atlas samplers bound to the scene', async () => {
  function point() {
    const { doc, extras, proof, row, states } = speedFixture()
    delete extras.wotbSpeedRates
    delete states.battle.speedPreview
    for (const key of ['speedModifier', 'countSegments', 'countVariationSegments']) delete row[key]
    doc.samplers = [{ wrapS: 33071, wrapT: 33071, minFilter: 9729, magFilter: 9729 }]
    doc.textures[0].sampler = 0
    proof.particles = { rendered: 1, requires_point_gravity_inputs: 1 }
    extras.ambientParticles = [Object.assign(row, {
      orientation: 1, frameFPS: 1, count: 70, countVariation: 0, prewarm: 2, birthWindow: [0, row.duration],
      pointGravity: { center: [0, 1, 0], radius: .5, power: [1, 1, 1], powerVariation: [0, 0, 0],
        spin: [0, 0, 0], spinVariation: [0, 0, 0] },
    })]
    return { doc, extras, proof, row, run: () => fixture(states, { doc }).run() }
  }
  await expect(point().run()).resolves.toMatchObject({ candidate: { support: { partial: 1 } } })
  for (const edit of [
    x => { x.proof.particles.requires_point_gravity_inputs = 2 },
    x => { delete x.proof.particles.requires_point_gravity_inputs; x.proof.partial = false },
    x => { delete x.extras.ambientParticles }, x => { x.row.birthWindow[1] = 15 },
    x => { x.doc.samplers[0].wrapT = 10497 }, x => { x.row.speed = 1 },
    x => { x.row.pointGravity.radius = -.5 }, x => { x.row.pointGravity.radius = 0 },
    x => { delete x.row.pointGravity.center }, x => { x.row.pointGravity.power[2] = null },
    x => { x.row.pointGravity.spin = [1, 2] }, x => { x.row.pointGravity.spinVariation[2] = -1 },
    x => { x.row.pointGravity.powerVariation[0] = 1e7 }, x => { x.row.lifeVariation = 3 },
    x => { delete x.row.frameFPS }, x => { x.row.frameFPS = 61 }, x => { x.row.randomFrameOnStart = true },
    x => { x.row.frames[0][6] = .5 }, x => { x.row.spinOverLife = [[0, 1]] },
    x => { x.row.constantForces = [{ mode: 1, power: [1, 1, 1], window: [0, 10] }] },
    x => { x.row.pointGravity.animation = { keys: [[0, 1, -5, 0], [1, 2, 0, 0]], hold: [0, 0] } },
  ]) {
    const state = point()
    edit(state)
    await expect(state.run()).rejects.toThrow()
  }
})

function detachedFixture() {
  const doc = sceneDoc()
  doc.images = [{ uri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQ52X9DwABkQEpCCro4QAAAABJRU5ErkJggg==' }]
  doc.textures = [{ source: 0, sampler: 0 }]
  doc.samplers = [{ wrapS: 33071, wrapT: 33071, minFilter: 9729, magFilter: 9729 }]
  const states = { battle: { scene: 0, partial: true }, shoot: { scene: 1 } }
  const extras = doc.scenes[0].extras
  const axis = v => ({ keys: [[0, v, 0, 0]], hold: [0] })
  const plan = { schema: 1, finish: .25, end: .1, gap: .05, direction: [axis(1), axis(0), axis(0)],
    variation: [0, 0, 1], poses: Array.from({ length: 15 }, (_, i) => [i / 60, 0, 0, 0, 0, 0, 1]) }
  const row = {
    shape: 'point', particles: true, detachedBurst: plan, position: [0, 0, 0], offset: 0, duration: .75,
    texture: 0, frames: [[0, 0, 1, 1, 0, 0, 1, 1]], blend: 'additive', color: [1, 1, 1], alpha: 1,
    count: 55, countVariation: 100, life: .25, lifeVariation: .25, repeatCount: 1, birthWindow: [0, .25],
    radius: 0, innerRadius: 0, angleBase: 0, angleVariation: 2 * Math.PI, range: .3, speed: .7, speedVariation: 1.8,
    size: [.03, .03], sizeVariation: [.12, .12], rotation: 0, rotationVariation: 0, spin: 0, spinVariation: 0,
    alphaOverLife: [[0, 1]], alphaSegments: axis(.8), sizeOverLife: [[0, 1], [1, 0]], sizeOverLifeY: [[0, 1]],
    velocityOverLife: [[0, 1], [1, .6]], stretchVelocity: [1, 0],
    constantForces: [{ mode: 2, power: [9, 0, 0], window: [0, .75] }],
  }
  const proof = { schema: 1, source: 'example.sc2', partial: true, actionPartial: false,
    unboundChannels: 0, particles: { requires_detached_burst_inputs: 1 } }
  extras.wotbPreviewSupport = proof
  extras.wotbDetachedRates = { schema: 1, layers: [row] }
  return { doc, extras, proof, row, plan, states, run: () => fixture(states, { doc }).run() }
}

it('binds every detached burst to its standalone scene, input gap and clamped atlas', async () => {
  await expect(detachedFixture().run()).resolves.toMatchObject({ candidate: { support: { partial: 1,
    particles: { requires_detached_burst_inputs: 1 } } } })
  for (const corrupt of [
    x => { delete x.extras.wotbDetachedRates },
    x => { x.extras.wotbDetachedRates.schema = 2 },
    x => { x.extras.wotbDetachedRates.layers = [] },
    x => { x.proof.particles.requires_detached_burst_inputs = 2 },
    x => { x.extras.wotbDetachedRates.layers = Array(17).fill(x.row); x.proof.particles.requires_detached_burst_inputs = 17 },
    x => { delete x.proof.particles.requires_detached_burst_inputs; x.proof.partial = false },
    x => { x.proof.partial = false }, x => { x.states.battle.partial = false },
    x => { x.doc.nodes[0].extras = { wotbDetachedRates: x.extras.wotbDetachedRates } },
    x => { x.doc.nodes[0].extras = { ambientParticles: [x.row] } },
    x => { x.extras.ambientParticles = [x.row] }, x => { x.extras.gunEffectEnd = 2 },
    x => { x.extras.wotbNestedRates = { schema: 1, layers: [x.row] } },
    x => { x.extras.wotbSpeedRates = { schema: 1, layers: [x.row] } },
    x => { x.row.mdVariant = 'snow' }, x => { delete x.row.detachedBurst }, x => { x.plan.schema = 2 },
    x => { x.plan.poses.pop() }, x => { x.plan.poses[1][6] = 2 }, x => { x.plan.direction.length = 1 },
    x => { x.plan.variation[0] = 1 }, x => { x.plan.direction[0].keys[0][3] = 1 },
    x => { x.plan.direction[0] = { keys: [[0, 1, -2, -2], [1, -1, 0, 0]], hold: [0, 0] } },
    x => { x.plan.direction[0] = { keys: [[0, 1, -8, 8], [1, 1, 0, 0]], hold: [0, 0] } },
    x => { x.plan.poses[1][0] = 1e7 }, x => { x.plan.gap = 1e7 }, x => { x.plan.end = .01 },
    x => { x.row.count = 1 }, x => { x.row.frames[0][2] = 1.01 }, x => { x.row.frames[0][4] = .1 },
    x => { x.row.speedModifier = {} }, x => { x.row.pivot = [1, 0] }, x => { delete x.row.velocityOverLife },
    x => { x.plan.variation[0] = -1 }, x => { x.plan.gap = -1 }, x => { x.plan.end = 0 },
    x => { x.row.duration = 1 }, x => { x.row.countVariation = .5 }, x => { x.row.repeatCount = 2 },
    x => { x.row.frames.push(x.row.frames[0]) }, x => { x.doc.samplers[0].wrapS = 10497 },
    x => { x.doc.samplers[0].minFilter = 9728 }, x => { x.doc.textures[0].source = 1 },
  ]) {
    const data = detachedFixture()
    corrupt(data)
    await expect(data.run()).rejects.toThrow()
  }
})

it('rejects mismatched evidence on another registration even when its placement is already partial', async () => {
  const { doc, states } = detachedFixture()
  const { run, writePreview } = fixture(states, { doc })
  const part = { slot: 'slot', anchor: null, source: 'example.sc2', file: 'parts/next.glb', states, matrix: Array(16).fill(0) }
  for (const change of [{ source: 'other.sc2' }, { partial: true, states: { ...states, battle: { scene: 0 } } }]) {
    const parts = [part, { ...part, slot: 'other', ...change }]
    writePreview({ schema: 1, items: [{ key: 'prop', placements: { 1: { parts, partial: true } } }] })
    await expect(run()).rejects.toThrow(/detached burst/i)
  }
})

it('matches every speed declaration to the GLB, including nonrepresentative mounts', async () => {
  const { doc, states } = speedFixture()
  const { run, writePreview } = fixture(states, { doc })
  await expect(run()).resolves.toMatchObject({ candidate: { scenes: 2, support: { partial: 1 } } })
  const part = { slot: 'slot', file: 'parts/next.glb', source: 'example.sc2', matrix: Array(16).fill(0), anchor: null, states }
  for (const speedPreview of [undefined, null, false, 1]) {
    const other = { ...part, slot: 'sibling', states: { ...states, battle: { ...states.battle, speedPreview } } }
    writePreview({ schema: 1, items: [{ key: 'prop', placements: { 1: { parts: [part, other] } } }] })
    await expect(run()).rejects.toThrow('Mismatched speed preview registration')
  }
})

it('rejects unproven speed clocks, masks, diagnostics and flags', async () => {
  for (const corrupt of [
    ({ extras }) => { delete extras.wotbSpeedRates },
    ({ extras }) => { extras.wotbSpeedRates.schema = 2 },
    ({ extras, proof, row }) => { extras.wotbSpeedRates.layers = Array(17).fill(row); proof.particles.requires_vehicle_speed = 17 },
    ({ extras }) => { delete extras.wotbPreviewSupport },
    ({ proof }) => { proof.particles.requires_vehicle_speed = 2 },
    ({ proof }) => { proof.partial = false },
    ({ states }) => { states.shoot.speedPreview = true },
    ({ states }) => { states.shoot.speedPreview = false },
    ({ doc }) => { doc.nodes[0].extras = { wotbSpeedRates: { schema: 1, layers: [] } } },
    ({ row }) => { row.frames = [] },
    ({ row }) => { row.size[1] = -1 },
    ({ row }) => { row.orientation = 16 },
    ({ row }) => { row.texture = 7 },
    ({ row }) => { row.birthWindow = [5, 4] },
    ({ row }) => { row.repeatCount = 1 },
    ({ row }) => { row.speedModifier.keys[0][2]++ },
    ({ row }) => { row.countVariationSegments.keys[0][1]++ },
    ({ row }) => { row.countSegments.keys.push([1, 2, 0, 0]); row.countSegments.hold.push(0) },
  ]) {
    const sample = speedFixture()
    corrupt(sample)
    await expect(fixture(sample.states, sample).run()).rejects.toThrow()
  }
})

it('checks the rollback manifest and every scene of a consolidated replacement', async () => {
  const { run, candidate, root } = fixture({ battle: { scene: 0 }, shoot: { scene: 1 } })
  expect(await run()).toMatchObject({
    status: 'compatible', rollback: { release: 'previous', states: 1 },
    candidate: { files: 1, states: 2, scenes: 2, clips: 2 },
  })
  // Index-only checks allow a manifest without local rollback binaries.
  // Comparing both renderers must validate the old bytes before opening Chrome.
  writeFileSync(join(root, 'attachments/parts/old.glb'), 'wrong rollback')
  await expect(verifyRollout(root, candidate, 'both')).rejects.toThrow('Inventory mismatch')
  writeFileSync(join(candidate, 'parts/next.glb'), 'wrong file')
  await expect(run()).rejects.toThrow('Inventory mismatch')
})

it.each(['nested', 'paths'])('requires visible contributions at every %s sampling time', async kind => {
  const { root, candidate } = fixture({ battle: { scene: 0 }, shoot: { scene: 1 } })
  for (const [samples, changed, status] of [[3, 1, 'review'], [0, 0, 'review'], [3, 3, 'compatible']]) {
    render.mockResolvedValueOnce({ noDraw: [], missingRates: [], nested: [], paths: [], history: [],
      [kind]: [{ samples, changed }] })
    expect((await verifyRollout(root, candidate, true)).status).toBe(status)
  }
})

it('flags newly partial entries and refuses lost, ambiguous or misdirected selectors', async () => {
  const { run, root } = fixture({ battle: { scene: 0, partial: true }, shoot: { scene: 1 } })
  expect(await run()).toMatchObject({ status: 'review', newPartial: { 'prop/battle': 1 } })
  writeFileSync(join(root, 'attachments/index.json'), '{}')
  await expect(run()).rejects.toThrow('Inventory mismatch')
  await expect(fixture({ shoot: { scene: 1 } }).run()).rejects.toThrow('Lost selectable state')
  await expect(fixture({ battle: { file: 'a.glb', scene: 1 } }).run()).rejects.toThrow('Ambiguous')
  await expect(fixture({ battle: { scene: 2 } }).run()).rejects.toThrow('Invalid scene index')
})

it('compares every selectable replacement against the legacy default, without counting that default twice', async () => {
  const states = { battle: { scene: 0, partial: true }, garage: { scene: 1, partial: false } }
  for (const partPartial of [undefined, true]) {
    const report = await fixture(states, { legacyStatic: true, partPartial }).run()
    expect(report.status).toBe('review')
    expect(report.newPartial).toEqual({ 'prop/battle': 1 })
    expect(report.fromStatic).toEqual({ 'prop/battle': 1 })
  }
  const inherited = await fixture(states, { legacyStatic: true, legacyPartial: true }).run()
  expect(inherited.status).toBe('compatible')
  expect(inherited.newPartial).toEqual({})
  const placement = await fixture(states, { legacyStatic: true, placementPartial: true }).run()
  expect(placement.newPartial).toEqual({ 'prop/battle': 1, 'prop/garage': 1 })
})

it('distinguishes new limited states from regressions and respects explicit full support', async () => {
  const states = { battle: { scene: 0, partial: false }, shoot: { scene: 1, partial: true } }
  const report = await fixture(states, { partPartial: true }).run()
  expect(report.status).toBe('review')
  expect(report.newPartial).toEqual({})
  expect(report.addedPartial).toEqual({ 'prop/shoot': 1 })
  expect(report.fromStatic).toEqual({})
  states.shoot.partial = false
  const restored = await fixture(states, { legacyStatic: true, partPartial: true }).run()
  expect(restored.status).toBe('compatible')
})

it('matches clip targets by node identity and rejects a second owner or a missing list', () => {
  const doc = sceneDoc()
  const scenes = new Set([0, 1])
  doc.animations[1].channels[0].target.node = 0
  expect(() => verifySceneBindings(doc, scenes)).toThrow('outside scene')
  doc.scenes[1].extras.wotbPreviewAnimations = [0]
  expect(() => verifySceneBindings(doc, scenes)).toThrow('shared across scenes')
  delete doc.scenes[1].extras.wotbPreviewAnimations
  expect(() => verifySceneBindings(doc, scenes)).toThrow('Invalid animation list')
})

it('reports optional source diagnostics without treating unsupported layers as supported', () => {
  const support = { schema: 1, source: 'a.sc2', partial: true, actionPartial: false, unboundChannels: 0,
    particles: { rendered_inherited_socket: 4, unsupported_nested_emitter: 2 } }
  const part = { source: 'a.sc2', states: { battle: { partial: true } } }
  const collect = (row, state = 'battle') => {
    const summary = { scenes: 0, partial: 0, unboundChannels: 0, particles: Object.create(null) }
    collectSupport(summary, row, part, state)
    return summary
  }
  expect(collect(undefined).scenes).toBe(0)
  expect(collect(support)).toMatchObject({ scenes: 1, partial: 1, particles: support.particles })
  expect(() => collect(support, 'garage')).toThrow('Missing index')
  expect(() => collect({ ...support, partial: false })).toThrow('Inconsistent')
  expect(() => collect({ ...support, source: 'other' })).toThrow('source')
  expect(() => collect({ ...support, particles: { bad: -1 } })).toThrow('count')
})

it('requires an unambiguous cue and the source duration for frame restart pairs', () => {
  const doc = sceneDoc()
  const clip = doc.animations[0]
  clip.extras = { wotbMotionClock: { duration: 3, playbackRate: 2, rewindOnFinish: false } }
  clip.samplers = [{ input: 0 }]
  doc.accessors = [{ max: [2] }]
  const cue = { at: 0, repeats: 1, frameOffset: .5, restartFrame: 1 }
  doc.scenes[0].extras.wotbAttachmentMotion = { same: [cue] }
  const verify = () => verifySceneBindings(doc, [0, 1]).motion
  expect(verify()).toMatchObject({ located: 1, restarted: 1 })
  cue.restartFrame = 3
  expect(verify).toThrow('Invalid motion cue')
  cue.restartFrame = 1
  delete clip.extras.wotbMotionClock
  expect(verify).toThrow('Invalid motion cue')
  clip.name = 'other'
  expect(verify).toThrow('missing motion cue owner')
})

it('matches every declared DVAF target and channel to actual glTF writes', () => {
  const doc = sceneDoc()
  const scenes = new Set([0, 1])
  const clip = doc.animations[0]
  clip.channels[0].target.path = 'rotation'
  const track = { uid: 'head', paths: ['rotation'], targets: [0] }
  clip.extras = { wotbMotionBinding: { schema: 1, owners: 1, unboundOwners: 0, tracks: [track] } }
  const proof = verifySceneBindings(doc, scenes)
  expect(proof.motion.tracks).toBe(1)
  expect(proof.motion.boundChannels).toBe(1)
  for (const bad of [{ uid: '' }, { targets: [1] }, { targets: [0, 0] }, { paths: ['translation'] },
    { paths: ['rotation', 'rotation'] }]) {
    clip.extras.wotbMotionBinding.tracks = [{ ...track, ...bad }]
    expect(() => verifySceneBindings(doc, scenes)).toThrow()
  }
  clip.extras.wotbMotionBinding.tracks = [track, { uid: 'missing', paths: ['scale'], targets: [] }]
  expect(verifySceneBindings(doc, scenes).motion.unboundChannels).toBe(1)
})

it('derives unused tracks from complete owner skins, refusing a consistent but misdirected channel', () => {
  const doc = sceneDoc()
  doc.scenes[0].nodes.push(2, 3, 4)
  doc.nodes.push({ mesh: 0, skin: 0 }, { mesh: 0, skin: 1 }, { name: 'unanimated' })
  doc.meshes = [{}]
  doc.skins = [{ joints: [0, 4], extras: { wotbJointUids: ['arm', 'rest'] } },
    { joints: [3], extras: { wotbJointUids: ['arm'] } }]
  const clip = doc.animations[0]
  const tracks = [{ uid: 'arm', targets: [0, 3], paths: ['rotation'] },
    { uid: 'inactive', targets: [], paths: ['scale', 'translation'] }]
  clip.extras = { wotbMotionBinding: { schema: 2, owners: 2, unboundOwners: 0, skins: [0, 1], tracks } }
  clip.channels = tracks[0].targets.map(node => ({ target: { node, path: 'rotation' } }))
  const verify = () => verifySceneBindings(doc, [0, 1]).motion
  expect(verify()).toMatchObject({ outsideSkinChannels: 2, unboundChannels: 0, boundChannels: 2 })
  tracks[1].nonFiniteOutside = ['scale']
  expect(verify().nonFiniteOutside).toBe(1)
  tracks[0].nonFiniteOutside = ['rotation']
  expect(verify).toThrow('Invalid excluded motion samples')
  delete tracks[0].nonFiniteOutside
  delete tracks[1].nonFiniteOutside
  const uids = doc.skins[0].extras.wotbJointUids
  for (const bad of [undefined, ['arm'], ['arm', 'arm'], ['rest', 'arm'], ['arm', 'inactive'], ['a', 'b']]) {
    doc.skins[0].extras.wotbJointUids = bad
    expect(verify).toThrow()
  }
  doc.skins[0].extras.wotbJointUids = uids
  doc.skins[0].joints[1] = 1
  expect(verify).toThrow('Invalid motion joint')
  doc.skins[0].joints[1] = 4
  doc.nodes[3].skin = 0
  expect(verify).toThrow('inventory')
  doc.nodes[3].skin = 1
  tracks[0].targets[0] = 4
  clip.channels[0].target.node = 4
  expect(verify).toThrow('Wrong motion joint binding')
})

it('requires an explicit partial flag on each destroyed-idle registration before applying preset defaults', async () => {
  const states = { destroyed: { scene: 0 }, 'destroyed-idle': { scene: 1, partial: true } }
  const { candidate, writePresetIndex } = fixture(states)
  const preview = { file: 'parts/next.glb', partial: true, states }
  expect(presetStates(preview)).toEqual([
    ['destroyed', { scene: 0, partial: true }], ['destroyed-idle', { scene: 1, partial: true }],
  ])
  for (const row of [{ scene: 1 }, { scene: 1, partial: false }]) {
    const other = { ...preview, states: { ...states, 'destroyed-idle': row } }
    expect(() => presetStates(other)).toThrow('destroyed-idle requires explicit partial')
    writePresetIndex([{ key: 'A', presets: { 1: { preview }, 2: { preview: other } } }])
    await expect(verifyCamouflage(candidate)).rejects.toThrow('destroyed-idle requires explicit partial')
  }
})

it('validates the scene set of every shared camouflage registration and keeps export errors visible', async () => {
  const { candidate, writePresetIndex } = fixture({ garage: { scene: 0 }, battle: { scene: 1 } })
  const preview = { file: 'parts/next.glb', states: { garage: { scene: 0 }, battle: { scene: 1, partial: true } } }
  writePresetIndex([{ key: 'A', presets: { 1: { preview }, 2: { preview } } }, { key: 'B', presets: { 3: { preview: { error: 'absent' } } } }])
  expect(await verifyCamouflage(candidate)).toMatchObject({ status: 'review', registrations: 3, files: 1, scenes: 2,
    partial: 2, failed: [{ key: 'B', tank: '3', error: 'absent' }] })
  writePresetIndex([{ key: 'A', presets: { 1: { preview }, 2: { preview: { file: preview.file } } } }])
  await expect(verifyCamouflage(candidate)).rejects.toThrow('Unreferenced scene')
  writePresetIndex([])
  await expect(verifyCamouflage(candidate)).rejects.toThrow('No camouflage presets')
})

it('rechecks empty garage parts on the same anchor and keeps the actual companion transforms', () => {
  const part = { file: 'a.glb', anchor: 'turret_01', states: { garage: { scene: 0 }, battle: { scene: 1 } } }
  const extra = { file: 'b.glb', anchor: part.anchor, hangarOnly: true, matrix: [2, 3, 4] }
  const other = { ...extra, file: 'c.glb', anchor: 'turret_02' }
  const mounts = [{ key: 'set', tank: 11, parts: [part, extra, other], part }]
  const row = { file: part.file, scene: 0, state: 'garage' }
  const samples = companionSamples([row], [...mounts, ...mounts])
  expect(samples).toHaveLength(1)
  expect(samples[0].assembly).toEqual([part, extra])
  expect(companionSamples([{ ...row, state: 'battle', scene: 1 }], mounts)).toEqual([])
  expect(companionSamples([{ ...row, scene: 2 }], mounts)).toEqual([])
})

it('verifies each shared preset declaration against the same source and counts physical diagnostics once', async () => {
  const doc = sceneDoc()
  const states = { garage: { scene: 0, partial: true }, battle: { scene: 1 } }
  for (const [i, scene] of doc.scenes.entries()) {
    scene.extras.wotbCosmeticsPartial = i === 0
    scene.extras.wotbPreviewSupport = { schema: 1, source: 'body.sc2', partial: i === 0,
      actionPartial: false, unboundChannels: 0, particles: { rendered: 8, unsupported: i === 0 ? 2 : 0 } }
  }
  const { candidate, writePresetIndex } = fixture(states, { doc })
  const preview = { file: 'parts/next.glb', source: 'body.sc2', states }
  const write = other => writePresetIndex([{ key: 'A', presets: { 1: { preview }, 2: { preview: other } } }])
  write(preview)
  expect(await verifyCamouflage(candidate)).toMatchObject({
    registrations: 2, partial: 2, support: { partial: 1, scenes: 2, particles: { rendered: 16, unsupported: 2 } },
    limitations: [{ file: 'parts/next.glb', scene: 0, state: 'garage', source: 'body.sc2',
      actionPartial: false, unboundChannels: 0, particles: { unsupported: 2 } }],
  })
  write({ ...preview, source: 'other.sc2' })
  await expect(verifyCamouflage(candidate)).rejects.toThrow('Invalid preset support source')
  write({ ...preview, states: { ...states, garage: { scene: 0 } } })
  await expect(verifyCamouflage(candidate)).rejects.toThrow('Inconsistent preset index')
})

it('renders a consolidated preset once and includes browser-only limitations', async () => {
  const { candidate, writePresetIndex } = fixture({ garage: { scene: 0 }, battle: { scene: 1 } })
  const preview = { file: 'parts/next.glb', states: { garage: { scene: 0 }, battle: { scene: 1 } } }
  writePresetIndex([{ key: 'A', presets: { 1: { preview }, 2: { preview } } }])
  for (const partial of [0, 1]) {
    render.mockResolvedValueOnce({ partial, noDraw: [], missingRates: [], nested: [], paths: [], history: [] })
    const result = await verifyCamouflage(candidate, true)
    expect(result.status).toBe(partial ? 'review' : 'verified')
    expect(render.mock.lastCall[0].map(sample => sample.state)).toEqual(['garage', 'battle'])
  }
})

it('keeps a curve with no visible pixel contribution in review even after submission', async () => {
  const { root, candidate } = fixture({ battle: { scene: 0 }, shoot: { scene: 1 } })
  for (const changed of [0, 2]) {
    render.mockResolvedValueOnce({ partial: 0, noDraw: [], missingRates: [], nested: [], paths: [], history: [],
      rateBirths: [{ samples: 2, changed, births: 6, isolated: { changed: 2 },
        occlusion: [{ at: .24, oppositeVisible: true }] }] })
    expect((await verifyRollout(root, candidate, true)).status).toBe(changed ? 'compatible' : 'review')
  }
})

it('requires a birth observation for every layer even when another layer has many samples', async () => {
  const { root, candidate } = fixture({ battle: { scene: 0 }, shoot: { scene: 1 } })
  for (const key of ['meshBirths', 'spriteBirths']) {
    for (const other of [0, 1]) {
      render.mockResolvedValueOnce({ partial: 0, noDraw: [], missingRates: [], nested: [], paths: [], history: [],
        [key]: [{ layers: 2, checks: 7 + other, layerChecks: [7, other] }] })
      expect((await verifyRollout(root, candidate, true)).status).toBe(other ? 'compatible' : 'review')
    }
  }
})

it('requires review for undeclared or unaccounted runtime limitations even with all draws present', async () => {
  const output = { partial: 1, noDraw: [], missingRates: [], nested: [], paths: [], history: [] }
  const partialScenes = [{ file: 'parts/next.glb', scene: 0, state: 'battle' }]
  for (const runtime of [output, { ...output, partialScenes }]) {
    const { root, candidate } = fixture({ battle: { scene: 0 }, shoot: { scene: 1 } })
    render.mockResolvedValueOnce(runtime)
    expect((await verifyRollout(root, candidate, true)).status).toBe('review')
  }
  const { root, candidate } = fixture({ battle: { scene: 0, partial: true }, shoot: { scene: 1 } },
    { legacyPartial: true })
  render.mockResolvedValueOnce({ ...output, partialScenes })
  const inherited = await verifyRollout(root, candidate, true)
  expect(inherited.status).toBe('compatible')
  expect(inherited.rendering.partialScenes).toEqual(partialScenes)
})

it.each(['AB', 'BA'])('audits every registration of the same scene in order %s', async order => {
  const { root, candidate } = fixture({ battle: { scene: 0 }, shoot: { scene: 1, partial: false } },
    { shared: [...order] })
  const response = file => ({
    partial: 1, noDraw: [], missingRates: [], nested: [], paths: [], history: [],
    partialScenes: [{ file, scene: 0, state: 'battle' }],
  })
  render.mockResolvedValueOnce(response('parts/old.glb')).mockResolvedValueOnce(response('parts/next.glb'))
  const report = await verifyRollout(root, candidate, 'both')
  expect(report.status).toBe('review')
  expect(report.newPartial).toEqual({})
  expect(report.addedPartial).toEqual({})
  expect(render.mock.lastCall[0]).toHaveLength(2)
  const [scene] = report.runtime.scenes
  expect(scene.references).toBe(2)
  expect(scene.registrations.find(r => r.slot === 'A')).toMatchObject({ declared: true, review: false })
  expect(scene.registrations.find(r => r.slot === 'B')).toMatchObject({
    declared: false, review: true, rollback: { file: 'parts/old.glb', partial: true, declared: false },
  })
})

it('keeps one scenery digest per shared map, rejects swapped content and unregistered IDs', () => {
  const { candidate } = fixture({})
  const directory = join(candidate, 'parts')
  const input = join(candidate, 'maps.json')
  writeFileSync(input, JSON.stringify({ client: 'fixture', maps: { 2: 'next/one.sc2', 3: 'next/two.sc2', 4: '../other.sc2' } }))
  const { previous, samples } = openMapExamples(directory, [input, '2', '3'])
  expect(previous.files.size).toBe(1)
  expect(samples.map(s => s.id)).toEqual([2, 3])
  expect(samples[0].sha256).toBe(samples[1].sha256)
  for (const ids of [['4'], ['5'], ['3', '3']]) expect(() => openMapExamples(directory, [input, ...ids])).toThrow()
  writeFileSync(join(directory, 'next.glb'), 'wrong')
  expect(() => previous.verified('next.glb')).toThrow('Inventory mismatch')
})

it('checks garage anchor, effect ownership, coverage diagnostics and old static scenes', async () => {
  const anchor = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }
  const doc = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0], extras: { garageId: 'main', anchor } }],
    nodes: [{ extras: { ambientSprites: [{ name: 'sky' }] } }] }
  const { candidate, writePreview } = fixture({}, { doc })
  const change = edit => writePreview({ schema: 1, default: 'main', scenes: [{ id: 'main', file: 'parts/next.glb', anchor, ...edit }] })
  change({})
  expect((await verifyGarages(candidate)).status).toBe('verified')
  change({ missingTextures: ['missing'] })
  expect((await verifyGarages(candidate)).status).toBe('review')
  change({ scenePlayback: { clips: 0, effects: { ambientSprites: 1 }, visibleMotions: 1 } })
  expect((await verifyGarages(candidate)).status).toBe('review')
  change({ scenePlayback: { clips: 0, effects: {} } })
  await expect(verifyGarages(candidate)).rejects.toThrow()
  change({ anchor: { ...anchor, scale: [1, 2, 3] } })
  await expect(verifyGarages(candidate)).rejects.toThrow()
})

const previous = x => {
  const value = new Float64Array([x])
  new BigUint64Array(value.buffer)[0]--
  return value[0]
}

it.each([43, 49])('checks the exact closing tick with an independent %i/s speed reference', rate => {
  const last = rate / 64
  const row = {
    countVariation: 0, birthWindow: [0, .25],
    speedModifier: { keys: [[0, 0, 1 / last, 1 / last], [last, 1, 0, 0]], hold: [0, 0] },
    countSegments: { keys: [[0, rate, 0, 0]], hold: [0] },
    countVariationSegments: { keys: [[0, 0, 0, 0]], hold: [0] },
  }
  const times = [2, 4, 6, 8, 10, 12, 14, 15].map(i => i / 60)
  expect(referenceSpeedBirths(row, 25)).toEqual(times)
  expect(referenceSpeedBirths(row, previous(25))).toEqual(times.slice(0, -1))
  expect(referenceSpeedBirths({ ...row, birthWindow: [0, previous(.25)] }, 25)).toEqual(times.slice(0, -1))
  expect(referenceSpeedBirths(row, 0)).toEqual([])
  expect(referenceSpeedBirths({ ...row, birthWindow: [1 / 60, 16 / 60] }, -25))
    .toEqual([3, 5, 7, 9, 11, 13, 15, 16].map(i => i / 60))
})

function referenceRow(keys, cutoff = .5, hold = keys.map(() => 0)) {
  return {
    countVariation: 0, birthWindow: [0, .25],
    countSegments: { keys, hold },
    speedModifier: { keys: [[0, 0, 1 / cutoff, 1 / cutoff], [cutoff, 1, 0, 0]], hold: [0, 0] },
    countVariationSegments: { keys: [[0, 0, 0, 0]], hold: [0] },
  }
}

it.each([
  [10, 25, .75, [7, 12, 15]],
  [12, 27, .5, [5, 8, 11, 13, 15]],
  [43, 43, 43 / 64, [2, 4, 6, 8, 10, 12, 14, 15]],
  [49, 49, 49 / 64, [2, 4, 6, 8, 10, 12, 14, 15]],
])('checks the independent multikey reference from %i to %i', (from, to, cutoff, ticks) => {
  const line = last => {
    const slope = (last - from) / .25
    return referenceRow([[0, from, slope, slope], [.25, last, 0, 0]], cutoff)
  }
  const times = ticks.map(i => i / 60)
  expect(referenceSpeedBirths(line(to), 25)).toEqual(times)
  expect(referenceSpeedBirths(line(to), -25)).toEqual(times)
  expect(referenceSpeedBirths(line(to), previous(25))).toEqual(times.slice(0, -1))
  expect(referenceSpeedBirths(line(previous(to)), 25)).toEqual(times.slice(0, -1))
})

it('compares held keys with the exact tick and honors the last key at equality', () => {
  // The binary64 value .1 is just after 6/60. The final key at .25 is exactly 15/60.
  const row = referenceRow([[0, 60, 0, 0], [.1, 0, 0, 0], [.25, 60, 0, 0]], .5, [1, 1, 0])
  expect(referenceSpeedBirths(row, 25)).toEqual([1, 2, 3, 4, 5, 6, 15].map(i => i / 60))
})

it('integrates cubic rates with signed controls and truncates negative credit toward zero', () => {
  const smooth = referenceRow([[0, 12, 0, 0], [.25, 27, 0, 0]])
  expect(referenceSpeedBirths(smooth, 25)).toEqual([5, 8, 11, 13, 15].map(i => i / 60))
  // Controls -60, -60 give -180*i*(15-i)/225. After 15 ticks the credit is -448 mod 60.
  const dip = referenceRow([[0, 0, -720, 720], [.25, 0, 0, 0], [.26, 40, 0, 0]], .5, [0, 1, 0])
  expect(referenceSpeedBirths({ ...dip, birthWindow: [0, .4] }, 25))
    .toEqual([18, 19, 21, 22, 24].map(i => i / 60))
})

it('keeps every bit of the variation draw and does not round a lower input up to a birth', () => {
  // The first draw is 2328593439/2^32. Only the first of the two ticks has a variation.
  const base = 30 - 15 * 2328593439 / 2 ** 33
  const row = { ...referenceRow([[0, base, 0, 0]]), birthWindow: [0, 2 / 60], countVariation: 15 }
  const withDraw = width => ({ ...row, countVariationSegments: {
    keys: [[0, width, 0, 0], [1 / 32, 0, 0, 0]], hold: [1, 0],
  } })
  expect(referenceSpeedBirths(withDraw(15), 25)).toEqual([2 / 60])
  expect(referenceSpeedBirths(withDraw(previous(15)), 25)).toEqual([])
})

it('keeps the original draw index when variation starts after a deterministic segment', () => {
  const row = {
    ...referenceRow([[0, 10, 60, 60], [.25, 25, 0, 0]], .75),
    birthWindow: [0, .5], countVariation: 15,
    countVariationSegments: { keys: [[0, 0, 0, 0], [.26, 15, 0, 0]], hold: [1, 0] },
  }
  expect(referenceSpeedBirths(row, 25)).toEqual([7, 12, 15, 18, 22, 24, 27, 30].map(i => i / 60))
})

it('keeps the carry across successive linear spans and a rounded secant', () => {
  const row = referenceRow([[0, 6, 4 / 3, 4 / 3], [.75, 7, 12, 12], [1, 10, 0, 0]])
  expect(referenceSpeedBirths({ ...row, birthWindow: [0, 1] }, 25))
    .toEqual([10, 20, 29, 38, 46, 54, 60].map(i => i / 60))
})
