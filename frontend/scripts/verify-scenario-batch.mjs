import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { auditLookups } from './verify-scenario-lookups.mjs'
import { planHosts, verifyReceiverActions } from './verify-host-receivers.mjs'
import { verifyHostCallbacks } from './verify-host-callbacks.mjs'
import { openPreviewPackage } from './verify-scene-assets.mjs'
import { loadPinnedReplayWasm } from './pinned-replay-wasm.mjs'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const channels = new Map([
  [1, 'particle'], [4, 'particle'], [6, 'motion'], [7, 'motion'], [8, 'switch'], [13, 'fadeIn'], [14, 'fadeOut'],
  ['MotionUpdateSpeed', 'rate'], ['MotionResume', 'resume'], ['MotionSetFrame', 'frame'], ['RotateAroundAxis', 'rotation'],
])

function readInputs(pack) {
  const index = pack.verified('effects/index.json')
  const scenes = Object.create(null)
  for (const { sceneData } of Object.values(JSON.parse(index).scenes)) {
    assert(typeof sceneData === 'string' && sceneData.startsWith('scenes/') && sceneData.endsWith('.sc2.json'))
    assert(!Object.hasOwn(scenes, sceneData), 'Duplicate Scenario input')
    scenes[sceneData] = digest(pack.verified('effects/' + sceneData))
  }
  return { effectsSha256: digest(index), scenes }
}

// Select one stress case per external signal and fixture. An explicit fixture
// names the owner and the allowed signals. Never infer original equipment.
export function hostCases(data, source, probe) {
  const trials = data.vehicles.map(({ eid }) => probe(data, { ...source, vehicle: eid })).filter(Boolean)
  const selected = new Set()
  for (const signal of source.signals) {
    let best, peak = 0
    for (const trial of trials) {
      const count = trial.events.filter(event => event.custom === signal).length
      if (count > peak) {
        peak = count
        best = trial
      }
    }
    if (best) selected.add(best)
  }
  return [...selected]
}

// Omitted channels are distinct from empty lists. Leave malformed and mixed
// requests to the strict host probe so a missing channel cannot mask a bad one.
export function missingHostInput(data, signals) {
  if (signals.length === 1 && signals[0] === 'onBattleStart' && Array.isArray(data.periods)
      && data.periods.every(p => p && Number.isSafeInteger(p.period) && p.period !== 3
        && Number.isFinite(p.clock) && p.clock >= 0 && p.clock <= data.meta.duration)) {
    return 'Missing battle start'
  }
  if (signals.length === 1 && signals[0] === 'PlayerHasDamageFromEnemy' && data.damage_events === undefined) {
    return 'Missing damage events'
  }
  if (signals.length && new Set(signals).size === signals.length
    && signals.every(s => s === 'LeftTrackRestored' || s === 'RightTrackRestored')
    && data.module_repair_events === undefined && data.track_repair_events === undefined) {
    return 'Missing repair events'
  }
}

async function bindFixtures(repo, fixtures, input, probe, pack) {
  const { mod } = await loadPinnedReplayWasm(repo)
  const cases = JSON.parse(readFileSync(join(repo, 'tools/scene-motion/host-cases.json')))
  const { plans, trials } = planHosts(cases, file => JSON.parse(pack.verified('effects/' + file)))
  const hosts = [], unavailable = [], jointUnavailable = []
  for (const fixture of fixtures) {
    const raw = readFileSync(join(repo, 'common', fixture))
    const data = JSON.parse(mod.parsePlayback(raw))
    for (const { file, owner, additionalOwners, signals, joint } of trials) {
      const sceneSha256 = input.scenes[file]
      assert(sceneSha256, 'Missing host fixture scene ' + file)
      const reason = missingHostInput(data, signals)
      if (reason) {
        const gap = { fixture: basename(fixture), file, owner, reason }
        if (joint) jointUnavailable.push({ ...gap, additionalOwners })
        else unavailable.push(gap)
        continue
      }
      const source = { owner, additionalOwners, signals, replaySha256: digest(raw), effectsSha256: input.effectsSha256 }
      for (const stream of hostCases(data, source, probe)) {
        hosts.push({ file, fixture: basename(fixture), joint, trace: { schema: 1, sceneSha256, ...stream } })
      }
    }
  }
  assert(hosts.length, 'No matching host events')
  return { hosts, unavailable, jointUnavailable, plans }
}

