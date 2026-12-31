import assert from 'node:assert/strict'
import { jointAddress } from './browser-fixtures/preview-joints.js'
import { GLB_BUFFER } from '@gltf-transform/core'
import { Quaternion } from 'three'

function samples(doc, index, width) {
  const { json, resources } = doc
  const accessor = json.accessors[index]
  const view = json.bufferViews[accessor.bufferView]
  const stride = view.byteStride ?? width * 4
  const offset = accessor.byteOffset ?? 0
  assert(view.buffer === 0 && accessor.componentType === 5126 && !accessor.sparse
    && Number.isSafeInteger(accessor.count) && accessor.count > 0 && stride >= width * 4
    && accessor.type === (width === 1 ? 'SCALAR' : 'VEC' + width)
    && offset + stride * (accessor.count - 1) + width * 4 <= view.byteLength, 'Invalid clip accessor')
  const bytes = resources[GLB_BUFFER]
  const buffer = new DataView(bytes.buffer, bytes.byteOffset + (view.byteOffset ?? 0), view.byteLength)
  const read = (i, c) => buffer.getFloat32(offset + stride * i + c * 4, true)
  return { count: accessor.count, read }
}

function validateKeys(time, values, width, clock) {
  let previous = -1
  for (let index = 0; index < time.count; index++) {
    const at = time.read(index, 0)
    assert(Number.isFinite(at) && at >= 0 && at > previous && at <= clock.duration, 'Invalid DVAF key time')
    previous = at
    let nonzero = false
    for (let c = 0; c < width; c++) {
      const value = values.read(index, c)
      assert(Number.isFinite(value), 'Invalid DVAF sample')
      if (value) nonzero = true
    }
    if (width === 4) assert(nonzero, 'Invalid DVAF rotation')
  }
}

export function channelAt(doc, clip, channel) {
  const { target } = channel
  const sampler = clip.samplers[channel.sampler]
  assert((sampler.interpolation ?? 'LINEAR') === 'LINEAR')
  const width = target.path === 'rotation' ? 4 : 3
  const time = samples(doc, sampler.input, 1)
  const values = samples(doc, sampler.output, width)
  assert.equal(time.count, values.count)
  if (clip.extras?.wotbMotionBinding?.schema === 2) validateKeys(time, values, width, clip.extras.wotbMotionClock)
  const node = doc.json.nodes[target.node].name
  const property = { translation: 'position', scale: 'scale', rotation: 'quaternion' }[target.path]
  assert(node && property)
  const read = index => Array.from({ length: width }, (_, c) => values.read(index, c))
  return t => {
    let left = 0
    while (left + 1 < time.count && time.read(left + 1, 0) <= t) left++
    const right = Math.min(left + 1, time.count - 1)
    const a = read(left), b = read(right)
    const start = time.read(left, 0)
    const fraction = left === right ? 0 : Math.max(0, (t - start) / (time.read(right, 0) - start))
    const expected = width === 4
      ? new Quaternion().fromArray(a).slerp(new Quaternion().fromArray(b), fraction).toArray()
      : a.map((v, i) => v + fraction * (b[i] - v))
    assert(expected.every(Number.isFinite), 'Invalid motion pose')
    return [node, property, expected]
  }
}

function appendInterval(poses, channels, start, span, frame, playbackRate) {
  for (const at of [start, start + span / 2, start + span * .999]) {
    const local = frame + (at - start) * playbackRate
    poses.push({ at, expected: channels.map(sample => sample(local)) })
  }
}

// Walk the authored finish callbacks explicitly. Never use the production
// clock to predict the browser pose, and let the last same-time start win.
function appendPoses(poses, cues, duration, playbackRate, channels) {
  // A lone delayed start has no preceding clip to disambiguate, even
  // when the scene still needs external input after its first play.
  const delayed = cues.length === 1 && cues[0].at > 0 && cues[0].repeats === 1
  for (const [i, cue] of cues.entries()) {
    if (!delayed && cue.frameOffset === undefined && cue.restartFrame === undefined) continue
    let start = cue.at
    let frame = cue.frameOffset ?? 0
    const stop = cues[i + 1]?.at ?? Infinity
    for (let play = 0; play < 3 && start < stop; play++) {
      const end = start + (duration - frame) / playbackRate
      const span = Math.min(end, stop) - start
      appendInterval(poses, channels, start, span, frame, playbackRate)
      if (cue.restartFrame === undefined) break
      frame = cue.restartFrame
      start = end
    }
  }
}

