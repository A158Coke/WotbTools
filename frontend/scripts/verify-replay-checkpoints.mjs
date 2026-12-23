#!/usr/bin/env node
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { loadPinnedReplayWasm } from './pinned-replay-wasm.mjs'

const here = import.meta.dirname
const repo = resolve(here, '../..')
const { mod } = await loadPinnedReplayWasm(repo)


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
  const battle = api.createBattleRuntime({
    getData: () => data, getT: () => time, getScene: () => null, getVehicles: () => [],
    vehicles: { vehicleByEid: () => undefined }, getLabelOverlay: () => null,
    qualityFx: () => api.FX_BUDGETS.low, tracerFriendly: 0x11bb44, tracerEnemy: 0xcc3322,
    colorUnknown: 0xffffff, invalidateLabels() {}, invalidate() {},
  })
  function frame(t, seek = false) {
    time = t
    if (seek) {
      battle.clearEffects()
      battle.resetShotsTo(api.firstIndexAfter(data.shots, t, s => s.t_fire))
      battle.restoreShots(t)
    }
    battle.advanceShotsTo(t)
    battle.flushMuzzles()
    battle.updateTracers()
    return ribbons(battle)
  }
  return { frame, dispose: battle.dispose }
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
  } else assert(times.size, 'No shots in ' + file)
  return [...times].sort((a, b) => a - b)
}

function check(api, file) {
  const data = JSON.parse(mod.parsePlayback(readFileSync(join(repo, 'common', file))))
  const empty = file === 'fixtures/hall-of-fame/training-room-example.wotbreplay'
  const times = sampleTimes(api, data, file, empty)
  const live = session(api, data)
  const scrub = session(api, data)
  try {
    const reference = times.map(t => [t, live.frame(t)])
    let visible = 0
    for (const [t, frame] of reference.reverse()) {
      assert.deepEqual(scrub.frame(t, true), frame, file + ' rewind at ' + t)
      assert.deepEqual(scrub.frame(t), frame, file + ' pause at ' + t)
      if (frame[2].length) visible++
    }
    assert.equal(visible === 0, empty, 'Unexpected ribbon visibility in ' + file)
    return { file: basename(file), shots: data.shots.length, samples: times.length, visible }
  } finally {
    live.dispose()
    scrub.dispose()
  }
}

const server = await createServer({ root: resolve(here, '..'), configFile: false,
  server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true } })
try {
  const api = {}
  for (const path of ['battleFx', 'seekPointer', 'playback/shotHistory', 'playback/battleRuntime']) {
    Object.assign(api, await server.ssrLoadModule('/src/scene/' + path + '.ts'))
  }
  console.log(JSON.stringify(fixtures.map(file => check(api, file)), null, 2))
} finally {
  await server.close()
}
