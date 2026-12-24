import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { collectSupport, companionSamples, verifyRollout, verifySceneBindings, verifyCamouflage } from './verify-attachment-rollout.mjs'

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

function fixture(states, { legacyStatic, legacyPartial, partPartial, placementPartial, shared } = {}) {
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
  const legacy = index('parts/old.glb', shared ? { battle: { scene: 0 }, shoot: { scene: 1, partial: false } } : legacyStatic ? undefined : { battle: { file: 'parts/old.glb' } }, legacyPartial)
  const json = Buffer.from(JSON.stringify(sceneDoc()))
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
  return { root, candidate, run: () => verifyRollout(root, candidate), writePresetIndex(items) {
    write(candidate, 'inventory.json', { files: [
      write(candidate, 'index.json', { schema: 1, items }), write(candidate, 'parts/next.glb', glb),
    ] })
  } }
}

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