function appendRelayPoses(poses, period, cue, clock, channels) {
  const { duration, playbackRate } = clock
  const span = Math.min(period, duration / playbackRate)
  for (const cycle of [1, 2, 4]) {
    const start = cycle * period + cue.at
    for (const delta of [0, span / 2]) {
      poses.push({ at: start + delta, expected: channels.map(sample => sample(delta * playbackRate)) })
    }
  }
}

// A synthetic observation sequence, separate from the preview's ordinary
// cues. Compare actual joints to GLB channels in both directions. In
// particular the second alarm reverses at the current frame, not the end.
function turretPoses({ period: p, thresholdDeg: angle }, duration, channels) {
  assert(Number.isFinite(p) && p > 0 && Number.isFinite(angle) && angle > 0 && angle <= 180)
  const dt = Math.min(p, duration) / 2
  const first = Math.min(p, duration), last = Math.min(2 * p, duration)
  return [
    [0, angle, 0], [p, angle, 0], [p + dt, 0, dt],
    [2 * p, 0, first], [2 * p + dt, -angle, first - dt],
    [3 * p, -angle, 0], [3 * p + dt, -angle, dt],
    [4 * p, -angle, first], [5 * p, 0, last], [5 * p + dt, 0, last - dt],
  ].map(([at, turretDeg, frame]) => ({ at, turretDeg, expected: channels.map(sample => sample(frame)) }))
}

function validateTurretScene(extras, clips) {
  const driver = extras.wotbTurretMotion
  assert(driver?.schema === 1 && driver.bindings && typeof driver.bindings === 'object'
    && !Array.isArray(driver.bindings) && Object.keys(driver.bindings).length, 'Invalid turret bindings')
  for (const key of ['wotbAttachmentRelayPeriod', 'wotbAttachmentOnce', 'wotbAttachmentLoopStart']) {
    assert(extras[key] === undefined, 'Turret driver conflicts with ' + key)
  }
  for (const name of Object.keys(driver.bindings)) {
    const owners = clips.filter(clip => clip.name === name)
    assert(name && owners.length === 1, 'Missing or ambiguous turret clip')
    const [clip] = owners
    const target = channel => channel.target.node + '/' + channel.target.path
    const driven = new Set(clip.channels.map(target))
    assert(driven.size && driven.size === clip.channels.length, 'Duplicate or missing turret target')
    assert(!clips.some(other => other !== clip && other.channels.some(channel => driven.has(target(channel)))),
      'Competing turret animation channel')
  }
}

function addTurretPoses(poses, driven, driver, clip, channels, cues, period, record) {
  if (!driver || !Object.hasOwn(driver.bindings, clip.name)) return
  const clock = clip.extras.wotbMotionClock
  assert(!period && !cues && clock.playbackRate === 1 && clock.rewindOnFinish === false)
  assert(!driven.has(clip.name), 'Ambiguous turret clip')
  poses.unshift(...turretPoses(driver.bindings[clip.name], clock.duration, channels))
  record?.(driver.bindings[clip.name], clock.duration, channels)
  driven.add(clip.name)
}

// The returning idle has no explicit seek command. A stop at zero followed
// by a loop keeps it inactive through the intro. Sample each from its own
// DVAF clock, including the exact time at which the idle is reactivated.
function returnsToLoop(cues) {
  return Array.isArray(cues) && cues.length === 2 && cues[0].at === 0 && cues[0].repeats === 0
    && cues[1].at > 0 && cues[1].repeats === -1
}

