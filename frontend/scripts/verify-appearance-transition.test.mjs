import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { inspectTransition } from './verify-appearance-transition.mjs'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function write(root, path, value) {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  const bytes = JSON.stringify(value)
  writeFileSync(file, bytes)
  return { path, bytes: Buffer.byteLength(bytes), sha256: createHash('sha256').update(bytes).digest('hex') }
}

function example() {
  return {
    'index.json': { schema: 1, profile: 'runtime', gameVersion: 'base', items: [
      { key: 'paint', id: 1, kind: ['summer'], tankIds: [42], appearance: { texture: 'winter' } },
      { key: 'voice', id: 2, kind: ['voiceover'], tankIds: [42] },
      { key: 'skin', id: 3, kind: [], cover: 'cover.webp', presets: {
        42: { preset: 'slot', preview: { file: 'shared.glb', states: { battle: { scene: 0 }, idle: { scene: 1 } } } },
      } },
    ] },
    'vehicles/42.json': { tankId: 42, masks: [] },
    'patterns.json': { winter: { file: 'texture.png', mipFiles: ['small.png'] } },
    'icons.json': { engine: { file: 'cover.webp' } }, 'masks.json': {}, 'cover.webp': 'a', 'texture.png': 'b', 'small.png': 'c', 'shared.glb': 'd',
  }
}

function fixture(edit = () => {}, editPrevious = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'paint-release-'))
  roots.push(root)
  const candidate = join(root, 'candidate')
  function pack(prefix, files) {
    const index = files['index.json']
    files['catalog.json'] ??= { gameVersion: index.gameVersion, items: index.items }
    return Object.entries(files).map(([path, value]) => prefix
      ? write(root, prefix + path, value) : write(candidate, path, value))
  }
  const previous = example()
  editPrevious(previous['index.json'], previous)
  const stamp = write(root, 'manifest.json', {
    data_version: { client_build: 'base' }, files: pack('camouflage/', previous),
  })
  write(root, 'version.json', { release: 'old', manifest_sha256: stamp.sha256 })
  const next = example()
  edit(next['index.json'], next)
  write(candidate, 'inventory.json', { files: pack('', next) })
  return { root, candidate, run: () => inspectTransition(root, 'camouflage', candidate) }
}

it('pins the release and checks all candidate bytes including non-preview files', () => {
  const { root, candidate, run } = fixture()
  expect(run()).toMatchObject({ sameBuild: true, review: false, release: 'old', candidate: { files: 10 } })
  write(candidate, 'small.png', 'bad')
  expect(run).toThrow('Inventory mismatch: small.png')
  write(root, 'manifest.json', {})
  expect(run).toThrow('Release manifest mismatch')
})

it('separates registration losses from selectable paints without a preview', () => {
  const { run } = fixture(index => { index.items.splice(0, 2) })
  expect(run()).toMatchObject({ review: true, changes: {
    missingKeys: ['paint', 'voice'], lostChoices: [{ key: 'paint', tank: 42 }], lostPresets: [],
  } })
})

it('detects filtered items, changed IDs, lost states, limited replacements and pattern loss', () => {
  const { run } = fixture((index, files) => {
    index.items[0].kind = ['customization']
    index.items[0].id = 77
    const states = index.items[2].presets[42].preview.states
    delete states.idle
    states.battle.partial = true
    states.kill = { scene: 1, partial: true }
    files['patterns.json'] = {}
  })
  expect(run()).toMatchObject({ review: true, changes: {
    lostChoices: [{ key: 'paint', tank: 42 }], missingKeys: [], changedIds: ['paint'], lostPatterns: ['winter'],
    lostStates: [{ key: 'skin', tank: 42, state: 'idle' }],
    newPartial: [{ key: 'skin', tank: 42, state: 'battle', previousState: 'battle' }],
    addedPartial: [{ key: 'skin', tank: 42, state: 'kill', previousState: null }],
  } })
})

it('requires the same client build even with unchanged registrations', () => {
  expect(fixture(index => { index.gameVersion = 'other' }).run()).toMatchObject({ sameBuild: false, review: true })
})

it('detects a lost preset even when the paint is still selectable', () => {
  const { run } = fixture(index => {
    index.items[2].tankIds = [42]
    delete index.items[2].presets
  })
  expect(run().changes).toMatchObject({ lostChoices: [], lostPresets: [{ key: 'skin', tank: 42 }] })
})

it.each(['small.png', 'vehicles/42.json', 'cover.webp', 'shared.glb'])('rejects an omitted reference to %s', path => {
  expect(fixture((_, files) => { delete files[path] }).run).toThrow('Missing candidate asset: ' + path)
})

