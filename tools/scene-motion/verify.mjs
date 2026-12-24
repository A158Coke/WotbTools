import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { findChrome, launchChromeForCdp } from '../../frontend/scripts/browser-chrome.mjs'
import { callPageFunction } from '../../frontend/scripts/browser-page.mjs'
import evidence from '../../frontend/src/scene/__tests__/motionEvidence.json' with { type: 'json' }

const [, , executable, modulePath] = process.argv
if (!executable || !modulePath) throw new Error('Usage: node verify.mjs <native executable> <wasm file>')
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

// This runs inside Chromium. Time the same prebound, one-shot switch in JS
// and through the scalar ABI. No network fetch, mixer or GPU is timed.
async function probe(bytes, rows, clips) {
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
  return { values, bytes: bytes.length, loaded, js, wasm, browser: navigator.userAgent }
}

const chrome = await launchChromeForCdp(findChrome())
try {
  const { sessionId } = await chrome.openPage()
  const { values, ...report } = await callPageFunction(chrome.client, sessionId, probe,
    [...readFileSync(modulePath)], cases, evidence.fragments)
  assert.deepEqual(values, expected, 'browser WASM vs evidence')
  assert.equal(report.wasm.checksum, report.js.checksum)
  console.log(JSON.stringify({ passed: values.length, ...report }, null, 2))
} finally {
  await chrome.close()
}
