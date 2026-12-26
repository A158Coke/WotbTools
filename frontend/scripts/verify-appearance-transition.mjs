import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { camouflageChoices } from '../src/scene/tankViewer/appearance.ts'
import { openPreviewPackage, openRelease } from './verify-scene-assets.mjs'
import { verifyGarages } from './verify-garage-rollout.mjs'
import { presetStates, verifyCamouflage, verifyRollout } from './verify-attachment-rollout.mjs'

// A matching GLB is insufficient. Projected paints also load a catalog,
// vehicle bindings, pattern mip chains and masks. Check the shipped tree,
// not the exporter's source directory or a hand-picked list of models.
function checkDirectory(root, files) {
  const paths = new Set()
  function visit(dir, prefix) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = prefix + entry.name
      if (entry.isDirectory()) visit(join(dir, entry.name), path + '/')
      else {
        assert(entry.isFile(), 'Unexpected link or special file: ' + path)
        if (path === 'inventory.json') continue
        assert(files.has(path), 'Unlisted file: ' + path)
        const key = path.toLowerCase()
        assert(!paths.has(key), 'Ambiguous path: ' + path)
        paths.add(key)
      }
    }
  }
  visit(root, '')
  assert.equal(paths.size, files.size, 'Missing candidate files or self-referencing inventory')
  return paths.size
}

function inspectFiles(root, pack, previous, namespace) {
  const fileCount = checkDirectory(root, pack.files)
  const prefix = namespace + '/'
  const oldFiles = new Map([...previous.files].filter(([path]) =>
    path.startsWith(prefix) && path !== prefix + 'inventory.json'))
  const delta = { added: 0, changed: 0, unchanged: 0, removed: 0 }
  let bytes = 0
  let largestSmallAsset = { path: 'inventory.json', bytes: pack.inventoryBytes }
  for (const path of pack.files.keys()) {
    const size = pack.verified(path).length
    const old = oldFiles.get(prefix + path)
    if (!old) delta.added++
    else if (old.sha256 === pack.files.get(path).sha256 && old.bytes === size) delta.unchanged++
    else delta.changed++
    oldFiles.delete(prefix + path)
    bytes += size
    if (/\.(json|pb)$/.test(path) && size > largestSmallAsset.bytes) largestSmallAsset = { path, bytes: size }
  }
  delta.removed = oldFiles.size
  return { files: fileCount, bytes, largestSmallAsset, inventory: pack.inventoryDigest, delta }
}

function registrations(items) {
  assert(Array.isArray(items) && items.length, 'Empty appearance catalog')
  const ids = new Set()
  const entries = new Map()
  for (const item of items) {
    assert(typeof item.key === 'string' && item.key && !entries.has(item.key), 'Invalid or duplicate key: ' + item.key)
    assert(Number.isSafeInteger(item.id) && !ids.has(item.id), 'Invalid or duplicate ID: ' + item.id)
    ids.add(item.id)
    entries.set(item.key, item)
  }
  return entries
}

function imageFiles(patterns, requireFile) {
  for (const row of Object.values(patterns)) {
    requireFile(row.file)
    if (row.opaquePreviewFile) requireFile(row.opaquePreviewFile)
    for (const path of row.mipFiles ?? []) requireFile(path)
  }
}

function paintVehicles(items, ids, requireFile) {
  const vehicles = new Set()
  for (const item of items) {
    assert.equal(ids.get(item.key)?.id, item.id, 'Catalog identity mismatch: ' + item.key)
    if (item.cover) requireFile(item.cover)
    for (const tank of item.tankIds ?? []) vehicles.add(tank)
    for (const [tank, entry] of Object.entries(item.presets ?? {})) {
      vehicles.add(Number(tank))
      if (entry.preview?.file) requireFile(entry.preview.file)
    }
  }
  for (const tank of vehicles) {
    assert(Number.isSafeInteger(tank) && tank > 0, 'Invalid tank ID')
    requireFile('vehicles/' + tank + '.json')
  }
  return vehicles
}

function inspectPaint(index, read, requireFile) {
  assert.equal(index.profile, 'runtime', 'Expected a runtime camouflage export')
  const catalog = read('catalog.json')
  assert.equal(catalog.gameVersion, index.gameVersion, 'Catalog client mismatch')
  const ids = registrations(catalog.items)
  assert.equal(ids.size, index.items.length, 'Catalog size mismatch')
  const patterns = read('patterns.json')
  imageFiles(patterns, requireFile)
  const masks = read('masks.json')
  imageFiles(masks, requireFile)
  const icons = read('icons.json')
  for (const icon of Object.values(icons)) if (icon.file) requireFile(icon.file)
  const vehicles = paintVehicles(index.items, ids, requireFile)
  return { vehicles, patterns, masks, icons, ids }
}