it('rejects extra files, source exports, mismatched catalogs and duplicate IDs', () => {
  const { candidate, run } = fixture()
  write(candidate, 'extra', 1)
  expect(run).toThrow('Unlisted file')
  expect(fixture(index => { index.profile = 'full' }).run).toThrow('runtime')
  expect(fixture((_, files) => { files['catalog.json'] = { gameVersion: 'base', items: [] } }).run).toThrow('Empty')
  expect(fixture(index => { index.items[0].id = 2 }).run).toThrow('duplicate ID')
})
it('checks the vehicle file identity, mask references and image mip levels', () => {
  const vehicle = 'vehicles/42.json'
  expect(fixture((_, files) => { files[vehicle].tankId = 55 }).run).toThrow('Vehicle binding mismatch')
  expect(fixture((_, files) => {
    files[vehicle].masks.push({ masks: { paint: { file: 'missing.png' } } })
  }).run).toThrow('Missing vehicle mask')
  expect(fixture((_, files) => {
    delete files['patterns.json'].winter.mipFiles
    delete files['small.png']
  }).run()).toMatchObject({
    review: true, changes: { lostMipChains: ['winter'] },
    candidate: { delta: { added: 0, changed: 1, unchanged: 8, removed: 1 } },
  })
})

it('rejects a different source or leaked client data in a runtime tree', () => {
  expect(fixture((index, files) => {
    files['catalog.json'] = { gameVersion: 'different', items: index.items }
  }).run).toThrow('Catalog client mismatch')
  expect(fixture((_, files) => { files['source/raw'] = 0 }).run).toThrow('contains client sources')
})

it('catches silently lost projected paint and attachment icons even when the selector row remains', () => {
  const { run } = fixture((index, files) => {
    delete index.items[0].appearance
    files['icons.json'] = {}
  })
  expect(run()).toMatchObject({ review: true, changes: {
    changedLooks: ['paint'], lostIcons: ['engine'], lostChoices: [],
  } })
})

function attachment(missing) {
  const root = mkdtempSync(join(tmpdir(), 'effect-release-'))
  roots.push(root)
  const candidate = join(root, 'candidate')
  const source = '~res:/scene.sc2'
  const index = { schema: 1, gameVersion: 'base', effects: 'effects/index.json',
    items: [{ key: 'a', id: 1, placements: { 12: { parts: [{ source }] } } }] }
  const manifest = write(root, 'manifest.json', {
    data_version: { client_build: 'base' }, files: [write(root, 'attachments/index.json', index)],
  })
  write(root, 'version.json', { release: 'old', manifest_sha256: manifest.sha256 })
  const effects = {
    schema: 1, gameVersion: 'base', items: { a: [source] },
    scenes: { 'scene.sc2.dvpl': { file: 'scene', geometry: 'geo', sceneData: 'decoded', references: { a: 'tex' } } },
    clips: { raw: { file: 'motion' } },
    sprites: { unresolved: null, icon: { sourceDescriptor: 'desc', sourceAtlases: ['atlas'], atlases: ['image'] } },
  }
  const names = ['scene', 'geo', 'decoded', 'tex', 'raw', 'motion', 'desc', 'atlas', 'image']
  const files = names.filter(path => path !== missing).map(path => write(candidate, 'effects/' + path, path))
  files.push(write(candidate, 'index.json', index), write(candidate, 'effects/index.json', effects))
  write(candidate, 'inventory.json', { files })
  return () => inspectTransition(root, 'attachments', candidate)
}

it('checks the effect source chain independently of renderable GLBs', () => {
  const run = attachment()
  expect(run().review).toBe(false)
  for (const path of ['geo', 'decoded', 'tex', 'raw', 'motion', 'desc', 'atlas', 'image']) {
    expect(attachment(path)).toThrow('Missing effect asset: ' + path)
  }
})

it('compares garage anchors, selectable garages, thumbnails and the default separately', () => {
  const root = mkdtempSync(join(tmpdir(), 'garage-release-'))
  roots.push(root)
  const candidate = join(root, 'candidate')
  const common = { schema: 1, gameVersion: 'base' }
  const scene = { id: 'sky', file: 'sky.glb', anchor: [1], preview: 'sky.webp' }
  const prior = { ...common, default: 'day', scenes: [scene, { id: 'day', file: 'day.glb' }] }
  const manifest = write(root, 'manifest.json', { data_version: { client_build: 'base' }, files: [
    write(root, 'garage/index.json', prior), ...['sky.glb', 'sky.webp', 'day.glb'].map(p => write(root, 'garage/' + p, p)),
  ] })
  write(root, 'version.json', { release: 'old', manifest_sha256: manifest.sha256 })
  function run(entry) {
    write(candidate, 'inventory.json', { files: [
      write(candidate, 'index.json', { ...common, default: 'sky', scenes: [entry] }), write(candidate, 'sky.glb', 1),
    ] })
    return inspectTransition(root, 'garage', candidate)
  }
  expect(() => run(scene)).toThrow('Missing garage preview')
  expect(run({ ...scene, preview: undefined, anchor: [2] })).toMatchObject({
    review: true, changes: { lostGarages: ['day'], lostPreviews: ['sky'], changedAnchors: ['sky'], changedDefault: ['day', 'sky'] },
  })
})

it('keeps a new preset on an existing paint separate from an old-state regression', () => {
  const { run } = fixture(index => {
    index.items[0].presets = { 42: { preset: 'more', preview: { file: 'shared.glb', partial: true } } }
    index.items[2].presets[42].preview.states.idle.partial = true
  })
  expect(run().changes).toMatchObject({
    newPartial: [{ key: 'skin', tank: 42, state: 'idle' }],
    addedPartial: [{ key: 'paint', tank: 42, state: 'default' }],
  })
})

