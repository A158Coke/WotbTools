import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeProcessMemory } from './windows-memory.mjs'
import { soakCanvasCheck, soakForegroundCheck } from './capture-policy.mjs'

const start = Date.UTC(2026, 0, 1)
const utc = offset => new Date(start + offset).toISOString()
const header = 'sample,utc,elapsedMs,rootPid,pid,parentPid,processCreatedUtc,role,privateCommittedBytes,privateWorkingSetBytes,cpuMs,observerCpuMs,status'
const run = { rootProcessId: 17, stopReason: 'completed', scoreStartedAt: utc(0), scoreEndedAt: utc(1000),
  soak: { presentation: 'foreground', foregroundCheck: { version: soakForegroundCheck, passed: true }, soakStartedAt: utc(1000), soakEndedAt: utc(1801000), seconds: 1800, elapsedMs: 1800000, stopReason: 'completed', canvasCheck: soakCanvasCheck } }
function sample(index, ms, pid, bytes, ws = '8') {
  return [index, utc(ms), ms, 17, pid, pid === 17 ? 1 : 17, utc(0), pid === 17 ? 'root' : 'renderer', bytes, ws, 10,
    index, ws ? 'sampled' : 'private-working-set-unavailable'].join(',')
}

test('sums each snapshot across the root and children, then takes the median in the final 5 minutes', () => {
  const lines = [header, sample(0, 0, 17, 140), sample(1, 1000, 17, 200)]
  for (let i = 0; i <= 300; i++) {
    const ms = 1501000 + i*1000
    lines.push(sample(i+2, ms, 17, 60), sample(i+2, ms, 18, i, i === 0 ? '' : '8'))
  }
  const result = summarizeProcessMemory(run, lines.join('\n'), 2000)
  assert.equal(result.score.medianPrivateCommittedBytes, 170)
  assert.equal(result.finalFiveMinutes.medianPrivateCommittedBytes, 210)
  assert.equal(result.finalFiveMinutes.missingPrivateWorkingSetRows, 1)
  assert.equal(result.steadyStatePrivateCommittedBytes, 210)
  assert.equal(result.finalFiveMinutes.maxGapMs, 1000)
  for (const foregroundCheck of [undefined, { version: soakForegroundCheck, passed: false }]) {
    const rejected = summarizeProcessMemory({ ...run, soak: { ...run.soak, foregroundCheck } }, lines.join('\n'), 2000)
    assert.equal(rejected.steadyStatePrivateCommittedBytes, null)
    assert.match(rejected.steadyStateUnavailable, /foreground/)
  }
  const offscreen = { ...run.soak, presentation: 'offscreen', foregroundCheck: undefined }
  assert.equal(summarizeProcessMemory({ ...run, soak: offscreen }, lines.join('\n'), 2000).steadyStatePrivateCommittedBytes, 210)
  const legacy = summarizeProcessMemory({ ...run, soak: { ...run.soak, canvasCheck: undefined } }, lines.join('\n'), 2000)
  assert.equal(legacy.finalFiveMinutes.medianPrivateCommittedBytes, 210)
  assert.equal(legacy.steadyStatePrivateCommittedBytes, null)
  assert.match(legacy.steadyStateUnavailable, /canvas/)
})

test('reports missing long-run coverage and cannot classify a short run as steady state', () => {
  const csv = [header, sample(0, 1000, 17, 20), sample(1, 1801000, 17, 40)].join('\n')
  assert.equal(summarizeProcessMemory(run, csv, 2000).steadyStatePrivateCommittedBytes, null)
  assert.equal(summarizeProcessMemory({ ...run, soak: undefined }, csv, 2000).finalFiveMinutes, null)
  assert.equal(summarizeProcessMemory({ ...run, memorySamplerError: 'exit 1' }, csv, 2000).steadyStatePrivateCommittedBytes, null)
  assert.throws(() => summarizeProcessMemory(run, csv + '\n' + sample(1, 1801000, 17, 40), 2000), /Duplicate/)
  assert.throws(() => summarizeProcessMemory({ ...run, rootProcessId: 99 }, csv, 2000), /Invalid/)
})
