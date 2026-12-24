import assert from 'node:assert/strict'
import { NodeIO } from '@gltf-transform/core'
import { Quaternion } from 'three'
import { openPreviewPackage } from './verify-scene-assets.mjs'

// Evaluate the binary accessors independently of the viewer's mixer and
// playback cursor. A DVAF can outlast the last key of every bound channel.
function valueAt(sampler, t, prop) {
  const input = sampler.getInput().getArray()
  const output = sampler.getOutput()
  assert(input.length && output.getCount() === input.length && sampler.getInterpolation() === 'LINEAR')
  const right = input.findIndex(key => key > t)
  if (right <= 0) return output.getElement(right === 0 ? 0 : input.length - 1, [])
  const a = output.getElement(right - 1, [])
  const b = output.getElement(right, [])
  const k = (t - input[right - 1]) / (input[right] - input[right - 1])
  if (prop === 'quaternion') return new Quaternion(...a).slerp(new Quaternion(...b), k).toArray()
  return a.map((x, i) => x + (b[i] - x) * k)
}

function jointPose(channel, clock) {
  const node = channel.getTargetNode()
  const prop = { translation: 'position', rotation: 'quaternion', scale: 'scale' }[channel.getTargetPath()]
  assert(node.getExtras().mapMotionJoint && prop)
  return [node.getName(), prop, valueAt(channel.getSampler(), clock, prop)]
}

function sampleChannels(frames, channels, { delay, playbackRate, duration, repeats, rewindOnFinish }) {
  const end = delay + duration * (repeats || 1) / playbackRate
  assert(Number.isFinite(end) && end > delay)
  for (const time of [delay, delay + duration * 0.375 / playbackRate, end - 1e-5, end, end + 1e-5]) {
    if (time < delay) continue
    const clock = repeats && time >= end ? (rewindOnFinish ? 0 : duration) : (time - delay) * playbackRate % duration
    if (!frames.has(time)) frames.set(time, [])
    for (const channel of channels) frames.get(time).push(jointPose(channel, clock))
  }
}

function sampleClips(root, scene) {
  const rows = scene.getExtras().mapMotions ?? []
  const clips = root.listAnimations()
  assert.equal(clips.length, rows.length)
  const frames = new Map(), scheduled = new Set()
  for (const { clip, delay, playbackRate, duration, repeats, rewindOnFinish, startEvent } of rows) {
    assert(!startEvent && [delay, playbackRate, duration, duration / playbackRate].every(Number.isFinite)
      && delay >= 0 && playbackRate > 0 && duration > 0
      && Number.isSafeInteger(repeats) && repeats >= 0 && typeof rewindOnFinish === 'boolean')
    assert(!scheduled.has(clip), 'Duplicate garage clip ' + clip)
    scheduled.add(clip)
    const matches = clips.filter(animation => animation.getName() === clip)
    assert.equal(matches.length, 1, 'Expected one garage clip ' + clip)
    const channels = matches[0].listChannels()
    assert(channels.length > 0)
    sampleChannels(frames, channels, { delay, playbackRate, duration, repeats, rewindOnFinish })
  }
  return Array.from(frames, ([at, poses]) => ({ at, poses })).sort((a, b) => a.at - b.at)
}

export async function verifyGarages(candidate, browser) {
  const pack = openPreviewPackage(candidate)
  const index = JSON.parse(pack.verified('index.json'))
  assert(index.schema === 1 && index.scenes?.length && index.scenes.some(item => item.id === index.default))
  const samples = [], inventory = []
  const io = new NodeIO()
  for (const garage of index.scenes) {
    const { file, id, anchor, scenePlayback } = garage
    assert(id && file && !inventory.some(row => row.id === id || row.file === file))
    const root = (await io.readBinary(pack.verified(file))).getRoot()
    const scene = root.getDefaultScene()
    assert.equal(scene.getExtras().garageId, id)
    assert.deepEqual(scene.getExtras().anchor, anchor)
    const frames = sampleClips(root, scene)
    const clips = root.listAnimations().length
    const effects = {}
    scene.traverse(node => {
      for (const key of ['ambientParticles', 'ambientSprites', 'ambientMeshParticles']) {
        const rows = node.getExtras()[key]
        if (!rows) continue
        assert(Array.isArray(rows) && rows.every(row => !row.startEvent && row.destructibleId === undefined))
        effects[key] = (effects[key] ?? 0) + rows.length
      }
    })
    if (scenePlayback) {
      assert.equal(clips, scenePlayback.clips)
      assert.deepEqual(effects, scenePlayback.effects)
    }
    samples.push({ file, garage: { id, file, anchor }, frames })
    inventory.push({ id, file, clips, effects, visibleMotions: scenePlayback?.visibleMotions,
      rejected: scenePlayback?.rejected, missing: garage.missingTextures, unsupported: garage.unsupportedObjects })
  }
  let rendering
  if (browser) {
    const { renderAttachments } = await import('./browser-attachment-rollout.mjs')
    rendering = await renderAttachments(samples, pack.verified)
    assert.equal(rendering.garages.length, samples.length)
  }
  const review = inventory.some(row => row.missing?.length || Object.keys(row.unsupported ?? {}).length
    || Object.keys(row.rejected ?? {}).length || row.visibleMotions > row.clips)
    || rendering?.partial || rendering?.noDraw.length || rendering?.missingRates.length || rendering?.missingLayers?.length
    || rendering?.garages.some(item => item.moving !== item.submitted)
  return { status: review ? 'review' : 'verified', client: index.gameVersion, inventory, rendering }
}

if (import.meta.main) {
  const [, , folder, mode] = process.argv
  assert(folder && (!mode || mode === '--browser'), 'Usage: node verify-garage-rollout.mjs <garage> [--browser]')
  const report = await verifyGarages(folder, mode === '--browser')
  console.log(JSON.stringify(report, null, 2))
  if (report.status === 'review') process.exitCode = 2
}
