import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { collectSupport, verifyRollout, verifySceneBindings } from './verify-attachment-rollout.mjs'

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

function fixture(states, { legacyStatic, legacyPartial, partPartial, placementPartial } = {}) {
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
    return { schema: 1, gameVersion: 'fixture', items: [{ key: 'prop', placements: { 1: { parts: [part], partial: placementFlag } } }] }
  }
  const legacy = index('parts/old.glb', legacyStatic ? undefined : { battle: { file: 'parts/old.glb' } }, legacyPartial)
  const manifest = write(root, 'manifest.json', { files: [
    write(root, 'attachments/index.json', legacy), { path: 'attachments/parts/old.glb' },
  ] })
  write(root, 'version.json', { release: 'previous', manifest_sha256: manifest.sha256 })
  const json = Buffer.from(JSON.stringify(sceneDoc()))
  const glb = Buffer.alloc(20 + Math.ceil(json.length / 4) * 4, 32)
  glb.write('glTF')
  glb.writeUInt32LE(2, 4)
  glb.writeUInt32LE(glb.length, 8)
  glb.writeUInt32LE(glb.length - 20, 12)
  glb.write('JSON', 16)
  json.copy(glb, 20)
  write(candidate, 'inventory.json', { files: [
    write(candidate, 'index.json', index('parts/next.glb', states, partPartial, placementPartial)), write(candidate, 'parts/next.glb', glb),
  ] })
  return { root, candidate, run: () => verifyRollout(root, candidate) }
}

it('checks the rollback manifest and every scene of a consolidated replacement', async () => {
  const { run, candidate, root } = fixture({ battle: { scene: 0 }, shoot: { scene: 1 } })
  expect(await run()).toMatchObject({
    status: 'compatible', rollback: { release: 'previous', states: 1 },
    candidate: { files: 1, states: 2, scenes: 2, clips: 2 },
  })
  // Index-only checks allow a manifest without local rollback binaries.
  // Comparing both renderers must validate the old bytes before opening Chrome.
  mkdirSync(join(root, 'attachments/parts'))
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