function compareChoices(before, after, tanks) {
  const lost = []
  for (const tank of tanks) {
    const keys = new Set(camouflageChoices(after.items, tank).map(item => item.key))
    for (const item of camouflageChoices(before.items, tank)) {
      if (!keys.has(item.key)) lost.push({ key: item.key, tank })
    }
  }
  return lost
}

function previewLimits(preview) {
  if (!preview) return new Map()
  return new Map(presetStates(preview).map(([state, row]) => [state ?? 'default', row.partial === true]))
}

function compareStates(ref, before, after, changes) {
  const prior = previewLimits(before)
  const next = previewLimits(after)
  for (const state of prior.keys()) {
    if (state !== 'default' && !next.has(state)) changes.lostStates.push({ ...ref, state })
  }
  // Static previews served every context before a selector was introduced.
  for (const [state, partial] of next) {
    const previousState = prior.has('default') ? 'default' : state
    if (!partial || prior.get(previousState)) continue
    if (prior.has(previousState)) changes.newPartial.push({ ...ref, state, previousState })
    else changes.addedPartial.push({ ...ref, state, previousState: null })
  }
}

function comparePresets(key, old = {}, next = {}, changes) {
  for (const tank of new Set([...Object.keys(old), ...Object.keys(next)])) {
    const prior = old[tank]
    const current = next[tank]
    const ref = { key, tank: Number(tank) }
    const usable = current?.preview?.file
    if (prior && (!usable || current.preset !== prior.preset)) changes.lostPresets.push(ref)
    if (usable) compareStates(ref, prior?.preview, current.preview, changes)
  }
}

function vehiclePaths(files, prefix) {
  const paths = new Set()
  for (const path of files.keys()) {
    if (path.startsWith(prefix) && /^vehicles\/[1-9]\d*\.json$/.test(path.slice(prefix.length))) {
      paths.add(path.slice(prefix.length))
    }
  }
  return paths
}

// Compare the inputs of projectedPaint.resolvedMask, not just file names.
// Only decalmask rows participate, but all same-name instances must agree.
// Preserve the whole group so a newly conflicting row cannot hide a loss.
function maskBindings(vehicle) {
  const bindings = new Map()
  for (const { name, masks, decalTileCoordScale } of vehicle.masks) {
    if (!masks.decalmask) continue
    const group = bindings.get(name) ?? []
    group.push({ masks, decalTileCoordScale })
    bindings.set(name, group)
  }
  return bindings
}

function compareVehicle(previous, path, row, changes) {
  let before
  try {
    before = JSON.parse(previous.verified('camouflage/' + path))
  } catch (error) {
    // A sparse rollback mirror is allowed. Never downgrade a corrupt file
    // or an invalid path into a missing-evidence diagnostic.
    if (error.code !== 'ENOENT') throw error
    changes.unverifiedVehicles.push(path)
    return
  }
  assert.equal(before.tankId, row.tankId, 'Rollback vehicle binding mismatch: ' + path)
  // Keep the non-mask inputs of projectedPaint's Vehicle together. A new
  // nation can select a different override even when the same mask resolves.
  const fields = ['vehicle', 'vehicleTiling', 'textureTransform']
    .filter(field => !isDeepStrictEqual(before[field], row[field]))
  if (fields.length) changes.changedVehicleInputs.push({ tank: row.tankId, fields })
  const next = maskBindings(row)
  for (const [material, masks] of maskBindings(before)) {
    if (!isDeepStrictEqual(masks, next.get(material))) {
      changes.changedMaskBindings.push({ tank: row.tankId, material })
    }
  }
}

function checkVehicles(previous, pack) {
  const paths = vehiclePaths(pack.files, '')
  const changes = {
    changedVehicleInputs: [], changedMaskBindings: [], unverifiedVehicles: [],
    lostVehicles: [...vehiclePaths(previous.files, 'camouflage/')].filter(path => !paths.has(path)) }
  for (const path of paths) {
    const row = JSON.parse(pack.verified(path))
    assert.equal('vehicles/' + row.tankId + '.json', path, 'Vehicle binding mismatch: ' + path)
    for (const material of row.masks) {
      for (const mask of Object.values(material.masks)) {
        if (mask.file) assert(pack.files.has(mask.file), 'Missing vehicle mask: ' + mask.file)
      }
    }
    const old = previous.files.get('camouflage/' + path)
    if (old && old.sha256 !== pack.files.get(path).sha256) compareVehicle(previous, path, row, changes)
  }
  return changes
}

