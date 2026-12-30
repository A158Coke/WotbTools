import assert from 'node:assert/strict'
import { NodeIO } from '@gltf-transform/core'
import { cosmeticPath, previewAnimations } from '../src/scene/tankViewer/appearance.ts'
import { renderLocal } from './browser-attachment-rollout.mjs'
import { presetStates } from './verify-attachment-rollout.mjs'
import { motionPoseSamples } from './verify-motion-cues.mjs'
import { collectSupport, openPreviewPackage, openRelease, sceneReport, verifySceneBindings } from './verify-scene-assets.mjs'

function catalogue(index) {
  assert(index.schema === 1 && Array.isArray(index.items) && index.items.length, 'Invalid camouflage index')
  const keys = new Set()
  for (const { key } of index.items) {
    assert(typeof key === 'string' && key && !keys.has(key), 'Missing or duplicate camouflage registration')
    keys.add(key)
  }
  return new Map(index.items.map(item => [item.key, item.presets ?? {}]))
}

// Compare the same named states, never a static fallback, a new state,
// or two different presets. A focused candidate can contain a subset.
export function namedCamouflageChanges(before, after) {
  const old = catalogue(before)
  const changes = []
  for (const [key, presets] of catalogue(after)) {
    for (const [id, current] of Object.entries(presets)) {
      const tank = Number(id)
      assert(Number.isSafeInteger(tank) && tank > 0 && String(tank) === id, 'Invalid tank id')
      const previous = old.get(key)?.[id]
      if (!previous) continue
      const label = key + '/' + id
      assert(typeof current.preset === 'string' && current.preset && current.preset === previous.preset,
        'Changed preset: ' + label)
      const prior = new Map(presetStates(previous.preview))
      for (const [state, row] of presetStates(current.preview)) {
        if (state === undefined || !prior.has(state) || !row.partial || prior.get(state).partial) continue
        changes.push({ key, tank, state, preset: current.preset, previous: previous.preview, candidate: current.preview })
      }
    }
  }
  return changes
}

// This probe starts at zero and turns only once. Calculate the next
// alarm directly from its absolute deadline. Do not consult the viewer
// history or assume that any change in pose is the right change.
export function hostPoseChannels(doc, scene, input) {
  const checks = []
  motionPoseSamples(doc, scene, ({ period, thresholdDeg }, duration, channels) => {
    assert(input.start === 0 && input.turn > input.early && Math.abs(input.angleDeg) <= 180)
    let tick = Math.max(1, Math.floor(input.turn / period))
    if (tick * period < input.turn) tick++
    const deadline = tick * period
    assert(Number.isSafeInteger(tick) && Number.isSafeInteger(Math.ceil(input.later / period))
      && (tick - 1) * period < input.turn && deadline >= input.turn, 'Ambiguous turret deadline')
    const frame = t => Math.abs(input.angleDeg) >= thresholdDeg ? Math.max(0, Math.min(duration, t - deadline)) : 0
    for (const sample of channels) {
      const [name, property, rest] = sample(0)
      checks.push({ name, property, rest, reveal: sample(frame(input.reveal))[2], later: sample(frame(input.later))[2] })
    }
  })
  return checks
}

