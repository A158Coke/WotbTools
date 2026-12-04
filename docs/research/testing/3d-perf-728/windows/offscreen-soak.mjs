// 单个隐藏 Electron 窗口的回放循环和 Windows 整进程树采样。
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { ORIGIN, delay, fixturePath, openReplay3d } from '../scratch/lib.mjs'
import { sampleRenderedStage, verifySceneResources } from '../scratch/capture-policy.mjs'
import { fileDigest, openBenchmarkRuntime, sha256, verifyCandidateHost } from '../scratch/runtime-capture.mjs'
import { captureSoak, seekReplayTime } from '../scratch/soak.mjs'
import { summarizeProcessMemory } from '../scratch/windows-memory.mjs'

const { values } = parseArgs({ options: {
  'host-log': { type: 'string' }, 'host-sha256': { type: 'string' }, 'entry-sha256': { type: 'string' }, out: { type: 'string' },
  seconds: { type: 'string', default: '1800' }, dataset: { type: 'string', default: '11.22.0' },
} })
const seconds = Number(values.seconds)
if (process.platform !== 'win32' || ORIGIN !== 'http://127.0.0.1:5190' || !values['host-log'] || !values.out ||
    ![values['host-sha256'], values['entry-sha256']].every(v => /^[a-f0-9]{64}$/.test(v ?? '')) || !Number.isSafeInteger(seconds) ||
    seconds < 1 || seconds > 1800 || !/^[a-zA-Z0-9._-]+$/.test(values.dataset)) {
  throw Error('Use Windows, the fixed loopback origin, host log, host/entry SHA-256, new output directory, and 1–1800 seconds')
}
const lines = readFileSync(values['host-log'], 'utf8').trim().split(/\r?\n/)
const row = JSON.parse(lines.findLast(line => line.startsWith('{"runtime":"electron"')) ?? 'null')
if (row?.offscreen !== true || row.visible !== false || row.frameRate !== 15 || row.origin !== ORIGIN) {
  throw Error('Expected the hidden 15 FPS Electron loopback research host')
}
const out = resolve(values.out)
mkdirSync(out) // Refuse to mix a retry with an earlier observation.
const dataFile = join(out, 'observation.json')
const memoryFile = 'processes.csv'
const marker = join(out, 'observer.stop')
const run = { runtime: 'electron', captureMode: 'offscreen-observation', foregroundSelectionEligible: false,
  rootProcessId: row.pid, memorySamples: memoryFile, frameRateCap: row.frameRate, dataset: values.dataset,
  seconds, startTime: new Date().toISOString(), stopReason: 'interrupted' }
