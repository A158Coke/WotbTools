import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { NodeIO } from '@gltf-transform/core'
import { verifyIgnoredActions, verifyParticleTargets } from './verify-ignored-actions.mjs'
import { motionPoseSamples } from './verify-motion-cues.mjs'
import {
  ATTACHMENT_STATES, attachmentInGarage, attachmentOptions, attachmentPartial, attachmentPreviewStates, cosmeticPath,
} from '../src/scene/tankViewer/appearance.ts'
import {
  addBindingProof, collectSupport, openPreviewPackage, openRelease, sceneReport, verifySceneBindings,
} from './verify-scene-assets.mjs'

function registerReference(entries, scene, { id, part, state, variant }) {
  if (!entries.has(scene)) entries.set(scene, { part, state, references: [] })
  const sample = entries.get(scene)
  // One physical draw, many declarations. A known partial on one mount
  // must not mask actual execution on another, complete registration.
  if (attachmentPartial([sample.part], sample.state) && !attachmentPartial([part], state)) {
    sample.part = part
    sample.state = state
  }
  sample.references.push({ id, state, variant, part })
}

function inspectPart(part, files, id) {
  assert(part.speedPreview === undefined, 'Speed preview requires a state selector')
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

function compareMount(old, next, groups) {
  // A previously static part supplies the baseline for each selectable
  // replacement. Keep this subset separate from like-for-like state changes.
  for (const state of limitedStates(next)) {
    const added = !old || (old.part.states && !old.choices.includes(state))
    if (!added && attachmentPartial([old.part], state, old.partial)) continue
    const name = next.key + '/' + (state ?? 'default')
    const count = table => table.set(name, (table.get(name) ?? 0) + 1)
    count(added ? groups.addedPartial : groups.newPartial)
    if (old && !old.part.states && state !== undefined) count(groups.fromStatic)
  }
}

function compare(before, after) {
  verifyExistingEntries(before, after)
  const groups = { newPartial: new Map(), addedPartial: new Map(), fromStatic: new Map() }
  for (const [id, next] of after.mounts) compareMount(before.mounts.get(id), next, groups)
  return Object.fromEntries(Object.entries(groups).map(([name, counts]) => [name, Object.fromEntries(counts)]))
}

// Check the declared archive independently of the renderer. A missing
// observer can leave a malformed row undrawn, so a browser pass alone
// isn't evidence that its clock or modifier is usable.
function checkSpeedCurve(line, end, limit, modifier = false) {
  const { keys, hold } = line ?? {}
  assert(Array.isArray(keys) && keys.length >= (modifier ? 2 : 1) && keys.length <= (modifier ? 8 : 64))
  assert(Array.isArray(hold) && hold.length === keys.length && hold.every(v => v === 0 || (!modifier && v === 1)))
  assert(keys.every(k => Array.isArray(k) && k.length === 4 && k.every(Number.isFinite)))
  assert(keys[0][0] === 0 && keys.at(-1)[0] <= end)
  if (modifier) assert(keys[0][1] === 0 && keys.at(-1)[1] === 1)
  for (const [i, [t, value, outgoing, incoming]] of keys.entries()) {
    assert(value >= 0 && value <= limit)
    if (!keys[i + 1]) continue
    const [next, target] = keys[i + 1]
    const span = next - t
    assert(span > 0)
    if (modifier) {
      assert(target >= value && outgoing === (target - value) / span && incoming === outgoing)
    } else {
      assert(Math.abs(value + span * outgoing / 3) <= limit && Math.abs(target - span * incoming / 3) <= limit)
    }
  }
}

function checkRateGeometry(row) {
  const vector = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite)
  assert(vector(row.position, 3) && vector(row.color, 3))
  assert(vector(row.rectSize, 3) && row.rectSize.every(x => x >= 0))
  assert([row.size, row.sizeVariation].every(v => vector(v, 2) && v.every(x => x >= 0)))
  assert([row.radius, row.innerRadius, row.range, row.angleBase, row.angleVariation,
    row.rotation, row.rotationVariation, row.spin, row.alpha].every(Number.isFinite))
  assert(row.alpha >= 0 && row.alpha <= 1 && row.innerRadius >= 0 && row.innerRadius <= row.radius)
  assert(Array.isArray(row.frames) && row.frames.length > 0 && row.frames.length <= 64
    && row.frames.every(frame => vector(frame, 8)))
  for (const curve of [row.alphaOverLife, row.sizeOverLife]) {
    assert(Array.isArray(curve) && curve.length > 0 && curve.length <= 8
      && curve.every((pair, i) => vector(pair, 2) && pair[0] >= 0 && pair[1] >= 0
        && (i === 0 || pair[0] > curve[i - 1][0])))
  }
}

