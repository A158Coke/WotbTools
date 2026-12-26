import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { findChrome, launchChromeForCdp } from '../../frontend/scripts/browser-chrome.mjs'
import { callPageFunction, Page } from '../../frontend/scripts/browser-page.mjs'
import { startFixtureServer } from '../../frontend/scripts/browser-fixtures/fixture-server.mjs'
import { openPreviewPackage } from '../../frontend/scripts/verify-scene-assets.mjs'
import { motionSeconds, validMotionClock, validMotionCue } from '../../frontend/src/scene/motionClock.ts'
import evidence from '../../frontend/src/scene/__tests__/motionEvidence.json' with { type: 'json' }

const [, , executable, modulePath, garage, camouflage] = process.argv
if (!executable || !modulePath) throw new Error('Usage: node verify.mjs <native executable> <wasm file> [garage root] [camouflage root]')
const cases = []
function check(binding, t, expected, known = 1) {
  const { event, action, duration, rate = 1, delay, initial = -1, target = -1 } = binding
  cases.push({ args: [event, action, known, t, duration, rate, delay, initial, target], expected })
}

for (const clip of evidence.fragments) {
  const { finish, initial, target } = clip
  check(clip, finish + 2, -1, 0) // missing host input
  for (const offset of [-1, -1e-6, 0, 0, 1, -0.5, 2]) {
    check(clip, finish + offset, offset < 0 ? initial : target)
  }
  check({ ...clip, delay: 1 }, finish, initial)
  check({ ...clip, rate: 0 }, finish, -2)
}
for (const window of evidence.material.windows) {
  const binding = { event: evidence.material.event, ...window }
  check(binding, window.delay - 1e-6, 0)
  check(binding, window.delay, 1)
  check(binding, window.end - 1e-6, 1)
  check(binding, window.end, 2)
  check(binding, window.delay, 1)
  check(binding, window.end, -1, 0)
  check({ ...binding, action: 15 }, window.end, -2)
}
const expected = cases.map(row => row.expected)
const input = cases.map(row => row.args.join(' ')).join('\n')
const output = execFileSync(resolve(executable), { input, encoding: 'utf8' })
assert.deepEqual(output.trim().split(/\s+/).map(Number), expected, 'native vs evidence')

function restartCases(folder) {
  const pack = openPreviewPackage(folder)
  const files = new Set()
  for (const item of JSON.parse(pack.verified('index.json')).items) {
    for (const { preview } of Object.values(item.presets ?? {})) if (preview?.file) files.add(preview.file)
  }
  const cases = []
  for (const file of files) {
    const bytes = pack.verified(file)
    const doc = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)))
    for (const { extras } of doc.scenes) {
      for (const index of extras?.wotbPreviewAnimations ?? []) {
        const clip = doc.animations[index], clock = clip.extras?.wotbMotionClock
        for (const cue of extras.wotbAttachmentMotion?.[clip.name] ?? []) {
          if (cue.restartFrame === undefined && cue.frameOffset === undefined) continue
          assert(validMotionCue(cue, clock))
          cases.push({ ...clock, ...cue })
        }
      }
    }
  }
  assert(cases.length, 'No source frame/restart pairs')
  return cases
}

function clockCases() {
  const clocks = evidence.fragments.map(({ duration, rate }) =>
    ({ duration, playbackRate: rate, at: 0, repeats: 1, rewindOnFinish: false }))
  if (garage) {
    const pack = openPreviewPackage(garage)
    for (const { file } of JSON.parse(pack.verified('index.json')).scenes) {
      const bytes = pack.verified(file)
      const doc = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)))
      for (const row of doc.scenes[0].extras?.mapMotions ?? []) {
        assert(validMotionClock(row) && !row.startEvent)
        clocks.push({ ...row, at: row.delay, repeats: row.repeats || -1 })
      }
    }
  }
  clocks.push({ duration: 3, playbackRate: .7, at: 1, repeats: 1, rewindOnFinish: true },
    { duration: .125, playbackRate: 2, at: .25, repeats: 4, rewindOnFinish: false },
    { duration: .125, playbackRate: .5, at: 0, repeats: -1, rewindOnFinish: false })
  const restarts = camouflage ? restartCases(camouflage) : []
  clocks.push(...restarts, { duration: 5, playbackRate: 2, at: .5, repeats: 1,
    rewindOnFinish: false, frameOffset: 2, restartFrame: 1 })
  const times = new Set([0, .25, 3, 60, 420, 10000])
  for (const row of clocks) {
    const edge = row.at + (row.duration * Math.max(1, row.repeats) - (row.frameOffset ?? 0)) / row.playbackRate
    times.add(row.at)
    for (const i of row.restartFrame === undefined ? [0] : [0, 1, 2, 11]) {
      const at = edge + i * (row.duration - (row.restartFrame ?? 0)) / row.playbackRate
      for (const t of [at - 1e-7, at, at + 1e-7]) times.add(t)
    }
  }
  const forward = [...times].sort((a, b) => a - b)
  return { clocks, sourceRestarts: restarts.length, times: [...forward, ...forward.toReversed()] }
}