function compile(repo, root, request) {
  const proc = spawnSync('python', ['-B', '-X', 'utf8', join(repo, 'tools/scene-motion/compile_traces.py'),
    resolve(root, 'effects')], { input: JSON.stringify(request), encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 })
  if (proc.error) throw proc.error
  assert.equal(proc.status, 0, proc.stderr)
  return JSON.parse(proc.stdout)
}

// Validate the recorded speed/start pairs independently of the consumer.
// Integrate each constant-direction interval once, stopping at its first
// endpoint. Resuming never seeks to the beginning of a clip.
function signedReference(trace) {
  const owners = trace.signedMotionOwners
  if (owners === undefined) return
  assert(Array.isArray(owners) && owners.length === 1 && Number.isSafeInteger(owners[0]))
  assert(typeof trace.effectsSha256 === 'string' && /^[a-f0-9]{64}$/.test(trace.effectsSha256))
  const [id] = owners
  const clocks = trace.motionClocks.filter(row => row[0] === id)
  assert.equal(clocks.length, 1)
  const duration = clocks[0][1]
  assert(Number.isFinite(duration) && duration > 0)
  assert.deepEqual(clocks[0], [id, duration, 1, false])
  const [parent, start, ...alarms] = trace.events
  assert(parent && start && parent.owner !== id && Number.isSafeInteger(parent.owner))
  assert(parent.at === start.at && typeof parent.custom === 'string' && parent.custom && parent.custom === start.custom)
  const state = parent.commands[0][2]
  assert(Number.isSafeInteger(state) && state >= 0)
  assert.deepEqual(parent.commands[0], [8, parent.owner, state])
  const actors = new Set([id, parent.owner])
  for (const command of parent.commands.slice(1)) {
    const [, other, repeats] = command
    assert(Number.isSafeInteger(other) && !actors.has(other) && trace.motionClocks.some(row => row[0] === other))
    assert(Number.isSafeInteger(repeats) && (repeats === -1 || repeats > 0))
    assert.deepEqual(command, [6, other, repeats])
    actors.add(other)
  }
  assert(trace.events.every(event => Array.isArray(event.draws) && !event.draws.length))
  assert.equal(start.owner, id)
  assert.deepEqual(start.commands, [['MotionUpdateSpeed', id, -1], [6, id, 1]])

  const turns = [{ at: start.at, direction: -1 }]
  let previous = start.at
  for (const { at, commands, owner, custom, entry } of alarms) {
    assert(owner === id && custom === undefined && entry === alarms[0].entry && entry !== start.entry)
    const direction = commands[0][2]
    assert(at > previous && (direction === 1 || direction === -1))
    assert.deepEqual(commands, [['MotionUpdateSpeed', id, direction], ['MotionResume', id, 1]])
    // Repeated observations do not split a run into rounded subintervals.
    if (direction !== turns.at(-1).direction) turns.push({ at, direction })
    previous = at
  }

  const stops = [], interiors = [], spans = []
  let position = 0
  for (const [i, { at, direction }] of turns.entries()) {
    const next = turns[i + 1]?.at ?? trace.until
    const limit = direction === 1 ? duration : 0
    const stop = at + Math.abs(limit - position)
    const from = position
    const value = t => t >= stop ? limit : from + direction * (t - at)
    spans.push({ at, value })
    const movingEnd = Math.min(stop, next)
    if (movingEnd > at) interiors.push(at + (movingEnd - at) / 2)
    if (stop > at && stop <= next) stops.push(stop)
    if (stop < next) interiors.push(stop + (next - stop) / 2)
    position = value(next)
  }
  return { id, stops, interiors, value: t => spans.findLast(span => span.at <= t)?.value(t) ?? null }
}

