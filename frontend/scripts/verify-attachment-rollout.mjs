import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { NodeIO } from '@gltf-transform/core'
import {
  ATTACHMENT_STATES, attachmentInGarage, attachmentOptions, attachmentPartial, attachmentPreviewStates,
  cosmeticPath, previewAnimations,
} from '../src/scene/tankViewer/appearance.ts'

const digest = data => createHash('sha256').update(data).digest('hex')

function read(root, file) {
  cosmeticPath('attachments', file)
  const path = realpathSync(resolve(root, file))
  const local = relative(root, path)
  assert(!isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep), `Path escapes package: ${file}`)
  return readFileSync(path)
}

function inventory(root, rows) {
  const files = new Map()
  for (const row of rows) {
    assert(!files.has(row.path), `Duplicate inventory path: ${row.path}`)
    files.set(row.path, row)
  }
  return {
    files,
    verified(path) {
      const bytes = read(root, path)
      const file = files.get(path)
      assert(file && bytes.length === file.bytes && digest(bytes) === file.sha256, `Inventory mismatch: ${path}`)
      return bytes
    },
  }
}

function sceneNodes(doc, scene) {
  const nodes = new Set()
  const pending = [...(scene.nodes ?? [])]
  while (pending.length) {
    const id = pending.pop()
    const node = doc.nodes?.[id]
    assert(Number.isSafeInteger(id) && node && !nodes.has(id), `Invalid scene node: ${id}`)
    nodes.add(id)
    for (const child of node.children ?? []) pending.push(child)
  }
  return nodes
}

function motionCounts() {
  return { clips: 0, owners: 0, unboundOwners: 0, tracks: 0, boundChannels: 0, unboundChannels: 0 }
}

function verifyTrack(track, possibleOwners, seen, emitted) {
  assert(typeof track?.uid === 'string' && track.uid && !seen.has(track.uid), 'Missing or duplicate source UID')
  seen.add(track.uid)
  assert(Array.isArray(track.targets) && track.targets.length <= possibleOwners
    && Array.isArray(track.paths) && track.paths.length && track.paths.length === new Set(track.paths).size
    && track.paths.every(path => ['translation', 'rotation', 'scale'].includes(path)), 'Invalid motion track')
  for (const target of track.targets) {
    assert(Number.isSafeInteger(target), 'Invalid motion target')
    for (const path of track.paths) assert(emitted.delete(target + ':' + path), 'Undelivered or repeated motion channel')
  }
  return track.targets.length ? 0 : track.paths.length
}

function verifyMotionTargets(clip, counts) {
  const proof = clip.extras?.wotbMotionBinding
  if (proof === undefined) return
  assert(proof?.schema === 1 && Array.isArray(proof.tracks) && proof.tracks.length > 0
    && Number.isSafeInteger(proof.owners) && proof.owners > 0
    && Number.isSafeInteger(proof.unboundOwners) && proof.unboundOwners >= 0 && proof.unboundOwners < proof.owners,
  'Invalid motion ownership')
  const emitted = new Set(clip.channels.map(({ target }) => target.node + ':' + target.path))
  assert.equal(emitted.size, clip.channels.length, 'Duplicate animation writes')
  const seen = new Set()
  for (const track of proof.tracks) {
    counts.unboundChannels += verifyTrack(track, proof.owners - proof.unboundOwners, seen, emitted)
  }
  assert.equal(emitted.size, 0, 'Motion channels with no source')
  counts.clips++
  counts.owners += proof.owners
  counts.unboundOwners += proof.unboundOwners
  counts.tracks += proof.tracks.length
  counts.boundChannels += clip.channels.length
}