function sampleExchange(poses, cues, channels, clock) {
  const { duration, playbackRate } = clock
  if (returnsToLoop(cues)) appendInterval(poses, channels, cues[1].at, duration / playbackRate, 0, playbackRate)
  if (cues.length === 1 && cues[0].at === 0 && cues[0].repeats === 1) {
    appendInterval(poses, channels, 0, duration / playbackRate, 0, playbackRate)
  }
}

// A fixed-start sibling has no per-clip delay metadata. Resolve every
// channel through its own skin, including clips shared by fixed siblings.
function delayAddresses({ nodes, skins }, scene, clip) {
  const targets = new Map()
  for (const skin of clip.extras.wotbMotionBinding.skins) {
    const roots = scene.nodes.flatMap((id, index) => [id, ...(nodes[id].children ?? [])]
      .some(child => nodes[child].skin === skin && nodes[child].mesh !== undefined) ? [index] : [])
    assert.equal(roots.length, 1, 'Missing or ambiguous delay root')
    skins[skin].joints.forEach((node, i) => {
      assert(!targets.has(node), 'Ambiguous delay joint')
      targets.set(node, jointAddress(roots[0], i))
    })
  }
  return clip.channels.map(({ target }) => {
    assert(targets.has(target.node), 'Unbound delay channel')
    return targets.get(target.node)
  })
}

export function motionPoseSamples(doc, scene, record) {
  const extras = scene.extras
  const schedule = extras?.wotbAttachmentMotion
  const driver = extras?.wotbTurretMotion
  const driven = new Set()
  const poses = []
  const exchange = Object.values(schedule ?? {}).some(returnsToLoop)
  const indices = extras?.wotbPreviewAnimations ?? doc.json.animations?.map((_, i) => i) ?? []
  if (driver !== undefined) validateTurretScene(extras, indices.map(i => doc.json.animations[i]))
  for (const index of indices) {
    const clip = doc.json.animations[index]
    const cues = schedule?.[clip.name]
    const restart = cues?.some(cue => cue.restartFrame !== undefined || cue.frameOffset !== undefined)
    if (!restart && clip.extras?.wotbMotionBinding?.schema !== 2) continue
    const { duration, playbackRate } = clip.extras.wotbMotionClock
    const channels = clip.channels.map(c => channelAt(doc, clip, c))
    const period = extras?.wotbAttachmentRelayPeriod
    addTurretPoses(poses, driven, driver, clip, channels, cues, period, record)
    if (period) appendRelayPoses(poses, period, cues[0], clip.extras.wotbMotionClock, channels)
    if (extras?.wotbPreviewSupport?.requiresDelayInputs) {
      assert(cues?.length === 1 && cues[0].repeats === -1 && !restart && !period, 'Invalid delay schedule')
      const start = cues[0].at, span = duration / playbackRate
      const { nodes } = doc.json
      const keys = delayAddresses(doc.json, scene, clip)
      const scoped = channels.map((sample, i) => t => {
        const [, property, value] = sample(t)
        return [keys[i], property, value]
      })
      const bind = clip.channels.map(({ target }, i) => {
        const node = doc.json.nodes[target.node]
        const defaults = { translation: [0, 0, 0], scale: [1, 1, 1], rotation: [0, 0, 0, 1] }
        const prop = { translation: 'position', rotation: 'quaternion', scale: 'scale' }[target.path]
        return [keys[i], prop, node[target.path] ?? defaults[target.path]]
      })
      if (start > 0) poses.push({ at: start / 2, expected: bind })
      for (const cycle of [0, 1, 3]) appendInterval(poses, scoped, start + cycle * span, span, 0, playbackRate)
    }
    if (cues) {
      // The presence of a returning idle does not change unrelated timelines.
      if (exchange && !period && !restart) sampleExchange(poses, cues, channels, clip.extras.wotbMotionClock)
      appendPoses(poses, cues, duration, playbackRate, channels)
    }
  }
  assert.equal(driven.size, driver ? Object.keys(driver.bindings).length : 0, 'Missing turret clip')
  return poses
}
