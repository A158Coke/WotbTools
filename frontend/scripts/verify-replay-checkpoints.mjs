#!/usr/bin/env node
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { unzipSync, strFromU8 } from 'fflate'
import { createServer } from 'vite'
import { readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { loadPinnedReplayWasm } from './pinned-replay-wasm.mjs'
import { auditScenarios, compareScenario, eventTimes } from './verify-scenario-batch.mjs'

const here = import.meta.dirname
const repo = resolve(here, '../..')



const fixtures = [
  'fixtures/replays/tournament-14-14-example.wotbreplay',
  'fixtures/replays/random-battle-example.wotbreplay',
  'fixtures/replays/cw-training-15-14-example.wotbreplay',
  'fixtures/hall-of-fame/training-room-example.wotbreplay',
  'assets/onboarding/replay-2.wotbreplay',
]

// Compare the live scene's ribbon uniforms without needing a tank pack or a GPU.
// There is no audio or damage overlay in this harness.
function session(api, data) {
  let time = 0
  const checkpoint = api.createSceneCheckpoints()
  const vehicles = data.vehicles.map(def => ({ def }))
  const life = api.createVehicleLife({ getCanonical: () => null, getVehicles: () => vehicles })
  const battle = api.createBattleRuntime({
    getData: () => data, getT: () => time, getScene: () => null, getVehicles: () => vehicles, deathTimesOf: life.deathTimesOf,
    vehicles: { vehicleByEid: () => undefined }, getLabelOverlay: () => null,
    qualityFx: () => api.FX_BUDGETS.low, tracerFriendly: 0x11bb44, tracerEnemy: 0xcc3322,
    colorUnknown: 0xffffff, invalidateLabels() {}, invalidate() {},
  })
  battle.transients.rebuildSources()
  // Check raw destruction event cursors here. In production these are the
  // map-specific, deduplicated rows returned by foldDestructibleStates.
  const destruction = [...(data.destructible_events ?? [])].sort((a, b) => a.clock - b.clock)
  const sources = { ...data, ...battle.transients.sources(), destruction }
  function frame(t, seek = false) {
    time = t
    if (seek) {
      battle.clearEffects()
      const frame = checkpoint(sources, t)
      checkCursors(api, sources, frame)
      battle.resetShotsTo(frame.shotPtr)
      battle.transients.rewind(t, frame)
      battle.restoreShots(frame.shots)
    }
    battle.advanceShotsTo(t)
    battle.flushMuzzles()
    battle.updateTracers()
    return ribbons(battle)
  }
  return { frame, sources, dispose: battle.dispose }
}

function checkCursors(api, sources, frame) {
  const before = row => row.t <= frame.time
  const kills = sources.kills.filter(before)
  const victims = kills.map(k => sources.vehicles.find(v => v.eid === k.victim_eid)?.team)
  assert.equal(frame.kills, kills.length)
  assert.equal(frame.team1, victims.filter(t => t === 2).length)
  assert.equal(frame.team2, victims.filter(t => t === 1).length)
  assert.equal(frame.damage, sources.damage.filter(before).length)
  assert.equal(frame.bursts, sources.bursts.filter(before).length)
  assert.equal(frame.destruction, sources.destruction.filter(row => row.clock <= frame.time).length)
  assert.equal(frame.shotPtr, sources.shots.filter(row => row.t_fire <= frame.time).length)
  assert.deepEqual(frame.mapTime, api.replayMapTime(frame.time, sources.periods))
}

function ribbons(battle) {
  const visible = []
  for (const node of battle.fxRoot()?.children ?? []) {
    if (!node.visible || !node.userData.ribbonKind) continue
    const u = node.material.uniforms
    visible.push([node.userData.ribbonKind, ...u.uA.value.toArray(), ...u.uB.value.toArray(),
      ...u.uCA.value.toArray(), u.uOpacity.value])
  }
  return [battle.tracerCount(), battle.trajLineCount(), visible]
}

function sampleTimes(api, data, file, empty) {
  const times = new Set()
  for (const row of [...data.damage, ...data.bursts, ...data.kills, ...data.periods, ...data.destruction]) {
    const t = row.t ?? row.clock
    for (const offset of [-0.001, 0, 0.001]) times.add(t + offset)
  }
  for (const shot of data.shots) {
    const ends = api.shotLegEnds(shot)
    for (const event of [shot.t_fire, ...ends, api.trailEnd(ends.at(-1))]) {
      for (const offset of [-0.001, 0, 0.001]) times.add(event + offset)
    }
  }
  if (empty) {
    assert.equal(data.shots.length, 0)
    times.add(0)
    times.add(data.meta.duration)
  } else assert(data.shots.length, 'No shots in ' + file)
  return [...times].sort((a, b) => a - b)
}

// Inventory only named fields. Unparsed binary payloads cannot be excluded
// and a field name alone does not establish the client RNG contract.
function randomFields(value, path = '', out = new Set()) {
  if (!value || typeof value !== 'object') return out
  if (Array.isArray(value)) {
    for (const row of value) randomFields(row, path + '[]', out)
    return out
  }
  for (const [name, child] of Object.entries(value)) {
    const key = path + '.' + name
    if (/random|seed|rng/i.test(name)) out.add(key)
    randomFields(child, key, out)
  }
  return out
}

function check(api, file, mod) {
  const bytes = readFileSync(join(repo, 'common', file))
  const entries = unzipSync(bytes, { filter: entry => entry.name === 'meta.json' })
  const meta = JSON.parse(strFromU8(entries['meta.json']))
  const data = JSON.parse(mod.parsePlayback(bytes))
  const empty = file === 'fixtures/hall-of-fame/training-room-example.wotbreplay'
  const live = session(api, data)
  const times = sampleTimes(api, live.sources, file, empty)
  const scrub = session(api, data)
  try {
    const reference = times.map(t => [t, live.frame(t)])
    for (const [t, frame] of reference) {
      assert.deepEqual(scrub.frame(t, true), frame, file + ' forward seek at ' + t)
    }
    let visible = 0
    for (const [t, frame] of reference.reverse()) {
      assert.deepEqual(scrub.frame(t, true), frame, file + ' rewind at ' + t)
      assert.deepEqual(scrub.frame(t), frame, file + ' pause at ' + t)
      if (frame[2].length) visible++
    }
    assert.equal(visible === 0, empty, 'Unexpected ribbon visibility in ' + file)
    const { damage, bursts, destruction } = live.sources
    return { file: basename(file), shots: data.shots.length, samples: times.length, visible,
      randomFields: [...randomFields(meta, 'meta'), ...randomFields(data, 'playback')],
      kills: data.kills.length, damage: damage.length, bursts: bursts.length, destruction: destruction.length }
  } finally {
    live.dispose()
    scrub.dispose()
  }
}

async function replayHost(api, file, index, source) {
  const { mod } = await loadPinnedReplayWasm(repo)
  const bytes = readFileSync(file)
  const data = JSON.parse(mod.parsePlayback(bytes))
  const replaySha256 = createHash('sha256').update(bytes).digest('hex')
  const effectsSha256 = createHash('sha256').update(readFileSync(index)).digest('hex')
  return api.bindScenarioHost(data, { ...source, replaySha256, effectsSha256 })
}

const server = await createServer({ root: resolve(here, '..'), configFile: false,
  server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true } })