async function inspect(pack, side, preview, state, files, input) {
  assert(typeof preview.file === 'string' && !preview.error, 'Missing ' + side + ' preview')
  const file = preview.file
  cosmeticPath('camouflage', file)
  const path = side === 'previous' ? 'camouflage/' + file : file
  const alias = side + '/' + file
  const bytes = pack.verified(path)
  const doc = await new NodeIO().binaryToJSON(bytes)
  const json = doc.json
  assert([...(json.buffers ?? []), ...(json.images ?? [])].every(item => item.uri === undefined),
    'Expected embedded preview assets')
  const states = new Map(presetStates(preview))
  verifySceneBindings(json, [...states.values()].map(row => row.scene))
  const entry = states.get(state)
  const scene = json.scenes[entry.scene]
  const extras = scene.extras ?? {}
  const support = extras.wotbPreviewSupport
  if (support !== undefined || preview.source !== undefined) {
    assert(support, 'Missing preview diagnostics')
    collectSupport(sceneReport().support, support, preview, state)
    assert.equal(support.partial, entry.partial ?? false, 'Preview diagnostics differ from index')
  }
  assert.equal(extras.wotbCosmeticsPartial ?? false, entry.partial ?? false, 'Inconsistent state flag')
  // Validate driver/clip names and their clock and channel accessors.
  const channels = hostPoseChannels(doc, scene, input)
  const active = previewAnimations(json.animations ?? [], extras.wotbPreviewAnimations, json.scenes.length > 1)
  const clips = active.map(clip => ({
    name: clip.name, cues: extras.wotbAttachmentMotion?.[clip.name] ?? null,
    driver: extras.wotbTurretMotion?.bindings?.[clip.name] ?? null,
  }))
  files.set(cosmeticPath('camouflage', alias), () => pack.verified(path))
  return {
    evidence: { file, sha256: pack.files.get(path).sha256, scene: entry.scene, partial: entry.partial ?? false,
      support: support ?? null, clips },
    sample: { file: alias, states: preview.states, partial: preview.partial, channels },
  }
}

async function draw(samples) {
  const { measureCamouflageHost } = await import('/scripts/browser-fixtures/camouflage-host.js')
  const rows = []
  for (const sample of samples) rows.push(await measureCamouflageHost(sample))
  return rows
}

export async function compareCamouflageHost(release, candidate, angleDeg = 120) {
  assert(Number.isFinite(angleDeg) && Math.abs(angleDeg) <= 180, 'Invalid turret angle')
  const { previous, version } = openRelease(release)
  assert(typeof version.release === 'string' && version.release, 'Missing release identity')
  const next = openPreviewPackage(candidate)
  const oldIndex = JSON.parse(previous.verified('camouflage/index.json'))
  const nextIndex = JSON.parse(next.verified('index.json'))
  const changes = namedCamouflageChanges(oldIndex, nextIndex)
  assert(changes.length, 'No comparable named state changed from complete to partial')
  const files = new Map(), rows = [], samples = []
  // A shared relative filename must never make the two loaders see the same bytes.
  const input = { start: 0, early: .3, turn: .5, hidden: 1.1, reveal: 2.25, later: 8, angleDeg }
  for (const { previous: old, candidate: current, ...id } of changes) {
    const row = { ...id }
    const sample = { ...id, input }
    for (const [side, pack, preview] of [['previous', previous, old], ['candidate', next, current]]) {
      const { evidence, sample: asset } = await inspect(pack, side, preview, id.state, files, input)
      row[side] = evidence
      sample[side] = asset
    }
    rows.push(row)
    samples.push(sample)
  }
  const measured = await renderLocal(samples, files, read => read(), draw)
  for (const [index, pair] of measured.entries()) {
    for (const side of ['previous', 'candidate']) rows[index][side].host = pair[side]
  }
  return {
    status: 'review', release: version.release, manifestSha256: version.manifest_sha256,
    candidateInventorySha256: next.inventoryDigest, syntheticInput: input,
    scope: 'Local bone poses under synthetic viewer input. No original replay, traverse limits, visual verdict or release approval.',
    rows,
  }
}

if (import.meta.main) {
  const [, , release, candidate, angle] = process.argv
  assert(process.argv.length === 4 || (process.argv.length === 5 && angle.trim()),
    'Usage: node verify-camouflage-host.mjs <release> <camouflage candidate> [angle-deg]')
  const report = await compareCamouflageHost(release, candidate, angle === undefined ? undefined : Number(angle))
  console.log(JSON.stringify(report, null, 2))
  // A host observation cannot certify an unrecorded input or erase a source limitation.
  process.exitCode = 2
}