function checkSpeedLayer(row, textures) {
  assert(row?.shape === 'rect' && row.blend === 'additive' && row.clearOnRestart === true && row.offset === 0)
  assert(Number.isSafeInteger(row.texture) && textures?.[row.texture])
  assert(Number.isSafeInteger(row.orientation) && row.orientation > 0 && row.orientation <= 15)
  assert(Array.isArray(row.birthWindow) && row.birthWindow.length === 2)
  const [start, end] = row.birthWindow
  assert([start, end, row.duration, row.count, row.countVariation, row.life, row.lifeVariation].every(Number.isFinite))
  assert(start >= 0 && end - start >= 1 / 60 && end <= row.duration && row.duration <= 1024)
  assert(row.count > 0 && row.countVariation >= 0 && row.count + row.countVariation <= 60)
  assert(row.life > 0 && row.lifeVariation >= 0 && row.life + row.lifeVariation <= 6)
  assert(row.speed === 0 && row.speedVariation === 0)
  const otherClocks = ['effectCues', 'layerLoop', 'spawnWindow', 'mapSingleCycle', 'repeatCount', 'prewarm',
    'socketStepPoses', 'socketBirthPoses', 'parentPath', 'parentBurst', 'nestedSource', 'singleParticle',
    'startEvent', 'stopAt', 'destructibleId', 'forceCycle', 'constantForces', 'frequencyWinds', 'simpleForce',
    'particleGravity', 'pointGravity', 'flow', 'noise', 'winds', 'wind', 'stretchVelocity', 'ignoreWorldScale',
    'environmentFog', 'velocityOverLife']
  assert(!otherClocks.some(key => Object.hasOwn(row, key)), 'Unexpected speed layer clock')
  checkRateGeometry(row)
  checkSpeedCurve(row.speedModifier, 1, 1, true)
  checkSpeedCurve(row.countSegments, end, row.count)
  checkSpeedCurve(row.countVariationSegments, end, row.countVariation)
  if (start) assert(row.countSegments.keys.length === 1 && row.countVariationSegments.keys.length === 1)
}

function verifySpeedRegistrations(references, extras, textures) {
  const envelope = extras?.wotbSpeedRates
  const support = extras?.wotbPreviewSupport
  const requires = support?.particles?.requires_vehicle_speed
  if (envelope !== undefined) {
    assert(envelope?.schema === 1 && Array.isArray(envelope.layers) && envelope.layers.length > 0
      && envelope.layers.length <= 16 && requires === envelope.layers.length && support.partial === true,
    'Invalid speed layer count or diagnostics')
    for (const row of envelope.layers) checkSpeedLayer(row, textures)
  } else assert.equal(requires, undefined, 'Missing speed envelope')
  for (const { part, state } of references) {
    const selector = part.states?.[state]
    if (envelope === undefined) assert.equal(selector?.speedPreview, undefined, 'Unexpected speed preview')
    else assert(state && selector?.speedPreview === true && selector.partial === true && part.source === support.source,
      'Mismatched speed preview registration')
  }
}

// Load the product validator once without running a dev server. The path
// comes from this checkout, never from the candidate or its metadata.
let pointSchema
async function pointValidator() {
  const { runnerImport } = await import('vite')
  const root = fileURLToPath(new URL('../', import.meta.url))
  const path = fileURLToPath(new URL('../src/scene/playback/ambientParticleSchema.ts', import.meta.url))
  const { module } = await runnerImport(path, { root })
  return module.particlesEntry
}

