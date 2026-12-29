import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { validMotionClock, validMotionCue, validRelayPeriod } from '../src/scene/motionClock.ts'
import {
  attachmentPartial, cosmeticPath, previewAnimations,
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

export function openPreviewPackage(candidate) {
  const root = realpathSync(candidate)
  const bytes = read(root, 'inventory.json')
  return { ...inventory(root, JSON.parse(bytes).files), inventoryDigest: digest(bytes), inventoryBytes: bytes.length }
}

// Standalone map exports have no release manifest. Snapshot each local
// output once and require identical bytes when other map IDs reuse it.
export function openMapExamples(folder, [source, ...ids]) {
  const root = realpathSync(folder)
  const { client, maps } = JSON.parse(readFileSync(source))
  const rows = new Map()
  const samples = (ids.length ? ids : Object.keys(maps)).map(id => {
    const match = /^([a-z0-9_-]+)\/[^/]+\.sc2$/i.exec(maps[id])
    assert(match && /^[1-9]\d*$/.test(id), 'Missing map registration ' + id)
    const path = match[1] + '.glb'
    if (!rows.has(path)) {
      const bytes = read(root, path)
      assert.equal(bytes.readUInt32LE(0), 0x46546c67)
      rows.set(path, { path, bytes: bytes.length, sha256: digest(bytes) })
    }
    return { id: Number(id), path, sha256: rows.get(path).sha256 }
  })
  assert(samples.length && new Set(samples.map(row => row.id)).size === samples.length, 'Empty or duplicate map IDs')
  return { previous: inventory(root, rows.values()), version: { client }, samples }
}

export function sceneNodes(doc, scene) {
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
  return { clocks: 0, located: 0, restarted: 0, scaled: 0, rewinding: 0, clips: 0, owners: 0, unboundOwners: 0, tracks: 0, boundChannels: 0,
    unboundChannels: 0, outsideSkinChannels: 0, nonFiniteOutside: 0 }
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

function skinInventory(doc, index, used) {
  const skin = doc.skins?.[index]
  const uids = skin?.extras?.wotbJointUids
  assert(Number.isSafeInteger(index) && used.has(index) && Array.isArray(skin?.joints)
    && Array.isArray(uids) && uids.length && uids.length === skin.joints.length
    && uids.length === new Set(uids).size, 'Invalid motion skin inventory')
  return { skin, uids }
}

// DAVA SimpleMotion visits every joint of the owner and looks up its exact
// UID in the DVAF. A prop shared by several skins can carry other tracks.
// Reconstruct this relation from the scene's drawn skins, independently
// of both the per-track target list and the emitted animation channels.
function skinTargets(proof, doc, nodes) {
  assert(proof.unboundOwners === 0 && Array.isArray(proof.skins) && proof.skins.length === proof.owners
    && new Set(proof.skins).size === proof.owners, 'Invalid motion skins')
  const used = new Set()
  for (const node of nodes) {
    const { skin, mesh } = doc.nodes[node]
    if (Number.isSafeInteger(mesh) && doc.meshes?.[mesh]) used.add(skin)
  }
  const expected = new Map()
  const source = new Set(proof.tracks.map(track => track?.uid))
  const owned = new Set()
  for (const index of proof.skins) {
    const { skin, uids } = skinInventory(doc, index, used)
    let bound = false
    for (const [i, uid] of uids.entries()) {
      const target = skin.joints[i]
      assert(typeof uid === 'string' && uid && nodes.has(target) && !owned.has(target), 'Invalid motion joint')
      owned.add(target)
      if (!source.has(uid)) continue
      bound = true
      if (!expected.has(uid)) expected.set(uid, [])
      expected.get(uid).push(target)
    }
    assert(bound, 'Unbound motion skin')
  }
  return expected
}

function verifyClock(clip, counts, accessors) {
  const clock = clip.extras?.wotbMotionClock
  if (clock !== undefined) {
    assert(validMotionClock(clock) && clip.samplers?.length && clip.samplers.every(({ input }) => {
      const end = accessors?.[input]?.max?.[0]
      return Number.isFinite(end) && end >= 0 && validMotionClock(clock, end)
    }), 'Invalid source motion clock')
    counts.clocks++
    if (clock.playbackRate !== 1) counts.scaled++
    if (clock.rewindOnFinish) counts.rewinding++
  }
}

function excludedSamples(track, outside) {
  const paths = track.nonFiniteOutside
  if (paths === undefined) return 0
  assert(outside && Array.isArray(paths) && paths.length > 0 && paths.length === new Set(paths).size
    && paths.every(path => track.paths.includes(path)), 'Invalid excluded motion samples')
  return paths.length
}

function verifyMotionTargets(clip, counts, doc, nodes) {
  verifyClock(clip, counts, doc.accessors)
  const proof = clip.extras?.wotbMotionBinding
  if (proof === undefined) return
  assert((proof?.schema === 1 || proof?.schema === 2) && Array.isArray(proof.tracks) && proof.tracks.length > 0
    && Number.isSafeInteger(proof.owners) && proof.owners > 0
    && Number.isSafeInteger(proof.unboundOwners) && proof.unboundOwners >= 0 && proof.unboundOwners < proof.owners,
  'Invalid motion ownership')
  const emitted = new Set(clip.channels.map(({ target }) => target.node + ':' + target.path))
  assert.equal(emitted.size, clip.channels.length, 'Duplicate animation writes')
  const expected = proof.schema === 2 ? skinTargets(proof, doc, nodes) : null
  const seen = new Set()
  for (const track of proof.tracks) {
    const missing = verifyTrack(track, proof.owners - proof.unboundOwners, seen, emitted)
    counts.nonFiniteOutside += excludedSamples(track, expected && missing)
    if (expected) {
      assert.deepEqual(track.targets, expected.get(track.uid) ?? [], 'Wrong motion joint binding')
      counts.outsideSkinChannels += missing
    } else {
      counts.unboundChannels += missing
    }
  }
  assert.equal(emitted.size, 0, 'Motion channels with no source')
  counts.clips++
  counts.owners += proof.owners
  counts.unboundOwners += proof.unboundOwners
  counts.tracks += proof.tracks.length
  counts.boundChannels += clip.channels.length
}

function verifySchedule(schedule, active, motion) {
  if (schedule === undefined) return
  assert(schedule && typeof schedule === 'object' && !Array.isArray(schedule), 'Invalid motion schedule')
  for (const [name, cues] of Object.entries(schedule)) {
    const matches = active.filter(clip => clip.name === name)
    assert(matches.length === 1 && Array.isArray(cues), 'Ambiguous or missing motion cue owner')
    for (const cue of cues) {
      assert(validMotionCue(cue, matches[0].extras?.wotbMotionClock), 'Invalid motion cue')
      if (cue.frameOffset !== undefined) motion.located++
      if (cue.restartFrame !== undefined) motion.restarted++
    }
  }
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
    const { wotbAttachmentRelayPeriod: period, wotbAttachmentMotion: schedule } = scene.extras ?? {}
    verifySchedule(schedule, active, motion)
    if (period !== undefined) {
      assert(validRelayPeriod(period, schedule) && active.every(clip => Object.hasOwn(schedule, clip.name)),
        'Invalid attachment relay or incomplete relay cues')
    }
    for (const clip of active) {
      assert(!owners.has(clip), `Animation shared across scenes: ${id}`)
      owners.add(clip)
      assert(clip.channels?.length, `Empty animation in scene ${id}`)
      verifyMotionTargets(clip, motion, doc, nodes)
      for (const channel of clip.channels) {
        assert(nodes.has(channel.target.node), `Animation target outside scene ${id}`)
      }
    }
  }
  assert.equal(owners.size, clips.length, 'Unassigned animation')
  return { scenes: scenes.length, clips: clips.length, motion }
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
  if (support.actionPartial) summary.actionPartial = (summary.actionPartial ?? 0) + 1
  summary.scenes++
  summary.unboundChannels += support.unboundChannels
  if (limited) summary.partial++
}

export function addBindingProof(report, proof) {
  report.scenes += proof.scenes
  report.clips += proof.clips
  for (const key of Object.keys(proof.motion)) report.motion[key] += proof.motion[key]
}

export function openRelease(baseline) {
  const oldRoot = realpathSync(baseline)
  const version = JSON.parse(read(oldRoot, 'version.json'))
  const manifest = read(oldRoot, 'manifest.json')
  assert.equal(digest(manifest), version.manifest_sha256, 'Release manifest mismatch')
  const { files, data_version: dataVersion } = JSON.parse(manifest)
  const previous = inventory(oldRoot, files)
  return { version, previous, dataVersion }
}

export function sceneReport() {
  return {
    scenes: 0, clips: 0, motion: motionCounts(),
    support: { scenes: 0, partial: 0, actionPartial: 0, unboundChannels: 0, particles: Object.create(null) },
  }
}
