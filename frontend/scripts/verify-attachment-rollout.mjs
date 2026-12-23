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

// The browser selects by index, not animation name. Names can repeat across scenes.
export function verifySceneBindings(doc, references) {
  const scenes = doc.scenes
  const clips = doc.animations ?? []
  const owners = new Set()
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
      for (const channel of clip.channels) {
        assert(nodes.has(channel.target.node), `Animation target outside scene ${id}`)
      }
    }
  }
  assert.equal(owners.size, clips.length, 'Unassigned animation')
  return { scenes: scenes.length, clips: clips.length }
}

function inspectPart(part, files) {
  assert(Array.isArray(part.matrix) && part.matrix.length === 16 && part.matrix.every(Number.isFinite), 'Invalid mount matrix')
  const states = part.states === undefined ? [undefined] : Object.keys(part.states)
  assert(states.length, 'Empty state declaration')
  for (const state of states) {
    assert(state === undefined || ATTACHMENT_STATES.includes(state), `Unsupported preview state: ${state}`)
    const options = attachmentOptions(part, state)
    assert(options.length, `Ambiguous or invalid preview entry: ${part.file} / ${state}`)
    for (const { file, scene } of options) {
      cosmeticPath('attachments', file)
      if (!files.has(file)) files.set(file, new Map())
      const entries = files.get(file)
      if (!entries.has(scene)) entries.set(scene, { part, state })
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
        inspectPart(part, files)
        mounts.set(id, { key, part, choices, partial: placement.partial })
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

async function inspectPackage(files, readFile) {
  const io = new NodeIO()
  const support = { scenes: 0, partial: 0, unboundChannels: 0, particles: Object.create(null) }
  const verified = { bytes: 0, scenes: 0, clips: 0, support }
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
      verified.scenes += result.scenes
      verified.clips += result.clips
    } catch (error) {
      throw new Error(`${file}: ${error.message}`, { cause: error })
    }
  }
  return { verified, samples }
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
    const { renderAttachments } = await import('./browser-attachment-rollout.mjs')
    if (prior) rollbackRendering = await renderAttachments(prior.samples, readPrevious)
    rendering = await renderAttachments(samples, pack.verified)
  }
  const limited = Object.keys(newPartial).length || Object.keys(addedPartial).length
  const missingDraws = [rendering, rollbackRendering].some(result =>
    result && (result.noDraw.length || result.missingRates.length
      || [...result.nested, ...result.paths].some(row => !(row.samples > 0 && row.changed === row.samples))
      || result.history.some(row => !row.indices)))
  return {
    status: limited || missingDraws ? 'review' : 'compatible',
    rollback: { release: version.release, ...before.counts, ...prior?.verified, rendering: rollbackRendering },
    candidate: { client: index.gameVersion, index: pack.files.get('index.json').sha256, ...after.counts, ...verified },
    newPartial,
    addedPartial,
    rendering,
  }
}

if (import.meta.main) {
  const [, , baseline, candidate, option] = process.argv
  if (!baseline || !candidate || (option && !['--browser', '--compare-browser'].includes(option))) {
    throw new Error('Usage: node verify-attachment-rollout.mjs <release root> <candidate attachments> [--browser | --compare-browser]')
  }
  const report = await verifyRollout(baseline, candidate, option === '--compare-browser' ? 'both' : option === '--browser')
  console.log(JSON.stringify(report, null, 2))
  if (report.status === 'review') process.exitCode = 2
}