// A deterministic preview cannot certify the original direction table,
// allocation order or moving host. Every mount must report those gaps.
async function verifyPointRegistrations(references, extras, json) {
  const rows = (extras?.ambientParticles ?? []).filter(row => row?.pointGravity !== undefined)
  const support = extras?.wotbPreviewSupport
  const declared = support?.particles?.requires_point_gravity_inputs
  if (!rows.length) return assert.equal(declared, undefined, 'Missing point gravity layer')
  assert(support?.partial === true && rows.length === declared, 'Missing point gravity evidence gap')
  for (const { part, state } of references) {
    assert(part.source === support.source && attachmentPartial([part], state), 'Unmarked point gravity mount')
  }
  const valid = await (pointSchema ??= pointValidator())
  for (const row of rows) {
    assert(valid(row) && Number.isInteger(row.prewarm), 'Unsupported point gravity layer')
    checkRateGeometry(row)
    const texture = json.textures?.[row.texture]
    assert(Number.isSafeInteger(row.texture) && row.texture >= 0 && Number.isSafeInteger(texture?.sampler))
    const sampler = json.samplers?.[texture.sampler]
    assert(sampler?.wrapS === 33071 && sampler.wrapT === 33071 && sampler.magFilter === 9729 && sampler.minFilter === 9729)
  }
}

async function inspectPackage(files, readFile) {
  const io = new NodeIO()
  const verified = { bytes: 0, limitations: [], ...sceneReport() }
  const samples = []
  for (const [file, references] of files) {
    const bytes = readFile(file)
    try {
      const doc = await io.binaryToJSON(bytes)
      const { json } = doc
      const result = verifySceneBindings(json, references.keys())
      assert(!json.nodes?.some(n => n.extras?.wotbSpeedRates !== undefined), 'Speed layers require a scene owner')
      assert(!json.nodes?.some(n => n.extras?.ambientParticles?.some(row => row?.pointGravity !== undefined)),
        'Point gravity requires a scene owner')
      for (const [scene, { part, state, references: registrations }] of references) {
        const selected = json.scenes[scene ?? json.scene ?? 0]
        verifySpeedRegistrations(registrations, selected.extras, json.textures)
        await verifyPointRegistrations(registrations, selected.extras, json)
        recordSupport(verified, selected.extras?.wotbPreviewSupport, part, state, file, scene ?? json.scene ?? 0)
        for (const action of verifyIgnoredActions(selected.extras?.wotbPreviewSupport, readFile)) {
          verified.ignoredActions ??= []
          verified.ignoredActions.push({ file, scene, state, action })
        }
        const resolution = verifyParticleTargets(selected.extras?.wotbPreviewSupport, readFile)
        if (resolution) {
          assert(state == null && !selected.extras.wotbPreviewSupport.actionPartial, 'Unexpected particle target scope')
          verified.particleTargets ??= []
          verified.particleTargets.push({ file, scene, resolution })
        }
        samples.push({ file, scene, part, state, clips: selected.extras?.wotbPreviewAnimations,
          motionPoses: motionPoseSamples(doc, selected) })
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
  const { previous, version } = openRelease(baseline)
  const before = catalogue(JSON.parse(previous.verified('attachments/index.json')))
  for (const file of before.files.keys()) assert(previous.files.has('attachments/' + file), `Missing rollback file: ${file}`)
  const pack = openPreviewPackage(candidate)
  const index = JSON.parse(pack.verified('index.json'))
  const after = catalogue(index)
  for (const file of pack.files.keys()) {
    if (file.startsWith('parts/') && file.endsWith('.glb')) assert(after.files.has(file), `Unreferenced GLB: ${file}`)
  }
  const { newPartial, addedPartial, fromStatic } = compare(before, after)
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
    fromStatic,
    runtime,
    rendering,
  }
}

function missingDraws(result) {
  return result && (result.noDraw.length || result.missingRates.length || result.missingLayers?.length
    || [...result.nested, ...result.paths, ...(result.rateBirths ?? []), ...(result.socketBursts ?? [])].some(row => !(row.samples > 0 && row.changed === row.samples))
    || [...(result.meshBirths ?? []), ...(result.spriteBirths ?? [])].some(row => !row.checks
      || row.layerChecks?.length !== row.layers || row.layerChecks?.some(count => !count))
    || result.history.some(row => !row.indices))
}

// Registrations can share one GLB. Check each registration's selectors, but
// load and render each distinct binary scene only once.
export function presetStates(preset) {
  assert(preset.partial === undefined || typeof preset.partial === 'boolean', 'Invalid preset partial flag')
  const states = preset.states === undefined ? [[undefined, { scene: 0, partial: preset.partial }]] : Object.entries(preset.states)
  assert(states.length && states.every(([name, row]) =>
    (name === undefined || ATTACHMENT_STATES.includes(name)) && Number.isSafeInteger(row?.scene)
      && (row.partial === undefined || typeof row.partial === 'boolean')), 'Invalid preset states')
  return states.map(([name, row]) => [name, { ...row, partial: row.partial ?? preset.partial }])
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
      files.get(preset.file).push({ preset, states, key: item.key, tank })
    }
  }
  assert(report.registrations > 0, 'No camouflage presets')
  return files
}