// The browser selects by index, not animation name. Names can repeat across scenes.
export function verifySceneBindings(doc, references) {
  const scenes = doc.scenes
  const clips = doc.animations ?? []
  const owners = new Set()
  const motion = motionCounts()
  const selected = new Set()
  assert(scenes?.length, 'Missing GLB scenes')
  for (const index of references) {
    const scene = index ?? doc.scene ?? 0
    assert(Number.isSafeInteger(scene) && scenes[scene], `Invalid scene index: ${scene}`)
    selected.add(scene)
  }
  assert.equal(selected.size, scenes.length, 'Unreferenced scene')
  for (const [id, scene] of scenes.entries()) {
    const nodes = sceneNodes(doc, scene)
    const active = previewAnimations(clips, scene.extras?.wotbPreviewAnimations, scenes.length > 1)
    assert(active, `Invalid animation list in scene ${id}`)
    for (const clip of active) {
      assert(!owners.has(clip), `Animation shared across scenes: ${id}`)
      owners.add(clip)
      assert(clip.channels?.length, `Empty animation in scene ${id}`)
      verifyMotionTargets(clip, motion)
      for (const channel of clip.channels) {
        assert(nodes.has(channel.target.node), `Animation target outside scene ${id}`)
      }
    }
  }
  assert.equal(owners.size, clips.length, 'Unassigned animation')
  return { scenes: scenes.length, clips: clips.length, motion }
}

function registerReference(entries, scene, { id, part, state, variant }) {
  if (!entries.has(scene)) entries.set(scene, { part, state, references: [] })
  const sample = entries.get(scene)
  // One physical draw, many declarations. A known partial on one mount
  // must not mask actual execution on another, complete registration.
  if (attachmentPartial([sample.part], sample.state) && !attachmentPartial([part], state)) {
    sample.part = part
    sample.state = state
  }
  sample.references.push({ id, state, variant })
}

function inspectPart(part, files, id) {
  assert(Array.isArray(part.matrix) && part.matrix.length === 16 && part.matrix.every(Number.isFinite), 'Invalid mount matrix')
  const states = part.states === undefined ? [undefined] : Object.keys(part.states)
  assert(states.length, 'Empty state declaration')
  for (const state of states) {
    assert(state === undefined || ATTACHMENT_STATES.includes(state), `Unsupported preview state: ${state}`)
    const options = attachmentOptions(part, state)
    assert(options.length, `Ambiguous or invalid preview entry: ${part.file} / ${state}`)
    for (const [variant, { file, scene }] of options.entries()) {
      cosmeticPath('attachments', file)
      if (!files.has(file)) files.set(file, new Map())
      const entries = files.get(file)
      registerReference(entries, scene, { id, part, state, variant })
    }
  }
}

function catalogue(index) {
  assert(index.schema === 1 && index.items?.length, 'Expected a nonempty schema 1 attachment index')
  const files = new Map()
  const mounts = new Map()
  const states = new Set()
  const keys = new Set()
  let placements = 0
  for (const { key, placements: vehicles } of index.items) {
    assert(key && !keys.has(key), `Duplicate or missing attachment key: ${key}`)
    keys.add(key)
    for (const [tank, placement] of Object.entries(vehicles)) {
      const { parts } = placement
      assert(!placement.error && parts.length, `Unresolved placement: ${key} / ${tank}`)
      placements++
      const choices = attachmentPreviewStates(parts)
      assert(choices.length || !parts.some(part => part.states), `No common state: ${key} / ${tank}`)
      for (const state of choices) states.add(JSON.stringify([key, tank, state]))
      for (const part of parts) {
        const id = JSON.stringify([key, tank, part.slot, part.anchor])
        assert(!mounts.has(id), `Duplicate slot: ${id}`)
        inspectPart(part, files, id)
        mounts.set(id, { key, tank, parts, part, choices, partial: placement.partial })
      }
    }
  }
  const counts = { items: keys.size, placements, mounts: mounts.size, states: states.size, files: files.size }
  return { counts, files, mounts, states }
}

function verifyExistingEntries(before, after) {
  for (const entry of before.states) assert(after.states.has(entry), `Lost selectable state: ${entry}`)
  const placement = p => [p.source, p.matrix, !!p.hangarOnly]
  const variants = p => p.variantScenes?.length ?? p.variants?.length ?? 0
  for (const [id, old] of before.mounts) {
    const next = after.mounts.get(id)
    assert(next, `Lost mount: ${id}`)
    assert.deepEqual(placement(old.part), placement(next.part), `Changed mount: ${id}`)
    assert(variants(next.part) >= variants(old.part), `Lost variants: ${id}`)
    for (const state of Object.keys(old.part.states ?? {})) {
      assert(next.part.states?.[state], `Lost state: ${id} / ${state}`)
    }
  }
}

function limitedStates(mount) {
  const selectable = mount.part.states ? mount.choices : [undefined]
  return selectable.filter(state => (!mount.part.hangarOnly || attachmentInGarage(state, true))
    && attachmentPartial([mount.part], state, mount.partial))
}