const batch = clockCases()
assert(batch.clocks.length <= 512, 'Too many source clocks for the comparison batch')
const fields = c => [c.at, c.duration, c.playbackRate, c.repeats, +c.rewindOnFinish, c.frameOffset ?? 0, c.restartFrame ?? -1]
const predictions = batch.times.flatMap(t => batch.clocks.map(c => t < c.at ? -1 : motionSeconds(t, c, c)))
const native = execFileSync(resolve(executable), ['clocks'], {
  input: [batch.clocks.length, ...batch.clocks.flatMap(fields), ...batch.times].join(' '), encoding: 'utf8',
})
assert.deepEqual(native.trim().split(/\s+/).map(Number), predictions, 'native vs application clock')

async function timeBatch(exports, batch) {
  const { motionSeconds } = await import('/src/scene/motionClock.ts')
  const { phases, clockInputs, clockOutputs, memory } = exports
  const rows = Array.from({ length: 512 }, (_, i) => batch.clocks[i % batch.clocks.length])
  const data = Float64Array.from(rows.flatMap(fields))
  const inputs = new Float64Array(memory.buffer, clockInputs(), data.length)
  const outputs = new Float64Array(memory.buffer, clockOutputs(), rows.length)
  const destination = new Float64Array(rows.length)
  inputs.set(data)
  if (phases(2049, 0) !== -2 || phases(1, NaN) !== -2) throw new Error('Invalid batch accepted')
  const observed = batch.times.flatMap(t => {
    if (phases(batch.clocks.length, t) !== batch.clocks.length) throw new Error('Short batch')
    return [...outputs.subarray(0, batch.clocks.length)]
  })
  function measure(run) {
    const samples = []
    let checksum = 0
    for (let r = 0; r < 9; r++) {
      const began = performance.now()
      for (let tick = 0; tick < 1024; tick++) {
        run(batch.times[tick % batch.times.length])
        checksum += destination[tick % rows.length]
      }
      samples.push(performance.now() - began)
    }
    return { medianMs: samples.slice(2).sort((a, b) => a - b)[3], checksum }
  }
  const js = measure(t => {
    for (let i = 0; i < rows.length; i++) {
      const c = rows[i]
      destination[i] = t < c.at ? -1 : motionSeconds(t, c, c)
    }
  })
  const resident = measure(t => { phases(rows.length, t); destination.set(outputs) })
  const copied = measure(t => { inputs.set(data); phases(rows.length, t); destination.set(outputs) })
  return { observed, js, resident, copied, inputBytes: data.byteLength, outputBytes: outputs.byteLength,
    memoryBytes: memory.buffer.byteLength }
}

// This runs inside Chromium. Time the same prebound, one-shot switch in JS
// and through the scalar ABI. No network fetch, mixer or GPU is timed.
async function probe(bytes, rows, clips, batch) {
  const start = performance.now()
  const { instance } = await WebAssembly.instantiate(Uint8Array.from(bytes))
  const loaded = performance.now() - start
  const { sample } = instance.exports
  const values = rows.map(row => sample(...row.args))
  function measure(fn) {
    const times = []
    let checksum = 0
    for (let round = 0; round < 7; round++) {
      const begin = performance.now()
      for (let i = 0; i < 500000; i++) {
        const { event, action, duration, rate, delay, initial, target } = clips[i % clips.length]
        checksum += fn(event, action, 1, i % 16, duration, rate, delay, initial, target)
      }
      times.push(performance.now() - begin)
    }
    return { medianMs: times.slice(2).sort((a, b) => a - b)[2], checksum }
  }
  const js = measure((_event, _action, known, t, duration, rate, delay, initial, target) =>
    known ? (t < duration / rate + delay ? initial : target) : -1)
  const wasm = measure(sample)
  const { timeBatch } = await import('/clock-probe.js')
  const { observed, ...timing } = await timeBatch(instance.exports, batch)
  return { values, observed, timing, bytes: bytes.length, loaded, js, wasm, browser: navigator.userAgent }
}

const { server, origin } = await startFixtureServer({
  plugins: [{ name: 'clock-probe', config: () => ({ optimizeDeps: { noDiscovery: true } }) }],
  middleware(req, res, next) {
    if (req.url === '/clock-probe.js') {
      res.setHeader('Content-Type', 'text/javascript')
      res.end('const fields = ' + fields.toString() + '\nexport ' + timeBatch.toString())
    } else if (req.url === '/probe') res.end('<title>Motion probe</title>')
    else next()
  },
})
let chrome
try {
  chrome = await launchChromeForCdp(findChrome())
  const { sessionId } = await chrome.openPage()
  const page = new Page(chrome.client, sessionId)
  await page.enable()
  await page.goto(origin + '/probe')
  const { values, observed, ...report } = await callPageFunction(chrome.client, sessionId, probe,
    [...readFileSync(modulePath)], cases, evidence.fragments, batch)
  assert.deepEqual(values, expected, 'browser WASM vs evidence')
  assert.deepEqual(observed, predictions, 'browser WASM vs application clock')
  assert.equal(report.timing.resident.checksum, report.timing.js.checksum)
  assert.equal(report.timing.copied.checksum, report.timing.js.checksum)
  assert.equal(report.wasm.checksum, report.js.checksum)
  console.log(JSON.stringify({ passed: values.length, clockChecks: observed.length, sourceRestarts: batch.sourceRestarts, ...report }, null, 2))
} finally {
  await chrome?.close()
  await server.close()
}