export function eventTimes(trace, epsilon = 1e-7, signed = signedReference(trace)) {
  const instants = trace.events.map(e => e.at).concat(signed?.stops ?? [])
  const edges = instants.flatMap(at => [at - epsilon, at, at + epsilon])
  const times = new Set([0, ...edges, ...(signed?.interiors ?? []), trace.until])
  return [...times].filter(t => t >= 0 && t <= trace.until).sort((a, b) => a - b)
}

// Independent left-to-right reduction, including same-time last writes.
// Check absent channels as well so a seek cannot leave stale effects behind.
function reduce(trace, t) {
  const commands = new Map()
  let draws = 0
  for (const event of trace.events) {
    if (event.at > t) break
    draws += event.draws.length
    for (const [kind, target, raw] of event.commands) {
      if (kind === 'MotionResume' || (kind === 'MotionUpdateSpeed' && raw < 0)) {
        assert(trace.signedMotionOwners?.includes(target), 'Missing signed motion owner')
      }
      const channel = channels.get(kind)
      assert(channel, 'Unexpected Scenario command ' + kind)
      const value = Array.isArray(raw) ? raw.flat() : raw
      commands.set(channel + ':' + target, { at: event.at, target, channel, value })
    }
  }
  return { commands, draws }
}

const all = new Set(channels.values())

function checkCommands(frame, expected, targets) {
  const pose = []
  for (const id of targets) {
    for (const channel of all) assert.deepEqual(frame.latest(channel, id), expected.get(channel + ':' + id) ?? null)
    const motion = frame.motionTime(id), opacity = frame.opacity(id)
    assert((motion === null || Number.isFinite(motion)) && Number.isFinite(opacity))
    pose.push([motion, opacity])
  }
  return pose
}

export function compareScenario(trace, sceneSha256, create, expected) {
  assert.equal(trace.sceneSha256, sceneSha256)
  if (expected) assert.equal(trace.effectsSha256, expected.host.effectsSha256)
  if (trace.status === 'review') {
    assert(trace.blocked.length && trace.blocked.every(item => item.reason), 'Missing rejection evidence')
    assert.throws(() => create(trace, sceneSha256, expected))
    const { reason, required } = trace.blocked[0]
    return { reason, ...(required ? { required } : {}), samples: 0 }
  }
  assert.equal(trace.status, 'ok')
  const sample = create(trace, sceneSha256, expected)
  const signed = signedReference(trace)
  const times = eventTimes(trace, expected ? 1e-6 : 1e-7, signed)
  const targets = new Set(trace.events.flatMap(e => e.commands.map(c => c[1])))
  const poses = new Map()
  for (const t of [...times, ...times.slice().reverse()]) {
    const frame = sample(t)
    const direct = reduce(trace, t)
    assert.equal(frame.draws, direct.draws)
    if (expected) assert.equal(frame.signals, expected.events.filter(e => e.at <= t).length)
    const pose = checkCommands(frame, direct.commands, targets)
    if (signed) assert.equal(frame.motionTime(signed.id), signed.value(t), 'Signed motion mismatch at ' + t)
    if (poses.has(t)) assert.deepEqual(pose, poses.get(t))
    else poses.set(t, pose)
  }
  return { samples: times.length, commands: trace.events.reduce((n, e) => n + e.commands.length, 0) }
}

export function compareBoundCases(output, input, create) {
  assert.equal(output.bound.length, output.cases.length, 'Missing lifecycle result')
  const rows = output.cases.map(({ result, ...row }, i) => {
    const { result: bound, ...identity } = output.bound[i]
    assert.deepEqual(identity, row, 'Mismatched lifecycle case')
    assert.equal(bound.effectsSha256, input.effectsSha256, 'Changed lifecycle input')
    assert.equal(result.until, bound.until, 'Mismatched horizon')
    return { ...row, ...compareScenario(bound, input.scenes[row.file], create) }
  })
  const callbacks = [], resolved = []
  for (const [index, row] of rows.entries()) {
    const isolated = output.cases[index].result
    if (row.reason && isolated.status === 'ok') callbacks.push(row)
    if (!row.reason && isolated.status === 'review') resolved.push(row)
  }
  return { ...tally(rows), callbacks, resolved }
}