function comparePaint(before, after, previous, pack, old, entries) {
  const from = inspectPaint(before, path => JSON.parse(previous.verified('camouflage/' + path)),
    path => assert(previous.files.has('camouflage/' + path), 'Missing rollback asset: ' + path))
  const to = inspectPaint(after, path => JSON.parse(pack.verified(path)),
    path => assert(pack.files.has(path), 'Missing candidate asset: ' + path))
  const changes = {
    changedLooks: [...from.ids].filter(([key, item]) => to.ids.has(key)
      && !isDeepStrictEqual(item.appearance, to.ids.get(key).appearance)).map(([key]) => key),
    lostIcons: Object.keys(from.icons).filter(key => from.icons[key].file && !to.icons[key]?.file),
    ...checkVehicles(previous, pack),
    lostMasks: Object.keys(from.masks).filter(key => !Object.hasOwn(to.masks, key)),
    vehicleErrors: Object.keys(after.vehicleErrors ?? {}),
    lostChoices: compareChoices(before, after, from.vehicles),
    lostPatterns: Object.keys(from.patterns).filter(key => !Object.hasOwn(to.patterns, key)),
    lostMipChains: Object.keys(from.patterns).filter(key => Object.hasOwn(to.patterns, key)
      && (to.patterns[key].mipFiles?.length ?? 0) < (from.patterns[key].mipFiles?.length ?? 0)),
    lostCovers: before.items.filter(item => item.cover && !entries.get(item.key)?.cover).map(item => item.key),
    lostPresets: [], lostStates: [], newPartial: [], addedPartial: [],
  }
  for (const key of new Set([...old.keys(), ...entries.keys()])) {
    comparePresets(key, old.get(key)?.presets, entries.get(key)?.presets, changes)
  }
  return changes
}

function checkSources(items, effects) {
  for (const { key, placements } of items) {
    const sources = effects.items[key]
    assert(Array.isArray(sources), 'Missing effects registration: ' + key)
    for (const source of sources) {
      assert(source.startsWith('~res:/') && Object.hasOwn(effects.scenes, source.slice('~res:/'.length) + '.dvpl'),
        'Missing effect scene: ' + source)
    }
    for (const { parts } of Object.values(placements)) {
      for (const part of parts) assert(sources.includes(part.source), 'Unregistered effect: ' + part.source)
    }
  }
}

function inspectEffects(index, pack) {
  assert.equal(index.effects, 'effects/index.json', 'Missing effects index')
  const effects = JSON.parse(pack.verified(index.effects))
  assert.equal(effects.schema, 1, 'Unsupported effects schema')
  assert.equal(effects.gameVersion, index.gameVersion, 'Effects client mismatch')
  function requireFile(path) {
    assert(typeof path === 'string' && pack.files.has('effects/' + path), 'Missing effect asset: ' + path)
  }
  checkSources(index.items, effects)
  for (const scene of Object.values(effects.scenes)) {
    requireFile(scene.file)
    requireFile(scene.geometry)
    requireFile(scene.sceneData)
    for (const file of Object.values(scene.references)) requireFile(file)
  }
  for (const [source, clip] of Object.entries(effects.clips)) {
    requireFile(source)
    requireFile(clip.file)
  }
  for (const sprite of Object.values(effects.sprites)) {
    if (sprite === null) continue // Explicitly unresolved in the source catalog.
    requireFile(sprite.sourceDescriptor)
    for (const file of [...sprite.sourceAtlases, ...sprite.atlases]) requireFile(file)
  }
}

function garageScenes(index, files, prefix) {
  const scenes = new Map()
  for (const scene of index.scenes) {
    const { id, file, preview } = scene
    assert(id && !scenes.has(id), 'Invalid garage ID: ' + id)
    assert(files.has(prefix + file), 'Missing garage scene: ' + file)
    if (preview) assert(files.has(prefix + preview), 'Missing garage preview: ' + preview)
    scenes.set(id, scene)
  }
  assert(scenes.has(index.default), 'Invalid garage default')
  return scenes
}

function compareGarages(before, after, previous, pack) {
  const old = garageScenes(before, previous.files, 'garage/')
  const next = garageScenes(after, pack.files, '')
  const lostGarages = [], changedAnchors = [], lostPreviews = []
  for (const [id, original] of old) {
    const scene = next.get(id)
    if (!scene) {
      lostGarages.push(id)
      continue
    }
    if (!isDeepStrictEqual(scene.anchor, original.anchor)) changedAnchors.push(id)
    if (original.preview && !scene.preview) lostPreviews.push(id)
  }
  const changedDefault = before.default === after.default ? [] : [before.default, after.default]
  return { lostGarages, changedDefault, changedAnchors, lostPreviews, lostLabels: lostLabels(old, next) }
}