export async function verifyCamouflage(candidate, browser = false) {
  const pack = openPreviewPackage(candidate)
  const report = { registrations: 0, failed: [], partial: 0, files: 0, limitations: [], ...sceneReport() }
  const files = presetFiles(JSON.parse(pack.verified('index.json')), report)
  report.files = files.size
  const samples = await inspectPresets(files, pack, report)
  if (browser && samples.length) {
    const { renderAttachments } = await import('./browser-attachment-rollout.mjs')
    report.rendering = await renderAttachments(samples, pack.verified)
  }
  const limited = report.partial || report.support.partial || report.failed.length || report.motion.unboundChannels || report.motion.unboundOwners
    || report.rendering?.partial || missingDraws(report.rendering)
  return { status: limited ? 'review' : 'verified', ...report }
}

// Keep one record per binary scene, including every overlapping cause.
// Aggregate counts alone cannot tell which state still blocks a rollout.
function recordSupport(report, support, part, state, file, scene) {
  collectSupport(report.support, support, part, state)
  if (!support?.partial) return
  const { source, actionPartial, unboundChannels, particles } = support
  const limits = Object.entries(particles).filter(([name, n]) => n > 0 && !name.startsWith('rendered'))
  report.limitations.push({ file, scene, state, source, actionPartial, unboundChannels, particles: Object.fromEntries(limits) })
}

function verifyPresetSupport({ preset, row, extras, support, key, tank, state }) {
  if (preset.source !== undefined || support !== undefined) {
    const label = key + '/' + tank + '/' + (state ?? 'default')
    assert(support && preset.source === support.source, 'Invalid preset support source: ' + label)
    assert.equal(support.partial, row.partial ?? false, 'Inconsistent preset index: ' + label)
    assert.equal(support.partial, extras.wotbCosmeticsPartial ?? false, 'Inconsistent preset scene: ' + label)
  }
}

async function inspectPresets(files, pack, report) {
  const samples = []
  const io = new NodeIO()
  for (const [file, registrations] of files) {
    const doc = await io.binaryToJSON(pack.verified(file))
    const { json } = doc
    const seen = new Set()
    for (const { preset, states, key, tank } of registrations) {
      const proof = verifySceneBindings(json, states.map(([, row]) => row.scene))
      if (!seen.size) addBindingProof(report, proof)
      for (const [state, row] of states) {
        const extras = json.scenes[row.scene].extras ?? {}
        const support = extras.wotbPreviewSupport
        verifyPresetSupport({ preset, row, extras, support, key, tank, state })
        if (seen.has(row.scene)) continue
        seen.add(row.scene)
        recordSupport(report, support, preset, state, file, row.scene)
        samples.push({ file, scene: row.scene, state, preset, motionPoses: motionPoseSamples(doc, json.scenes[row.scene]) })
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