function tally(rows) {
  const accepted = rows.filter(row => !row.reason)
  const diagnostics = rows.filter(row => row.reason)
  return {
    total: rows.length, accepted: accepted.length, rejected: diagnostics.length,
    inputs: accepted.reduce((n, row) => n + row.inputs, 0),
    samples: accepted.reduce((n, row) => n + row.samples, 0),
    commands: accepted.reduce((n, row) => n + row.commands, 0),
    diagnostics,
  }
}

// A pure, immediate particle receiver cannot change the primary
// script's motion history. Require both projections to match the
// independently compiled streams, including callbacks and empty writes.
export function verifyJointProjection(input, output, isolated) {
  const { owner, additionalOwners } = input.host
  for (const id of [owner, ...additionalOwners]) {
    const reference = isolated.get(id)
    assert(reference?.status === 'ok', 'Missing isolated action comparison')
    const events = output.events.filter(row => id === owner
      ? !additionalOwners.includes(row.owner) : row.owner === id)
    assert.deepEqual(events, reference.events, 'Joint callback differs from isolated delivery')
  }
}

function hostKey({ file, fixture, trace }) {
  return JSON.stringify([file, fixture, trace.host.vehicle, trace.host.signals])
}

export async function auditScenarios(repo, root, fixtures, server) {
  const pack = openPreviewPackage(root)
  const input = readInputs(pack)
  const { probeScenarioHost } = await server.ssrLoadModule('/src/scene/playback/scenarioHost.ts')
  const { createScenarioTrace } = await server.ssrLoadModule('/src/scene/playback/scenarioTrace.ts')
  const { hosts, unavailable, jointUnavailable, plans } = await bindFixtures(repo, fixtures, input, probeScenarioHost, pack)
  const output = compile(repo, root, { ...input, hosts })
  assert.equal(output.hosts.length, hosts.length)
  assert(output.cases.length > 0)
  const entries = tally(output.cases.map(({ result, ...row }) => ({
    ...row, ...compareScenario(result, input.scenes[row.file], createScenarioTrace),
  })))
  const bound = compareBoundCases(output, input, createScenarioTrace)
  const isolated = new Map()
  for (const [i, job] of hosts.entries()) {
    if (job.trace.host.additionalOwners) continue
    const key = hostKey(job)
    if (!isolated.has(key)) isolated.set(key, new Map())
    isolated.get(key).set(job.trace.host.owner, output.hosts[i])
  }
  const deliveries = []
  const checked = hosts.map(({ trace, file, fixture }, i) => {
    const { owner, vehicle, additionalOwners, signals } = trace.host
    const identity = { file, fixture, owner, vehicle, ...(additionalOwners ? { additionalOwners } : {}) }
    const result = output.hosts[i]
    const sample = compareScenario(result, input.scenes[file], createScenarioTrace, trace)
    if (additionalOwners && !sample.reason) {
      const { scene, source } = plans.get(file).get(signals[0])
      const starts = verifyReceiverActions(source, trace, result)
      const callbacks = verifyHostCallbacks(scene, trace, result)
      if (hosts[i].joint && additionalOwners.every(id => !source.bySignal.get(signals[0]).get(id).entries.length)) {
        verifyJointProjection(trace, result, isolated.get(hostKey(hosts[i])))
      }
      deliveries.push({ ...identity, signals, occurrences: trace.events.length / (1 + additionalOwners.length),
        notifications: trace.events.length, starts, ...callbacks })
    }
    return { ...identity, inputs: trace.events.length, ...sample }
  })
  // Preserve the original series. The new joint runs replay the same
  // occurrences, so adding their totals would inflate fixture coverage.
  const replays = tally(checked.filter((_, i) => !hosts[i].joint))
  const jointReplays = tally(checked.filter((_, i) => hosts[i].joint))
  return {
    status: entries.rejected || bound.rejected || replays.rejected || jointReplays.rejected
      || unavailable.length || jointUnavailable.length ? 'review' : 'verified',
    lookups: auditLookups(output, hosts, file => JSON.parse(pack.verified('effects/' + file))),
    effectsSha256: input.effectsSha256, unavailable, jointUnavailable, jointReplays, deliveries,
    scenes: Object.keys(input.scenes).length, fixtures: fixtures.length, entries, bound, replays,
  }
}