function compare(before, after) {
  verifyExistingEntries(before, after)
  const changes = new Map()
  const additions = new Map()
  for (const [id, next] of after.mounts) {
    const old = before.mounts.get(id)
    // Compare a previously static part's one default to each selectable replacement.
    for (const state of limitedStates(next)) {
      const added = !old || (old.part.states && !old.choices.includes(state))
      if (!added && attachmentPartial([old.part], state, old.partial)) continue
      const counts = added ? additions : changes
      const name = next.key + '/' + (state ?? 'default')
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
  }
  return { newPartial: Object.fromEntries(changes), addedPartial: Object.fromEntries(additions) }
}

// Optional on legacy GLBs. Count each sampled scene once rather than
// multiplying exporter diagnostics by the number of vehicle mounts.
export function collectSupport(summary, support, part, state) {
  if (support === undefined) return
  assert(support?.schema === 1 && typeof support.source === 'string' && support.source === part.source,
    'Invalid preview support source or version')
  assert(typeof support.partial === 'boolean' && typeof support.actionPartial === 'boolean'
    && Number.isSafeInteger(support.unboundChannels) && support.unboundChannels >= 0, 'Invalid preview support flags')
  const counts = support.particles
  assert(counts && typeof counts === 'object' && !Array.isArray(counts), 'Invalid particle diagnostics')
  let limited = support.actionPartial || support.unboundChannels > 0
  for (const [name, count] of Object.entries(counts)) {
    assert(Number.isSafeInteger(count) && count >= 0, 'Invalid particle count')
    if (!name.startsWith('rendered') && count > 0) limited = true
    summary.particles[name] = (summary.particles[name] ?? 0) + count
  }
  assert.equal(support.partial, limited, 'Inconsistent preview support')
  assert(!limited || attachmentPartial([part], state), 'Missing index support flag')
  summary.scenes++
  summary.unboundChannels += support.unboundChannels
  if (limited) summary.partial++
}

function addBindingProof(report, proof) {
  report.scenes += proof.scenes
  report.clips += proof.clips
  for (const key of Object.keys(proof.motion)) report.motion[key] += proof.motion[key]
}

async function inspectPackage(files, readFile) {
  const io = new NodeIO()
  const support = { scenes: 0, partial: 0, unboundChannels: 0, particles: Object.create(null) }
  const verified = { bytes: 0, scenes: 0, clips: 0, support, motion: motionCounts() }
  const samples = []
  for (const [file, references] of files) {
    const bytes = readFile(file)
    try {
      const { json } = await io.binaryToJSON(bytes)
      const result = verifySceneBindings(json, references.keys())
      for (const [scene, { part, state }] of references) {
        const selected = json.scenes[scene ?? json.scene ?? 0]
        collectSupport(support, selected.extras?.wotbPreviewSupport, part, state)
        samples.push({ file, scene, part, state, clips: selected.extras?.wotbPreviewAnimations })
      }
      verified.bytes += bytes.length
      addBindingProof(verified, result)
    } catch (error) {
      throw new Error(`${file}: ${error.message}`, { cause: error })
    }
  }
  return { verified, samples }
}

// A deliberately inactive state and a missing mesh both have zero draws.
// Exercise one real same-anchor placement per distinct combination without
// removing any zero-draw result from the individual part report.
export function companionSamples(noDraw, mounts) {
  const groups = new Map()
  for (const { file, scene, state } of noDraw) {
    for (const { key, tank, parts, part } of mounts.values()) {
      if (!attachmentOptions(part, state).some(entry => entry.file === file && entry.scene === scene)) continue
      const sibling = sameAnchor(parts, part, state)
      if (!sibling) continue
      const identity = JSON.stringify([key, state, part.anchor, sibling.files, sibling.scenes])
      if (!groups.has(identity)) groups.set(identity, { file, scene, state, part, key, tank, ...sibling })
    }
  }
  return [...groups.values()]
}

function sameAnchor(parts, part, state) {
  const assembly = parts.filter(row => row.anchor === part.anchor && (!row.hangarOnly || attachmentInGarage(state, false)))
  if (assembly.length <= 1 || !assembly.includes(part)) return null
  const options = assembly.map(row => attachmentOptions(row, state))
  if (!options.every(rows => rows.length === 1)) return null
  return { assembly, files: options.map(([row]) => row.file), scenes: options.map(([row]) => row.scene) }
}

async function renderPackage(samples, mounts, readFile) {
  const { renderAttachments } = await import('./browser-attachment-rollout.mjs')
  const rendering = await renderAttachments(samples, readFile)
  const paired = companionSamples(rendering.noDraw, mounts)
  if (paired.length) {
    const report = await renderAttachments(paired, readFile)
    rendering.companions = {
      examples: paired.map(({ key, tank, part, state, files }) => ({ key, tank, anchor: part.anchor, state, files })),
      checked: report.checked, draws: report.draws, noDraw: report.noDraw,
    }
  }
  return rendering
}

const sceneKey = ({ file, scene }) => JSON.stringify([file, scene ?? null])

function runtimeRegistration(reference, before, after, rolledBack) {
  const { id, state, variant } = reference
  const { part, key, tank } = after.mounts.get(id)
  const prior = before.mounts.get(id)
  const asset = prior && attachmentOptions(prior.part, state)[variant]
  const rollback = asset ? {
    ...asset,
    declared: attachmentPartial([prior.part], state),
    partial: rolledBack?.has(sceneKey(asset)) ?? null,
  } : null
  const declared = attachmentPartial([part], state)
  const review = !declared || !rollback?.declared || rollback.partial === false
  return { tank, record: { key, slot: part.slot, anchor: part.anchor, state, variant, declared, rollback, review } }
}

function runtimeScene(row, before, after, rolledBack) {
  const sample = after.files.get(row.file)?.get(row.scene ?? undefined)
  assert(sample && row.state === sample.state, 'Unknown runtime scene')
  const groups = new Map()
  for (const reference of sample.references) {
    const { tank, record } = runtimeRegistration(reference, before, after, rolledBack)
    const signature = JSON.stringify(record)
    if (!groups.has(signature)) groups.set(signature, { ...record, tanks: [] })
    groups.get(signature).tanks.push(tank)
  }
  const registrations = [...groups.values()]
  return { ...row, references: sample.references.length, registrations, review: registrations.some(r => r.review) }
}

function compareRuntime(rendering, rollback, before, after) {
  if (!rendering) return
  const limited = rendering.partialScenes ?? []
  const rolledBack = rollback ? new Set((rollback.partialScenes ?? []).map(sceneKey)) : undefined
  const scenes = limited.map(row => runtimeScene(row, before, after, rolledBack))
  const unaccounted = (rendering.partial ?? 0) !== new Set(limited.map(sceneKey)).size
    || !!rollback && (rollback.partial ?? 0) !== rolledBack.size
  return { scenes, unaccounted, review: unaccounted || scenes.some(row => row.review) }
}

// Check the pinned rollback index against its release manifest. Candidate files
// are local Agent outputs; verify their bytes and animation ownership in full.
export async function verifyRollout(baseline, candidate, browser = false) {
  const oldRoot = realpathSync(baseline)
  const root = realpathSync(candidate)
  const version = JSON.parse(read(oldRoot, 'version.json'))
  const manifest = read(oldRoot, 'manifest.json')
  assert.equal(digest(manifest), version.manifest_sha256, 'Release manifest mismatch')
  const previous = inventory(oldRoot, JSON.parse(manifest).files)
  const before = catalogue(JSON.parse(previous.verified('attachments/index.json')))
  for (const file of before.files.keys()) assert(previous.files.has('attachments/' + file), `Missing rollback file: ${file}`)
  const pack = inventory(root, JSON.parse(read(root, 'inventory.json')).files)
  const index = JSON.parse(pack.verified('index.json'))
  const after = catalogue(index)
  for (const file of pack.files.keys()) {
    if (file.startsWith('parts/') && file.endsWith('.glb')) assert(after.files.has(file), `Unreferenced GLB: ${file}`)
  }
  const { newPartial, addedPartial } = compare(before, after)
  const readPrevious = file => previous.verified('attachments/' + file)
  const prior = browser === 'both' ? await inspectPackage(before.files, readPrevious) : null
  const { verified, samples } = await inspectPackage(after.files, pack.verified)
  let rendering, rollbackRendering
  if (browser) {
    if (prior) rollbackRendering = await renderPackage(prior.samples, before.mounts, readPrevious)
    rendering = await renderPackage(samples, after.mounts, pack.verified)
  }
  const runtime = compareRuntime(rendering, rollbackRendering, before, after)
  const limited = Object.keys(newPartial).length || Object.keys(addedPartial).length || runtime?.review
  return {
    status: limited || [rendering, rollbackRendering].some(missingDraws) ? 'review' : 'compatible',
    rollback: { release: version.release, ...before.counts, ...prior?.verified, rendering: rollbackRendering },
    candidate: { client: index.gameVersion, index: pack.files.get('index.json').sha256, ...after.counts, ...verified },
    newPartial,
    addedPartial,
    runtime,
    rendering,
  }
}

function missingDraws(result) {
  return result && (result.noDraw.length || result.missingRates.length
    || [...result.nested, ...result.paths].some(row => !(row.samples > 0 && row.changed === row.samples))
    || result.history.some(row => !row.indices))
}

// Registrations can share one GLB. Check each registration's selectors, but
// load and render each distinct binary scene only once.
function presetStates(preset) {
  const states = preset.states === undefined ? [[undefined, { scene: 0 }]] : Object.entries(preset.states)
  assert(states.length && states.every(([name, row]) =>
    (name === undefined || ATTACHMENT_STATES.includes(name)) && Number.isSafeInteger(row?.scene)), 'Invalid preset states')
  return states
}

function presetFiles(index, report) {
  const files = new Map()
  for (const item of index.items) {
    for (const [tank, entry] of Object.entries(item.presets ?? {})) {
      report.registrations++
      const preset = entry.preview
      if (!preset?.file || preset.error) {
        report.failed.push({ key: item.key, tank, error: preset?.error ?? 'Missing preview' })
        continue
      }
      cosmeticPath('camouflage', preset.file)
      const states = presetStates(preset)
      report.partial += states.filter(([, row]) => row.partial).length
      if (!files.has(preset.file)) files.set(preset.file, [])
      files.get(preset.file).push({ preset, states })
    }
  }
  assert(report.registrations > 0, 'No camouflage presets')
  return files
}

export async function verifyCamouflage(candidate, browser = false) {
  const root = realpathSync(candidate)
  const pack = inventory(root, JSON.parse(read(root, 'inventory.json')).files)
  const report = { registrations: 0, failed: [], partial: 0, files: 0, scenes: 0, clips: 0, motion: motionCounts() }
  const files = presetFiles(JSON.parse(pack.verified('index.json')), report)
  report.files = files.size
  const samples = await inspectPresets(files, pack, report)
  if (browser && samples.length) {
    const { renderAttachments } = await import('./browser-attachment-rollout.mjs')
    report.rendering = await renderAttachments(samples, pack.verified)
  }
  const limited = report.partial || report.failed.length || report.motion.unboundChannels || report.motion.unboundOwners
    || report.rendering?.partial || missingDraws(report.rendering)
  return { status: limited ? 'review' : 'verified', ...report }
}

async function inspectPresets(files, pack, report) {
  const samples = []
  const io = new NodeIO()
  for (const [file, registrations] of files) {
    const { json } = await io.binaryToJSON(pack.verified(file))
    const seen = new Set()
    for (const { preset, states } of registrations) {
      const proof = verifySceneBindings(json, states.map(([, row]) => row.scene))
      if (!seen.size) addBindingProof(report, proof)
      for (const [state, row] of states) {
        if (seen.has(row.scene)) continue
        seen.add(row.scene)
        samples.push({ file, scene: row.scene, state, preset })
      }
    }
  }
  return samples
}

if (import.meta.main) {
  const [, , baseline, candidate, option] = process.argv
  if (!baseline || !candidate || (option && !['--browser', '--compare-browser'].includes(option))
      || (baseline === '--camouflage' && option === '--compare-browser')) {
    throw new Error('Usage: node verify-attachment-rollout.mjs <release root> <candidate attachments> [--browser | --compare-browser] or --camouflage <root> [--browser]')
  }
  const report = baseline === '--camouflage'
    ? await verifyCamouflage(candidate, option === '--browser')
    : await verifyRollout(baseline, candidate, option === '--compare-browser' ? 'both' : option === '--browser')
  console.log(JSON.stringify(report, null, 2))
  if (report.status === 'review') process.exitCode = 2
}