const save = () => writeFileSync(dataFile, JSON.stringify(run, null, 2) + '\n')
save()
let host, observer, observerDone, watchdog
try {
  host = await openBenchmarkRuntime('electron', row.portFile, ORIGIN)
  run.nativeHost = await verifyCandidateHost(host.client, row.pid, values['host-sha256'])
  watchdog = setTimeout(() => host.client.dispose(), (seconds + 300) * 1000)
  const sampler = fileURLToPath(new URL('../scratch/windows-process-samples.ps1', import.meta.url))
  observer = spawn(process.env.BENCH_POWERSHELL || 'powershell.exe', ['-NoProfile', '-File', sampler,
    '-RootProcessId', String(row.pid), '-OutputPath', join(out, memoryFile), '-StopPath', marker],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] })
  observerDone = new Promise(done => {
    observer.once('error', error => done(error.message))
    observer.once('exit', code => done(code === 0 ? null : 'exit=' + code))
  })
  const urls = new Set()
  const page = await openReplay3d(host, { desktopBenchmark: true, activateWindow: false, allowAutoStart: true, perf: false,
    query: '&q=mid&dynres=0&armorhl=0&data=' + encodeURIComponent(values.dataset),
    observeNetwork: async sid => {
      await host.client.send('Network.enable', {}, sid)
      host.client.on('Network.responseReceived', (event, session) => {
        if (session === sid && event.response.status >= 200 && event.response.status < 300) urls.add(event.response.url)
      })
    } })
  await page.evaluate("document.querySelector('[data-test=replay3d-start]')?.click()")
  await page.waitForValue("!!document.querySelector('.pb-roster-3d .pb-roster-row')", Boolean, { timeout: 120000, label: 'roster' })
  await page.evaluate("document.querySelector('.pb-roster-3d .pb-roster-row').click()")
  await page.waitForValue("document.querySelector('[data-testid=replay3d-stage]')?.dataset.camera", v => v === 'follow',
    { timeout: 15000, label: 'follow camera' })
  await page.waitFor(() => !!document.querySelector('[data-testid=replay3d-stage] canvas') &&
    !document.querySelector('[data-testid=scene3d-loading]')?.getClientRects().length,
    { timeout: 120000, label: 'offscreen map ready' })
  const root = ORIGIN + '/__assets/v/' + values.dataset
  const response = await fetch(root + '/version.json', { signal: AbortSignal.timeout(15000) })
  if (!response.ok) throw Error('Missing fixed asset manifest')
  const manifest = await response.text()
  const version = JSON.parse(manifest)
  run.assetManifestSha256 = sha256(manifest)
  run.contentDigest = version.content_digest
  run.sceneSources = verifySceneResources([...urls], root, version, values.dataset, false)
  await host.client.send('Network.disable', {}, page.sessionId)
  run.servedEntry = await page.probe(async () => {
    const script = Array.from(document.scripts).find(s => s.type === 'module' && s.src && new URL(s.src).pathname.startsWith('/assets/'))
    if (!script) throw Error('No shared release entry')
    const response = await fetch(script.src)
    if (!response.ok) throw Error('Cannot read the loaded entry')
    const bytes = await crypto.subtle.digest('SHA-256', await response.arrayBuffer())
    return { path: new URL(script.src).pathname, sha256: Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('') }
  })
  if (run.servedEntry.sha256 !== values['entry-sha256']) throw Error('Unexpected shared frontend')
  run.scene = await page.probe(() => {
    const stage = document.querySelector('[data-testid=replay3d-stage]')
    const gl = stage?.querySelector('canvas')?.getContext('webgl2')
    const ext = gl?.getExtension('WEBGL_debug_renderer_info')
    return { inputSha256: window.__pbInputAudit?.sha256, inputName: window.__pbInputAudit?.name,
      speed: document.querySelector('[data-test=pb-speed-current]')?.textContent.trim(),
      quality: stage?.dataset.quality, renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null,
      visibility: document.visibilityState, focused: document.hasFocus(),
      buffer: gl ? [gl.drawingBufferWidth, gl.drawingBufferHeight] : null }
  })
  const input = fixturePath('random-battle-example')
  if (run.scene.inputSha256 !== await fileDigest(input) || run.scene.inputName !== basename(input) ||
      run.scene.speed !== '1×' || run.scene.quality !== 'mid' || !run.scene.renderer ||
      /swiftshader|llvmpipe|software|basic render/i.test(run.scene.renderer)) throw Error('Replay scene identity mismatch')
  run.initialCanvas = await page.probe(sampleRenderedStage)
  const seek = seconds => seekReplayTime(page, seconds)
  run.soak = { eventsFile: 'events.jsonl' }
  const events = join(out, run.soak.eventsFile)
  writeFileSync(events, '', { flag: 'wx' })
  save()
  await captureSoak({ page, seek, seconds, file: events, result: run.soak, tolerance: 2.5, presentation: 'offscreen' })
  run.stopReason = 'completed'
} catch (error) {
  run.error = error.message
  run.stopReason = error.stopReason ?? 'instrumentation-failure'
  process.exitCode = 1
} finally {
  clearTimeout(watchdog)
  if (observer) {
    writeFileSync(marker, '', { flag: 'wx' })
    const timeout = setTimeout(() => observer.kill(), 10000)
    try { run.memorySamplerError = await observerDone } finally { clearTimeout(timeout) }
  }
  if (host) {
    if (run.nativeHost) {
      try { await Promise.race([host.client.send('Browser.close'), delay(2000)]) } catch { /* host may close CDP first */ }
    }
    host.client.dispose()
  }
  run.endTime = new Date().toISOString()
  save()
}
if (run.stopReason === 'completed') {
  try {
    if (run.memorySamplerError) throw Error(run.memorySamplerError)
    const metrics = summarizeProcessMemory(run, readFileSync(join(out, memoryFile), 'utf8'), 3000)
    writeFileSync(join(out, 'memory.json'), JSON.stringify({ presentation: 'offscreen', foregroundSelectionEligible: false, ...metrics }, null, 2) + '\n')
    if (seconds === 1800 && metrics.steadyStateUnavailable) throw Error(metrics.steadyStateUnavailable)
  } catch (error) {
    run.memoryEvidenceError = error.message
    save()
    process.exitCode = 1
  }
}