function labelFields(text) {
  return typeof text === 'string' ? { name: text } : text ?? {}
}

// A same-key registration can lose all of its labels when an export only
// includes dynamic strings. Keep locales separate and allow text updates.
function lostLabels(old, next) {
  const missing = []
  for (const [key, item] of old) {
    if (!next.has(key)) continue
    const names = next.get(key).names
    for (const [locale, text] of Object.entries(item.names ?? {})) {
      const before = labelFields(text)
      const after = labelFields(names?.[locale])
      for (const field of Object.keys(before)) {
        const value = after[field]
        if (before[field] && !(typeof value === 'string' && value.trim())) missing.push({ key, locale, field })
      }
    }
  }
  return missing
}

function compareItems(namespace, before, after, previous, pack) {
  if (namespace === 'garage') return compareGarages(before, after, previous, pack)
  const old = registrations(before.items)
  const next = registrations(after.items)
  const changes = {
    lostLabels: lostLabels(old, next),
    missingKeys: [...old.keys()].filter(key => !next.has(key)),
    changedIds: [...old.keys()].filter(key => next.has(key) && old.get(key).id !== next.get(key).id),
  }
  if (namespace === 'camouflage') {
    assert(!pack.files.has('resources.json') && ![...pack.files.keys()].some(file => file.startsWith('source/')),
      'Runtime candidate contains client sources')
    Object.assign(changes, comparePaint(before, after, previous, pack, old, next))
  } else {
    inspectEffects(after, pack)
  }
  return changes
}

export function inspectTransition(baseline, namespace, candidate) {
  assert(['attachments', 'camouflage', 'garage'].includes(namespace), 'Unknown appearance type')
  const { previous, version, dataVersion } = openRelease(baseline)
  const pack = openPreviewPackage(candidate)
  const contents = inspectFiles(candidate, pack, previous, namespace)
  const path = namespace + '/index.json'
  const before = JSON.parse(previous.verified(path))
  const after = JSON.parse(pack.verified('index.json'))
  assert(typeof version.release === 'string' && version.release, 'Missing rollback release')
  assert(before.schema === 1 && after.schema === 1, 'Unsupported appearance schema')
  const changes = compareItems(namespace, before, after, previous, pack)
  const table = namespace === 'garage' ? 'scenes' : 'items'
  const build = dataVersion?.client_build
  const sameBuild = typeof build === 'string' && !!build.trim()
    && before.gameVersion === build && after.gameVersion === build
  // Same per-object budget as deploy/assets/cloud/cloud_assets.py SMALL_LIMIT.
  // The complete release manifest must still pass the origin's own checks.
  const oversized = contents.largestSmallAsset.bytes > 20 * 1024 * 1024
  return {
    namespace, release: version.release, manifest: version.manifest_sha256, build,
    rollback: { client: before.gameVersion, index: previous.files.get(path).sha256, items: before[table].length },
    candidate: { client: after.gameVersion, index: pack.files.get('index.json').sha256, items: after[table].length, ...contents },
    sameBuild, oversized, changes,
    review: oversized || !sameBuild || Object.values(changes).some(rows => rows.length > 0),
  }
}

if (import.meta.main) {
  const [, , baseline, namespace, candidate, flag, ...extra] = process.argv
  if (!candidate || (flag !== undefined && flag !== '--browser') || extra.length) {
    throw new Error('Usage: node verify-appearance-transition.mjs <release> <attachments|camouflage|garage> <runtime directory> [--browser]')
  }
  const transition = inspectTransition(baseline, namespace, candidate)
  const verify = {
    attachments: () => verifyRollout(baseline, candidate, flag ? 'both' : false),
    camouflage: () => verifyCamouflage(candidate, !!flag),
    garage: () => verifyGarages(candidate, !!flag),
  }
  const scenes = await verify[namespace]()
  // The browser can run for minutes. Never combine two different exports.
  assert.equal(openPreviewPackage(candidate).inventoryDigest, transition.candidate.inventory, 'Candidate changed')
  const { version } = openRelease(baseline)
  assert(version.manifest_sha256 === transition.manifest && version.release === transition.release, 'Rollback changed')
  const review = transition.review || scenes.status === 'review'
  console.log(JSON.stringify({ status: review ? 'review' : 'verified', transition, scenes }, null, 2))
  if (review) process.exitCode = 2
}
