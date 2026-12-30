import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Document, NodeIO } from '@gltf-transform/core'
import { afterEach, expect, it, vi } from 'vitest'
import { compareCamouflageHost, namedCamouflageChanges } from './verify-camouflage-host.mjs'

import { Bone, Group } from 'three'
import { createAppearanceScene } from '../src/scene/tankViewer/appearanceScene.ts'
import { measureCamouflageHost, poseChecker } from './browser-fixtures/camouflage-host.js'

vi.mock('../src/scene/tankViewer/appearanceScene.ts', () => ({ createAppearanceScene: vi.fn() }))

const render = vi.hoisted(() => vi.fn())
vi.mock('./browser-attachment-rollout.mjs', () => ({ renderLocal: render }))

const roots = []
afterEach(() => {
  render.mockReset()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function index(states) {
  const preview = { file: 'paint.glb', states }
  return { schema: 1, items: [{ key: 'finish', presets: { 7: { preset: 'base', preview } } }] }
}

it('rejects common-mode frozen poses, missing joints and ambiguous names', () => {
  const joint = { userData: { name: 'door' }, position: { toArray: () => [0, 0, 0] } }
  const channels = [{ name: 'door', property: 'position', rest: [0, 0, 0], reveal: [1, 0, 0] }]
  const verify = poseChecker([joint], channels)
  expect(() => verify('rest')).not.toThrow()
  expect(() => verify('reveal')).toThrow(/Turret pose mismatch/)
  expect(() => poseChecker([], channels)('rest')).toThrow(/Turret pose mismatch/)
  expect(() => poseChecker([joint, joint], channels)('rest')).toThrow(/Turret pose mismatch/)
  const rotation = { userData: { name: 'spin' }, quaternion: { toArray: () => [0, 0, 0, -1] } }
  const expected = [{ name: 'spin', property: 'quaternion', rest: [0, 0, 0, 1] }]
  expect(() => poseChecker([rotation], expected)('rest')).not.toThrow()
})

it('compares explicit state names and tank presets even if the scene indices moved', () => {
  const old = index({ battle: { scene: 0 }, shoot: { scene: 1, partial: true } })
  const next = index({ garage: { scene: 0, partial: true }, battle: { scene: 1 }, shoot: { scene: 2 } })
  next.items[0].presets[7].preview.partial = true
  expect(namedCamouflageChanges(old, next).map(c => c.state)).toEqual(['battle'])
  expect(namedCamouflageChanges(index(undefined), next)).toEqual([])
  next.items[0].presets[7].preset = 'other'
  expect(() => namedCamouflageChanges(old, next)).toThrow(/Changed preset/)
  old.items.push(old.items[0])
  expect(() => namedCamouflageChanges(old, next)).toThrow(/duplicate/)
})

// Keep a visible peer alive while loading, seeking and disposing the other
// release. A transient write that is undone on the next tick must still fail.
function hosts(fault) {
  const live = new Set()
  let peak = 0
  vi.mocked(createAppearanceScene).mockImplementation(deps => {
    const model = new Group(), bone = new Bone()
    model.add(bone)
    deps.getScene().add(model)
    const peer = [...live][0]
    live.add(bone)
    peak = Math.max(peak, live.size)
    return {
      async select() {
        if (peer && fault === 'load') peer.position.z = 1
        return {}
      },
      getVisualModel: () => model,
      show(time) {
        if (peer && fault === 'load') peer.position.z = 0
        model.visible = deps.paintAllowed()
        bone.position.set(time + (time >= 1 ? deps.getTurretDeg() : 0), 0, 0)
        if (peer && fault === 'seek') peer.position.z = time === 1.1 ? 1 : 0
        if (peer && fault === 'shared') bone.position.z = peer.position.x
        if (!peer && live.size === 1 && peak === 2 && fault === 'resume' && time === 8) bone.position.z = 1
      },
      dispose() {
        live.delete(bone)
        if (peer && fault === 'dispose') peer.position.z = 1
        if (peer && fault === 'replace') peer.parent.add(peer.clone()).remove(peer)
        if (peer && fault === 'detach') peer.parent.removeFromParent()
      },
    }
  })
  const input = { start: 0, early: .3, turn: .5, hidden: 1.1, reveal: 2.25, later: 8, angleDeg: -100 }
  const preview = { channels: [], file: 'paint.glb' }
  const run = () => measureCamouflageHost({ tank: 7, key: 'x', state: 'battle', input, previous: preview, candidate: preview })
  return { run, live, peak: () => peak }
}

it('keeps each release live through the other release’s load, seeks and disposal', async () => {
  const { run, live, peak } = hosts()
  const pair = await run()
  expect(peak()).toBe(2)
  for (const result of [pair.previous, pair.candidate]) expect(result.isolationChecks).toBe(7)
  expect(live.size).toBe(0)
})

it.each(['load', 'seek', 'shared', 'dispose', 'resume', 'replace', 'detach'])('detects cross-release interference on %s', async fault => {
  const { run, live } = hosts(fault)
  await expect(run()).rejects.toThrow(/isolation/i)
  expect(live.size).toBe(0)
})

it('accepts a signed angle without changing the default or guessing invalid inputs', async () => {
  const { root, candidate } = await packages()
  render.mockImplementation(([sample]) => {
    expect(sample.input.angleDeg).toEqual(-100)
    return [{ previous: {}, candidate: {} }]
  })
  expect((await compareCamouflageHost(root, candidate, -100)).syntheticInput.angleDeg).toBe(-100)
  for (const angle of [181, -181, NaN, Infinity, '0']) {
    await expect(compareCamouflageHost(root, candidate, angle)).rejects.toThrow('Invalid turret angle')
  }
  expect(render).toHaveBeenCalledTimes(1)
})

async function packages() {
  const root = mkdtempSync(join(tmpdir(), 'paint-host-'))
  roots.push(root)
  const candidate = join(root, 'candidate'), legacy = join(root, 'camouflage')
  mkdirSync(legacy)
  mkdirSync(candidate)
  function save(folder, path, value) {
    const bytes = Buffer.from(value instanceof Uint8Array ? value : JSON.stringify(value))
    writeFileSync(join(folder, path), bytes)
    return { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  }
  async function model(partial) {
    const doc = new Document()
    doc.createScene().setExtras({ wotbCosmeticsPartial: partial })
    return new NodeIO().writeBinary(doc)
  }
  const manifest = save(root, 'manifest.json', { files: [
    save(root, 'camouflage/index.json', index({ battle: { scene: 0, partial: false } })),
    save(root, 'camouflage/paint.glb', await model(false)),
  ] })
  save(root, 'version.json', { release: 'legacy', manifest_sha256: manifest.sha256 })
  save(candidate, 'inventory.json', { files: [
    save(candidate, 'index.json', index({ battle: { scene: 0, partial: true } })),
    save(candidate, 'paint.glb', await model(true)),
  ] })
  return { root, candidate, legacy }
}

it('keeps the two bodies separate and retains the review decision for any observation', async () => {
  const { root, candidate } = await packages()
  render.mockImplementationOnce(async ([sample], files, read) => {
    const bytes = side => read(files.get('/camouflage/' + sample[side].file))
    expect(bytes('previous')).not.toEqual(bytes('candidate'))
    return [{ previous: { angleResponse: 0 }, candidate: { angleResponse: 9 } }]
  })
  const report = await compareCamouflageHost(root, candidate)
  expect(report.status).toBe('review')
  expect(report.syntheticInput.angleDeg).toBe(120)
  expect(report.rows[0]).toMatchObject({
    state: 'battle', previous: { partial: false }, candidate: { partial: true, host: { angleResponse: 9 } },
  })
})

it('rejects missing, forged and mismatched rollback data before opening a browser', async () => {
  const { root, candidate, legacy } = await packages()
  const asset = join(legacy, 'paint.glb')
  unlinkSync(asset)
  await expect(compareCamouflageHost(root, candidate)).rejects.toThrow(/paint\.glb/)
  writeFileSync(asset, 'different')
  await expect(compareCamouflageHost(root, candidate)).rejects.toThrow(/Inventory mismatch/)
  writeFileSync(join(root, 'manifest.json'), '{}')
  await expect(compareCamouflageHost(root, candidate)).rejects.toThrow(/Release manifest mismatch/)
  expect(render).not.toHaveBeenCalled()
})