it('uses the Web object byte limit, including JSON encoding overhead', () => {
  const { run } = fixture((_, files) => { files['large.json'] = 'x'.repeat(20 * 1024 * 1024) })
  expect(run()).toMatchObject({
    review: true, oversized: true,
    candidate: { largestSmallAsset: { path: 'large.json', bytes: 20971522 } },
  })
})

it('identifies an old static preview as the baseline for each replacement state', () => {
  const { run } = fixture(index => {
    index.items[2].presets[42].preview.states.shoot = { scene: 2, partial: true }
    index.items[2].presets[42].preview.states.battle.partial = true
  }, index => {
    index.items[2].presets[42].preview = { file: 'shared.glb' }
  })
  expect(run().changes).toMatchObject({
    newPartial: [{ state: 'battle', previousState: 'default' }, { state: 'shoot', previousState: 'default' }],
    addedPartial: [],
  })
})

it('applies preset-level limitations only when the selected state has no explicit override', () => {
  const { run } = fixture(index => {
    const preview = index.items[2].presets[42].preview
    preview.partial = true
    preview.states.idle.partial = false
  })
  expect(run().changes.newPartial).toEqual([{ key: 'skin', tank: 42, state: 'battle', previousState: 'battle' }])
})

it('distinguishes lost localization from a valid translation change', () => {
  const { run } = fixture(
    index => { index.items[0].names = { en: { name: 'New', description: ' ' } } },
    index => { index.items[0].names = { en: { name: 'Old', description: 'Text' }, ru: { name: 'Имя' } } },
  )
  expect(run().changes.lostLabels).toEqual([
    { key: 'paint', locale: 'en', field: 'description' }, { key: 'paint', locale: 'ru', field: 'name' },
  ])
})

function painted(_, files) {
  files['masks.json'] = { hull: { file: 'mask.png', pngChannels: { decalmask: 'R' } } }
  files['mask.png'] = 'alpha'
  files['vehicles/42.json'].masks = [{ name: 'hull', masks: { decalmask: { file: 'mask.png', pngChannel: 'R' } } }]
}

it('detects dropped masks on a retained vehicle even when the media are still present', () => {
  const { run } = fixture((index, files) => {
    painted(index, files)
    files['vehicles/42.json'].masks = []
  }, painted)
  expect(run()).toMatchObject({ review: true, changes: {
    lostVehicles: [], lostMasks: [], changedMaskBindings: [{ tank: 42, material: 'hull' }],
  } })
  expect(fixture(undefined, painted).run()).toMatchObject({ review: true, changes: {
    lostMasks: ['hull'], changedMaskBindings: [{ tank: 42, material: 'hull' }],
  } })
})

it('flags channel conflicts and missing old vehicle evidence, but accepts identical manifests', () => {
  const { root, run } = fixture((index, files) => {
    painted(index, files)
    const [original] = files['vehicles/42.json'].masks
    const conflict = structuredClone(original)
    conflict.masks.decalmask.pngChannel = 'G'
    files['vehicles/42.json'].masks.push(conflict)
  }, painted)
  expect(run().changes.changedMaskBindings).toEqual([{ tank: 42, material: 'hull' }])
  const old = join(root, 'camouflage/vehicles/42.json')
  writeFileSync(old, '{}')
  expect(run).toThrow('Inventory mismatch')
  rmSync(old)
  expect(run()).toMatchObject({ review: true, changes: { unverifiedVehicles: ['vehicles/42.json'] } })
  const unchanged = fixture(painted, painted)
  rmSync(join(unchanged.root, 'camouflage/vehicles/42.json'))
  expect(unchanged.run().review).toBe(false)
})

function projection(index, files) {
  painted(index, files)
  Object.assign(files['vehicles/42.json'], {
    vehicle: 'uk:test',
    vehicleTiling: [{ owner: 'root', values: ['1', '1', '0', '0'] }],
    textureTransform: { hull: { scale: [1, 1] } },
  })
}

it.each([
  ['vehicle', 'ussr:other'],
  ['vehicleTiling', [{ owner: 'root', values: ['2', '1', '0', '0'] }]],
  ['textureTransform', { hull: { scale: [2, 1] } }],
  ['textureTransform', undefined],
])('flags changed %s even with intact material masks and a stable tank ID', (field, value) => {
  const { run } = fixture((index, files) => {
    projection(index, files)
    files['vehicles/42.json'][field] = value
  }, projection)
  expect(run()).toMatchObject({ review: true, changes: {
    changedVehicleInputs: [{ tank: 42, fields: [field] }], changedMaskBindings: [], unverifiedVehicles: [],
  } })
})

it('ignores unrelated slot metadata when all paint inputs match', () => {
  const { run } = fixture((index, files) => {
    projection(index, files)
    files['vehicles/42.json'].slots = [{ node: 'turret' }]
  }, projection)
  expect(run().review).toBe(false)
})
