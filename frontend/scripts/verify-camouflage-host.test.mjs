import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Document, NodeIO } from '@gltf-transform/core'
import { afterEach, expect, it, vi } from 'vitest'
import { compareCamouflageHost, namedCamouflageChanges } from './verify-camouflage-host.mjs'

import { poseChecker } from './browser-fixtures/camouflage-host.js'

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