try {
  const api = {}
  for (const path of ['battleFx', 'playback/sceneCheckpoints', 'playback/vehicleLife', 'playback/mapEffectClock', 'playback/shotHistory', 'playback/battleRuntime']) {
    Object.assign(api, await server.ssrLoadModule('/src/scene/' + path + '.ts'))
  }
  const args = process.argv.slice(2)
  if (!args.length) {
    const { mod } = await loadPinnedReplayWasm(repo)
    console.log(JSON.stringify(fixtures.map(file => check(api, file, mod)), null, 2))
  } else if (args[0] === '--audit') {
    assert(args.length === 2, 'Expected --audit <attachments root>')
    const report = await auditScenarios(repo, args[1], fixtures, server)
    console.log(JSON.stringify(report, null, 2))
    if (report.status === 'review') process.exitCode = 2
  } else if (args[0] === '--bind-replay') {
    assert(args.length >= 7, 'Expected --bind-replay <scene.json> <replay> <effects/index.json> <vehicle eid> <owner id> <signals...>')
    const [, scene, replay, index, vehicle, owner, ...signals] = args
    const host = await server.ssrLoadModule('/src/scene/playback/scenarioHost.ts')
    const source = await replayHost(host, replay, index, { vehicle: Number(vehicle), owner: Number(owner), signals })
    const sceneSha256 = createHash('sha256').update(readFileSync(scene)).digest('hex')
    console.log(JSON.stringify({ schema: 1, sceneSha256, ...source }, null, 2))
  } else {
    assert([3, 4, 5].includes(args.length) && args[0] === '--scenario',
      'Expected --scenario <scene.json> <trace-result.json> [[replay] effects/index.json]')
    const { createScenarioTrace } = await server.ssrLoadModule('/src/scene/playback/scenarioTrace.ts')
    const digest = createHash('sha256').update(readFileSync(args[1])).digest('hex')
    const trace = JSON.parse(readFileSync(args[2]))
    if (args.length > 3 || trace.effectsSha256 !== undefined) {
      assert(args.length > 3, 'Missing effects index')
      assert.equal(createHash('sha256').update(readFileSync(args.at(-1))).digest('hex'), trace.effectsSha256)
    }
    const expected = args.length === 5 ? await replayHost(await server.ssrLoadModule('/src/scene/playback/scenarioHost.ts'),
      args[3], args[4], trace.host) : undefined
    if (trace.signedMotionOwners !== undefined) compareScenario(trace, digest, createScenarioTrace, expected)
    const at = createScenarioTrace(trace, digest, expected)
    const times = eventTimes(trace, 1e-6)
    const targets = new Set(trace.events.flatMap(event => event.commands.map(([, target]) => target)))
    function snapshot(t) {
      const state = at(t)
      const commands = [], local = []
      for (const target of targets) {
        const motion = state.motionTime(target), opacity = state.opacity(target)
        if (motion !== null || opacity !== 1) local.push({ target, motion, opacity })
        for (const channel of ['switch', 'motion', 'particle', 'rate', 'resume', 'frame', 'rotation', 'fadeIn', 'fadeOut']) {
          const row = state.latest(channel, target)
          if (row) commands.push(row)
        }
      }
      if (expected) assert.equal(state.signals, expected.events.filter(e => e.at <= t).length)
      return { t, signals: state.signals, draws: state.draws, commands, local }
    }
    const snapshots = times.map(snapshot)
    for (const expected of snapshots.slice().reverse()) assert.deepEqual(snapshot(expected.t), expected)
    const final = at(trace.until)
    assert.equal(final.draws, trace.used)
    const draws = Array.from({ length: final.draws }, (_, i) => final.draw(i))
    console.log(JSON.stringify({ scene: digest, host: trace.host, draws, snapshots }, null, 2))
  }
} finally {
  await server.close()
}
