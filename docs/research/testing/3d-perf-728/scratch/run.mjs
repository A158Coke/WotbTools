// 一次性采集：run.mjs <scenarioId,...|all> <throttle,...> --run-id=x [--profile] [--fixture=x] [--secs=30] [--tag=x]
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { captureSoak, seekReplayTime } from './soak.mjs'
import { root, ORIGIN, fixturePath, findChrome, launchChromeForCdp, openReplay3d, delay } from './lib.mjs'
import { startTimelineTrace, observeSubmissionAndLayout, observeAnchorWrites } from './trace.mjs'
import { captureName, capturePolicy, sampleRenderedStage, verifySceneResources, verifyScoredEntry, verifyScoredFrames, verifyScoredScene } from './capture-policy.mjs'
import { beginWorkerAudit, fileDigest, openBenchmarkRuntime, pairingViewport, sha256, validatePairingIdentity, validateRegistration, verifyCandidateHost } from './runtime-capture.mjs'
const args = process.argv.slice(2)
const flag = (n, d) => args.find(a => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d
const runtime = flag('runtime', null)
if (runtime && args.includes('--diagnostic') && args.includes('--no-perf')) throw new Error('Choose one capture mode')
if (runtime && !args.includes('--diagnostic') && !args.includes('--no-perf')) args.push('--no-perf')
const repetition = Number(flag('repetition', 1))
const requestedSpeed = Number(flag('speed', 1))
if (!Number.isSafeInteger(repetition) || repetition < 1 || !Number.isFinite(requestedSpeed) || requestedSpeed <= 0) throw new Error('Invalid repetition or playback speed')
const pos = args.filter(a => !a.startsWith('--'))
if (!pos[0]) throw new Error('Usage: node run.mjs <scenario,...|all> <CPU rate,...> --run-id=x [--fixture=example] [--secs=30]')
const perf = !args.includes('--no-perf')
const LAST_KNOWN = flag('last-known', null)
if (LAST_KNOWN !== null && !['on', 'off'].includes(LAST_KNOWN)) throw new Error('--last-known must be on or off')
const PROFILE = args.includes('--profile')
const TRACE = args.includes('--trace')
const cpuMetrics = args.includes('--cpu-metrics')
const fixture = flag('fixture', 'random-battle-example')
const SECS = Number(flag('secs', 30))
if (!(SECS > 0 && SECS <= 60)) throw new Error('capture duration must be in (0, 60] seconds')
const loadSeconds = Number(flag('load-timeout', runtime ? 200 : 90))
if (!Number.isFinite(loadSeconds) || loadSeconds < 1 || loadSeconds > 600) throw new Error('Load timeout must be in [1, 600] seconds')
const policy = capturePolicy(args, SECS)
const soakSeconds = Number(flag('soak-seconds', 0))
if (!Number.isInteger(soakSeconds) || soakSeconds < 0 || soakSeconds > 1800 ||
    (soakSeconds && (!runtime || perf || pos[0] !== 'follow-mid' || (pos[1] ?? '1') !== '1' || requestedSpeed !== 1 ||
    !args.includes('--sample-memory') || !flag('registration') || args.includes('--probe-control')))) {
  throw new Error('Soak requires registered follow-mid at 1×, timed score, whole-process memory and 1–1800 seconds')
}
const probeControl = args.includes('--probe-control')
if (probeControl) {
  if (!runtime || perf) throw new Error('--probe-control requires a desktop benchmark with diagnostics disabled')
  policy.mode = 'probe-control'
}
const windowSize = { width: Number(process.env.VW || 1280), height: Number(process.env.VH || 720), dpr: Number(process.env.VDPR || 1) }
const dataset = process.env.DATASET
const sourceRoot = process.env.BENCH_SOURCE_ROOT || root
const sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: sourceRoot, encoding: 'utf8' }).trim()
const workingTreeDirty = runtime && !!execFileSync('git', ['status', '--porcelain'], { cwd: sourceRoot, encoding: 'utf8' }).trim()
const collectorSources = ['./run.mjs', './lib.mjs', './runtime-capture.mjs', './capture-policy.mjs', './trace.mjs', './soak.mjs',
  '../../../../../frontend/scripts/browser-chrome.mjs', '../../../../../frontend/scripts/browser-page.mjs']
if (args.includes('--sample-memory')) collectorSources.push('./windows-process-samples.ps1')
const collectorSha256 = runtime && sha256(JSON.stringify(collectorSources.map(path => [path, sha256(readFileSync(new URL(path, import.meta.url)))])))
const agent = JSON.parse(readFileSync(resolve(sourceRoot, 'deploy/agent/source.json'), 'utf8'))
const trackedPatch = execFileSync('git', ['diff', '--no-ext-diff', 'HEAD', '--', 'frontend/src', 'frontend/package.json', 'frontend/pnpm-lock.yaml'], { cwd: sourceRoot })
const localTrackedPatchSha256 = runtime || process.env.BENCH_SOURCE_ROOT || !process.env.ORIGIN
  ? createHash('sha256').update(trackedPatch).digest('hex') : null
mkdirSync('out', { recursive: true })
const tag = flag('tag', '')
// 场景：camera(top|free|follow|recorder) / t0 / armorhl / dynres / q
const SC = {
  'top-mid':        { cam: '固定',   t0: 60,  q: 'mid', armorhl: 0, dynres: 0 },
  // R7 幽灵片段：random-battle-example 在 150–170s 有 3 个 lastKnown 幽灵名牌入镜。
  'top-mid-ghost':  { cam: '固定',   t0: 150, q: 'mid', armorhl: 0, dynres: 0 },
  'free-mid':       { cam: '自由',   t0: 60,  q: 'mid', armorhl: 0, dynres: 0 },
  'follow-mid':     { cam: 'follow', t0: 60,  q: 'mid', armorhl: 0, dynres: 0 },
  'rec-arcade-a0':  { cam: '录像者', t0: 125, q: 'mid', armorhl: 0, dynres: 0 },
  'rec-arcade-a1':  { cam: '录像者', t0: 125, q: 'mid', armorhl: 1, dynres: 0 },
  'rec-scoped-a0':  { cam: '录像者', t0: 95,  q: 'mid', armorhl: 0, dynres: 0 },
  'rec-scoped-a1':  { cam: '录像者', t0: 95,  q: 'mid', armorhl: 1, dynres: 0 },
  'rec-scoped-high-a1': { cam: '录像者', t0: 95, q: 'high', armorhl: 1, dynres: 0 },
  'orbit-mid':      { cam: '固定',   t0: 60,  q: 'mid', armorhl: 0, dynres: 0, drag: 1 },
  'orbit-wheel-mid':{ cam: '自由',   t0: 60,  q: 'mid', armorhl: 0, dynres: 0, drag: 2 },
  'top-ex':         { cam: '固定',   t0: 40,  q: 'mid', armorhl: 0, dynres: 0 },
  'rec-ex':         { cam: '录像者', t0: 40,  q: 'mid', armorhl: 0, dynres: 0 },
  'follow-high':    { cam: 'follow', t0: 60,  q: 'high', armorhl: 0, dynres: 0 },
  'follow-mid-dyn': { cam: 'follow', t0: 60,  q: 'mid', armorhl: 0, dynres: 1 },
}
const ids = pos[0] === 'all' ? Object.keys(SC) : pos[0].split(',')
const throttles = (pos[1] || '1').split(',').map(Number)
if (throttles.some(rate => !Number.isFinite(rate) || rate < 1)) throw new Error('CPU throttle must be at least 1')
if (flag('cdp-port-file') && ids.length * throttles.length !== 1) throw new Error('Use a fresh dedicated candidate profile for each capture')
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))] : null }
for (const id of ids) {
  for (const rate of throttles) {
    const name = captureName({ tag: runtime ? `${runtime}_${tag}` : tag, fixture, scenario: id, rate, ...policy, viewport: windowSize })
    const run = { name, fixture, scenario: id, rate, secs: SECS, captureMode: policy.mode, runId: policy.runId, sourceSha,
      ...(runtime && { schemaVersion: 2, runtime, repetition, startTime: new Date().toISOString(), collectorSha256, workingTreeDirty }) }
    const output = `out/${name}.json`
    // 先登记试验；收集器进程中断也留下失败轮，重复 run-id 不会写坏原始数据。
    if (runtime) writeFileSync(output, JSON.stringify({ ...run, stopReason: 'instrumentation-failure', error: 'Capture did not finish' }), { flag: 'wx' })
    try {
      await runScenario(id, rate, run)
      if (run.memorySamplerError) throw stopped('instrumentation-failure', 'Requested memory sampler failed: ' + run.memorySamplerError)
      if (runtime) run.stopReason = 'completed'
    } catch (error) {
      if (!runtime) throw error
      run.stopReason = error.stopReason || 'instrumentation-failure'
      run.error = error.message
      process.exitCode = 1
      console.error(name, run.stopReason, run.error)
    }
    if (runtime) {
      const temporary = output + '.' + process.pid + '.tmp'
      writeFileSync(temporary, JSON.stringify(run), { flag: 'wx' })
      renameSync(temporary, output)
    } else writeFileSync(output, JSON.stringify(run), { flag: 'wx' })
  }
}

function stopped(reason, message) { return Object.assign(new Error(message), { stopReason: reason }) }
function checkedIdentity(verify, ...values) {
  try { return verify(...values) }
  catch (error) { throw stopped('invalid-identity', error.message) }
}

async function runScenario(id, rate, run) {
  const name = run.name
  const sc = SC[id]
  if (!sc) throw new Error('Unknown scenario: ' + id)
  const replayDigest = sha256(readFileSync(fixturePath(fixture)))
  const registrationFile = flag('registration', null)
  let environment, protocolSha256
  if (registrationFile) {
    const bytes = readFileSync(registrationFile)
    environment = checkedIdentity(validateRegistration, JSON.parse(bytes))
    protocolSha256 = sha256(bytes)
  }
  if (runtime && process.env.BENCH_ARTIFACT) run.actualArtifactSha256 = await fileDigest(process.env.BENCH_ARTIFACT)
  const chrome = runtime ? await openBenchmarkRuntime(runtime, flag('cdp-port-file'), ORIGIN) : await launchChromeForCdp(findChrome(), { gpu: true })
  let expired = false
  // 断开 CDP 也能唤醒卡在 renderer 上的 Runtime.evaluate。
  const watchdog = runtime && setTimeout(() => { expired = true; chrome.client.dispose() }, (180 + loadSeconds + SECS + soakSeconds) * 1000)
  let sampler, samplerDone, samplerStop
  let page
  const networkFailures = []
  const pendingAssets = new Map()
  try {
    if (runtime && args.includes('--sample-memory')) {
      // Edge 启动器可能在完成初始化前派生真实 browser 并退出；内存采样从活跃实例的 OS PID 开始。
      const pid = chrome.pid ? (await chrome.client.send('SystemInfo.getProcessInfo')).processInfo.find(process => process.type === 'browser')?.id
        : Number(flag('root-pid'))
      if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('--sample-memory requires the dedicated host root PID')
      run.rootProcessId = pid
      run.memorySamples = `${name}-memory.csv`
      samplerStop = resolve('out', name + '-memory.stop')
      if (existsSync(samplerStop)) throw new Error('Sampler stop marker already exists')
      sampler = spawn(process.env.BENCH_POWERSHELL || 'powershell.exe', ['-NoProfile', '-File', fileURLToPath(new URL('./windows-process-samples.ps1', import.meta.url)),
        '-RootProcessId', String(pid), '-OutputPath', resolve('out', run.memorySamples), '-StopPath', samplerStop], { windowsHide: true, stdio: 'inherit' })
      samplerDone = new Promise(resolve => {
        sampler.once('error', error => resolve(error.message))
        sampler.once('exit', (code, signal) => resolve(code === 0 ? null : `exit=${code}, signal=${signal}`))
      })
    }
    let gpu
    try { ({ gpu } = await chrome.client.send('SystemInfo.getInfo')) }
    catch (error) {
      if (!runtime) throw error
      run.gpuRuntimeUnavailable = error.message
    }
    const { product, userAgent } = await chrome.client.send('Browser.getVersion')
    Object.assign(run, { product, ...(runtime && { userAgent, launchArguments: chrome.launchArgs ?? null }) })
    if ((runtime === 'edge' && !/Edg(?:e)?\//.test(userAgent)) || (runtime === 'chrome' && (!/Chrome\//.test(userAgent) || /Edg(?:e)?\/|Electron\//.test(userAgent)))) {
      throw stopped('invalid-identity', 'Browser.getVersion differs from the requested runtime: ' + userAgent)
    }
    if (environment && ['electron', 'tauri'].includes(runtime)) {
      try { run.nativeHost = await verifyCandidateHost(chrome.client, Number(flag('root-pid')), environment.artifacts?.[runtime]?.hostSha256) }
      catch (error) { throw stopped('invalid-identity', error.message) }
    }
    let renderer = gpu?.auxAttributes?.glRenderer
    const software = /swiftshader|llvmpipe|software|basic render/i
    if (runtime && gpu) run.gpuRuntime = { devices: gpu.devices, featureStatus: gpu.featureStatus, renderer }
    if (!runtime && (!renderer || software.test(renderer))) throw new Error('Hardware GL required: ' + renderer)
    const datasetQuery = dataset ? '&data=' + encodeURIComponent(dataset) : ''
    const urls = []
    const workerTargets = new Set()
    let discoverWorkers = false
    if (runtime) {
      const remember = ({ targetInfo }) => {
        if (targetInfo?.type === 'worker' && targetInfo.url) workerTargets.add(targetInfo.url)
      }
      chrome.client.on('Target.targetCreated', remember)
      chrome.client.on('Target.targetInfoChanged', remember)
      try {
        await chrome.client.send('Target.setDiscoverTargets', { discover: true, filter: [{ type: 'worker' }, { type: 'page' }] })
        discoverWorkers = true
      } catch (error) { run.workerDiscoveryUnavailable = error.message }
    }
    const observeNetwork = async sessionId => {
      if (runtime) {
        await chrome.client.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${beginWorkerAudit.toString()})()` }, sessionId)
        chrome.client.on('Network.requestWillBeSent', ({ requestId, request }, session) => {
          if (session !== sessionId) return
          const path = new URL(request.url).pathname
          if (/\/(wasm|assets|map|glb|__assets)\//.test(path)) pendingAssets.set(requestId, path)
        })
        chrome.client.on('Network.loadingFinished', ({ requestId }, session) => {
          if (session === sessionId) pendingAssets.delete(requestId)
        })
        chrome.client.on('Network.loadingFailed', ({ requestId, errorText }, session) => {
          if (session !== sessionId) return
          const path = pendingAssets.get(requestId)
          if (path && networkFailures.length < 40) networkFailures.push({ path, errorText })
          pendingAssets.delete(requestId)
        })
      }
      chrome.client.on('Network.responseReceived', ({ response }, session) => {
        if (session === sessionId && response.status === 200) urls.push(response.url)
        if (runtime && session === sessionId && response.status >= 400 && networkFailures.length < 40) {
          const path = new URL(response.url).pathname
          if (/\/(wasm|assets|map|glb|__assets)\//.test(path)) networkFailures.push({ path, status: response.status })
        }
      })
      await chrome.client.send('Network.enable', {}, sessionId)
      if (runtime) await chrome.client.send('Page.addScriptToEvaluateOnNewDocument', { source:
        "document.addEventListener('webglcontextlost', event => { if (event.target.closest('[data-testid=replay3d-stage]')) window.__pbBenchmarkContextLost = true }, true)" }, sessionId)
    }
    // 自动启动的工作台在切换 3D 面板时即创建 renderer；追踪 hook 在切换前安装。
    let viewerStart
    const beforeViewer = async page => { if (TRACE) await page.probe(observeSubmissionAndLayout); viewerStart = Date.now() }
    page = await openReplay3d(chrome, { fixture, perf, desktopBenchmark: !!runtime, observeNetwork, beforeViewer, allowAutoStart: true, query: `&q=${sc.q}&armorhl=${sc.armorhl}&dynres=${sc.dynres}${datasetQuery}` })
    const wasm = await page.callWith(async ref => {
      const response = await fetch('/wasm/' + ref + '/fingerprint.json')
      if (!response.ok) throw new Error('Cannot verify the served WASM fingerprint')
      return response.json()
    }, agent.ref)
    if (wasm.upstream_commit !== agent.ref || wasm.tag !== agent.artifact.release) throw stopped('invalid-identity', 'Served WASM fingerprint differs from source')
    const sid = page.sessionId
    await page.evaluate(`document.querySelector('[data-test="replay3d-start"]')?.click()`)
    if (perf) await page.waitForValue('!!window.__pbPerf && window.__pbPerf.snapshot().totalFrames > 30', Boolean, { timeout: loadSeconds * 1000, label: 'frames' })
    if (!perf) await page.waitFor(() => !!document.querySelector('.pb-roster-3d .pb-roster-row'), { timeout: loadSeconds * 1000, label: 'vehicles' })
    if (runtime) run.viewerReadyObservedMs = Date.now() - viewerStart
    await delay(5000)
    let followTank = null
    const expectedCamera = { '固定': 'top', '自由': 'free', '录像者': 'recorder', follow: 'follow' }[sc.cam]
    if (sc.cam === 'follow') followTank = await page.evaluate(`(()=>{const row=document.querySelector('.pb-roster-3d .pb-roster-row');row.click();return row.querySelector('[data-test=pb-roster-tank]').textContent})()`)
    else {
      const find = `document.querySelector('[data-testid="replay3d-camera"] [data-value="${expectedCamera}"]')`
      if (!(await page.evaluate(`!!(${find})`))) { await page.evaluate(`document.querySelector('[data-test="pb-secondary-entry"]')?.click()`); await delay(800) }
      await page.evaluate(`(${find}).click()`); await delay(400)
      await page.evaluate(`document.querySelector('[data-testid="display-close"]')?.click()`)
    }
    // R7：每轮显式设置 lastKnownOn 并核实实际开关状态，不继承 localStorage 偏好。
    if (LAST_KNOWN !== null) {
      await page.evaluate(`document.querySelector('[data-testid="display-toggle"]')?.click()`)
      await page.waitFor(() => !!document.querySelector('[data-testid="disp-last-known"]'), { timeout: 5000, label: 'last-known toggle' })
      const want = LAST_KNOWN === 'on'
      const read = () => page.probe(() => document.querySelector('[data-testid="disp-last-known"]')?.checked ?? null)
      if ((await read()) !== want) await page.evaluate(`document.querySelector('[data-testid="disp-last-known"]').click()`)
      await delay(200)
      const got = await read()
      if (got !== want) throw new Error(`lastKnownOn did not apply: wanted ${want}, got ${got}`)
      await page.evaluate(`document.querySelector('[data-testid="display-close"]')?.click()`)
      await delay(300)
    }
    await delay(1500)
    const seek = seconds => seekReplayTime(page, seconds)
    await seek(sc.t0)
    await chrome.client.send('Emulation.setCPUThrottlingRate', { rate }, sid)
    if (runtime) await chrome.client.send('Page.bringToFront', {}, sid)
    await delay(6000 * Math.max(1, rate / 2))   // 节流下预热：着色器 / 资源稳定
    const pre = perf && await page.probe(() => {
      const { sessionId, identity, resources, latest, events } = window.__pbPerf.snapshot()
      const loadingEvents = events.filter(event => event.sessionId === sessionId && event.stage !== 'terrain-build' && event.stage !== 'terrain-rebuild-inclusive')
      return { identity, resources, vehicles: latest?.veh, loadingEvents }
    })
    if (perf && !(pre.resources.textures > 1 && pre.vehicles > 0)) throw new Error('Empty replay scene')
    if (perf && expectedCamera && pre.identity.cameraMode !== expectedCamera) throw stopped('invalid-identity', 'Camera mismatch')
    if (!process.env.BENCH_ASSET_ROOT) throw new Error('BENCH_ASSET_ROOT is required to verify the served dataset')
    const expectedRoot = new URL(process.env.BENCH_ASSET_ROOT).href.replace(/\/$/, '')
    await chrome.client.send('Network.disable', {}, sid)
    const versionResponse = await fetch(expectedRoot + '/version.json', { cache: 'no-store', signal: AbortSignal.timeout(15000) })
    if (!versionResponse.ok) throw new Error('Cannot verify expected dataset version')
    const assetManifest = await versionResponse.text()
    const { dataset_id, release, content_digest } = JSON.parse(assetManifest)
    // The selected dataset is the actual asset configuration; when the harness pins one,
    // version.json must agree. Every terrain/scenery/vehicle URL must sit under this root.
    if (dataset && dataset !== dataset_id) throw stopped('invalid-identity', 'Selected dataset differs from the served asset version')
    const assets = { dataset_id, release, content_digest }
    assets.sources = checkedIdentity(verifySceneResources, urls, expectedRoot, assets, dataset || dataset_id, ['high', 'ultra'].includes(sc.q))
    assets.vehicleModelLoaded = assets.sources.vehicles.length > 0
    if (runtime && requestedSpeed !== 1) {
      await page.evaluate("document.querySelector('[data-test=pb-speed-current]').click()")
      run.availablePlaybackSpeeds = await page.waitForValue(
        "Array.from(document.querySelectorAll('[data-test=pb-speed-menu] [role=menuitemradio]'), el => Number(el.dataset.test.slice('pb-speed-'.length)))",
        values => values.length > 0, { timeout: 5000, label: 'playback speed options' })
      if (!run.availablePlaybackSpeeds.includes(requestedSpeed)) {
        throw stopped('invalid-identity', `Requested ${requestedSpeed}× is unavailable; player offers ${run.availablePlaybackSpeeds.join(', ')}×`)
      }
      await page.evaluate(`document.querySelector('[data-test="pb-speed-${requestedSpeed}"]').click()`)
    }
    const playbackSpeed = await page.evaluate("document.querySelector('[data-test=pb-speed-current]').textContent.trim()")
    if (runtime && playbackSpeed !== requestedSpeed + '×') throw stopped('invalid-identity', 'Unexpected replay speed: ' + playbackSpeed)
    // A checkout can change after vite build. Also identify the bytes actually served.
    const servedEntry = await page.probe(async () => {
      const script = Array.from(document.scripts).find(s => s.type === 'module' && s.src && new URL(s.src).pathname.startsWith('/assets/'))
      if (!script) return null
      const response = await fetch(script.src)
      if (!response.ok) throw new Error('Cannot verify the production entry module')
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await response.arrayBuffer()))
      return { path: new URL(script.src).pathname, sha256: Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') }
    })
    if (!perf) checkedIdentity(verifyScoredEntry, servedEntry, process.env.BENCH_ENTRY_SHA256)
    if (perf && !sourceSha.startsWith(pre.identity.buildCommit)) throw stopped('invalid-identity', 'Served build does not match BENCH_SOURCE_ROOT')
    if (perf && pre.identity.replayDigest !== replayDigest) throw new Error(`Scene and input file digests differ: ${pre.identity.replayDigest} != ${replayDigest}; events=${JSON.stringify(pre.loadingEvents.map(e => [e.stage, e.digest ?? e.status ?? '']))}`)
    const viewport = await page.probe(() => {
      const canvas = document.querySelector('[data-testid=replay3d-stage] canvas')
      const rect = canvas.getBoundingClientRect()
      const gl = canvas.getContext('webgl2')
      return { window: [innerWidth, innerHeight], stage: [rect.width, rect.height], buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], deviceDpr: devicePixelRatio, foreground: document.visibilityState === 'visible' && document.hasFocus() }
    })
    if (runtime) run.mainContext = await page.probe(() => {
      const gl = document.querySelector('[data-testid=replay3d-stage] canvas').getContext('webgl2')
      const info = gl?.getExtension('WEBGL_debug_renderer_info')
      return { contextLost: gl?.isContextLost() ?? null, requestedPowerPreference: gl?.getContextAttributes()?.powerPreference ?? null,
        observedRenderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null,
        verificationSource: info ? 'replay canvas / WEBGL_debug_renderer_info' : 'unavailable: debug renderer extension' }
    })
    if (runtime) {
      renderer = run.mainContext.observedRenderer || renderer
      if (!renderer || software.test(renderer)) throw stopped('invalid-identity', 'Missing hardware renderer evidence: ' + (renderer || 'unavailable'))
    }
    let payload, normalizedViewport
    if (runtime) {
      run.viewport = viewport
      run.focusBeforeCapture = await page.probe(() => ({ visibility: document.visibilityState, focused: document.hasFocus() }))
      normalizedViewport = checkedIdentity(pairingViewport, viewport, windowSize)
      // Network 停止采样后再读实际 worker / WASM 字节，避免污染场景来源列表与计时窗口。
      // Dedicated Worker 的入口经常不在 page target 的 Network 事件里。发现从上传前开始，
      // 短命 worker 被销毁后仍保留它实际加载的 URL；不靠 dist 中“存在”某个文件推定它运行过。
      if (discoverWorkers) {
        const { targetInfos } = await chrome.client.send('Target.getTargets')
        for (const target of targetInfos) if (target.type === 'worker' && target.url) workerTargets.add(target.url)
        await chrome.client.send('Target.setDiscoverTargets', { discover: false })
      }
      const workerAudit = await page.evaluate('window.__pbEndWorkerAudit()')
      run.workerAudit = workerAudit.map(({ url, replied, failed }) => ({ path: new URL(url).pathname, replied, failed }))
      for (const worker of workerAudit) if (worker.replied) workerTargets.add(worker.url)
      const resourcePaths = [...new Set([...workerTargets].map(raw => new URL(raw)).filter(url => {
        const origin = new URL(ORIGIN)
        return url.protocol === origin.protocol && url.host === origin.host && /^\/assets\/[^/]+\.js$/.test(url.pathname)
      }).map(url => url.pathname))].sort()
      run.observedWorkerPaths = resourcePaths
      payload = await page.callWith(async (workers, wasmPath) => {
        const hash = async path => {
          const response = await fetch(path)
          if (!response.ok) throw new Error('Cannot identify served bytes: ' + path)
          const bytes = await response.arrayBuffer()
          if (path.endsWith('.wasm') && new DataView(bytes).getUint32(0) !== 0x0061736d) throw new Error('Invalid WASM response: ' + path)
          const value = await crypto.subtle.digest('SHA-256', bytes)
          return Array.from(new Uint8Array(value), byte => byte.toString(16).padStart(2, '0')).join('')
        }
        return { wasmSha256: await hash(wasmPath), workerHashes: (await Promise.all(workers.map(hash))).sort() }
      }, resourcePaths, '/wasm/' + agent.ref + '/wotb_replay_wasm_bg.wasm')
      run.payload = payload
    }
    // Score runs get their scene facts from CDP/DOM/WebGL only: ?perf and the native
    // probe hooks stay disabled, but a missing production entry or a dead scene is fatal.
    let scoredScene = null
    if (!perf) {
      // DOM.getFileInputFiles is no longer exposed by this Chrome, and FileDrop clears
      // input.value after change. The new-document audit hashes the File bytes instead.
      await page.waitForValue(
        'window.__pbInputAudit && (window.__pbInputAudit.sha256 || window.__pbInputAudit.error)',
        Boolean,
        { timeout: 30000, label: 'input byte audit' },
      )
      const inputAudit = await page.probe(() => ({ ...window.__pbInputAudit }))
      scoredScene = await page.probe(() => {
        const stage = document.querySelector('[data-testid=replay3d-stage]')
        const canvas = stage?.querySelector('canvas')
        const gl = canvas && (canvas.getContext('webgl2') || canvas.getContext('webgl'))
        return {
          url: location.href,
          perfHandle: !!window.__pbPerf,
          camera: stage?.dataset.camera ?? null,
          followed: !!document.querySelector('.pb-roster-row.followed'),
          quality: stage?.dataset.quality ?? null,
          canvas: canvas ? { width: canvas.width, height: canvas.height, webgl: !!gl && !gl.isContextLost() } : null,
        }
      })
      checkedIdentity(verifyScoredScene, { ...scoredScene, inputSha256: inputAudit.sha256, expectedInputSha256: replayDigest, expectedCamera, expectedQuality: sc.q })
      scoredScene.input = inputAudit
    }
    Object.assign(run, { assets, wasm, viewport, servedEntry, renderer, product, replayDigest, playbackSpeed, scoredScene })
    let navigationStartMs
    const saveTrace = TRACE ? await startTimelineTrace(chrome.client) : null
    if (args.includes('--count-anchors')) await page.probe(observeAnchorWrites)
    if (PROFILE || cpuMetrics) await chrome.client.send('Performance.enable', {}, sid)
    if (PROFILE) {
      const { metrics } = await chrome.client.send('Performance.getMetrics', {}, sid)
      navigationStartMs = metrics.find(m => m.name === 'NavigationStart').value * 1000
      await chrome.client.send('Profiler.enable', {}, sid)
      await chrome.client.send('Profiler.setSamplingInterval', { interval: 500 }, sid)
      await chrome.client.send('Profiler.start', {}, sid)
    }
    await seek(sc.cam === 'follow' ? 66 : sc.t0)
    const readCpuMetrics = async () => Object.fromEntries(
      (await chrome.client.send('Performance.getMetrics', {}, sid)).metrics.map(({ name, value }) => [name, value]),
    )
    const stageBefore = !perf && await page.probe(sampleRenderedStage)
    const cpuBefore = cpuMetrics ? await readCpuMetrics() : null
    // Score runs prove continuous drawing with the canvas's own WebGL pixels, not page
    // compositor frames or a page-side rAF/UI clock: HUD-only updates must not make a
    // frozen 3D scene look alive. Four 720x16 strips are read back through a PBO every 1.5 s.
    const wall0 = Date.now()
    await page.evaluate(`(()=>{
      const duration = ${SECS} * 1000
      const scoreMode = ${JSON.stringify(!perf && !probeControl)}
      window.__pbPerf?.reset()
      window.__pbPerf?.startCapture({ scenarioId: ${JSON.stringify(id + '-x' + rate)}, durationMs: duration })
      const start = ${TRACE} ? performance.mark('pb-benchmark-start').startTime : performance.now()
      const timeline = document.querySelector('input.pb-range')
      window.__raf = { ts: [], start, timeOrigin: performance.timeOrigin, end: start + duration, timelineStart: Number(timeline.value) }
      const lostFocus = () => { window.__raf.foregroundInterrupted = true }
      const changedVisibility = () => { if (document.hidden) lostFocus() }
      if (${Boolean(runtime)}) {
        window.__raf.foregroundInterrupted = document.hidden || !document.hasFocus()
        window.addEventListener('blur', lostFocus)
        document.addEventListener('visibilitychange', changedVisibility)
      }
      function sample(t) {
        if (t >= start + duration) {
          window.__raf.timelineEnd = Number(timeline.value)
          window.__raf.wallDurationMs = t - start
          if (${Boolean(runtime)}) {
            window.__raf.ts.push(t)
            window.removeEventListener('blur', lostFocus)
            document.removeEventListener('visibilitychange', changedVisibility)
          }
          return
        }
        if (t >= start) window.__raf.ts.push(t)
        window.__raf.id = requestAnimationFrame(sample)
      }
      window.__raf.id = requestAnimationFrame(sample)
      window.__ghost = { samples: [], maxGhosts: 0, maxAnchors: 0 }
      const ghostSample = () => {
        const anchors = Array.from(document.querySelectorAll('.vehicle-label-anchor:not([hidden])'))
        const ghosts = anchors.filter(a => a.querySelector('.label-last-known')).length
        window.__ghost.samples.push({ at: performance.now() - start, replayT: Number(timeline.value), anchors: anchors.length, ghosts })
        window.__ghost.maxGhosts = Math.max(window.__ghost.maxGhosts, ghosts)
        window.__ghost.maxAnchors = Math.max(window.__ghost.maxAnchors, anchors.length)
      }
      ghostSample()
      window.__ghost.timer = setInterval(ghostSample, 250)
      window.__canvasProbe = null
      // 评分模式才安装 PBO 探针；诊断模式不得为此多一次 bufferData 或 GPU 回读。
      if (scoreMode) {
      window.__canvasProbe = { frames: [], error: null, stopped: false, cpuMs: 0, samples: 0, maxCpuMs: 0 }
      const probeCanvas = document.querySelector('[data-testid=replay3d-stage] canvas')
      const probeGl = probeCanvas && probeCanvas.getContext('webgl2')
      if (!probeCanvas || !probeGl) {
        window.__canvasProbe.error = 'missing WebGL2 3D canvas'
      } else {
        // 异步 PBO 回读：4 条横带覆盖画面中部，每条 720x16 像素；一次 readPixels
        // 写入 PIXEL_PACK_BUFFER 后 fence，下一次采样只在 fence 已 signal 时
        // getBufferSubData，避免同步等待 GPU。采样的是 3D 画布自身像素。
        const probeWMax = 720
        const probeH = 16
        const probeStrips = 4
        const probePx = new Uint8Array(probeWMax * probeH * 4 * probeStrips)
        const probePbo = probeGl.createBuffer()
        probeGl.bindBuffer(probeGl.PIXEL_PACK_BUFFER, probePbo)
        probeGl.bufferData(probeGl.PIXEL_PACK_BUFFER, probePx.byteLength, probeGl.STREAM_READ)
        probeGl.bindBuffer(probeGl.PIXEL_PACK_BUFFER, null)
        let probeSync = null
        let probePendingAt = 0
        let probeIssueMs = 0
        let probeUsed = 0
        let probeLast = -Infinity
        const probeLoop = () => {
          if (window.__canvasProbe.stopped) return
          const now = performance.now()
          // 计时窗口结束后不再发起新的回读；窗口外的一次变化不能作为窗口内持续绘制的证据。
          if (now > start + duration) {
            window.__canvasProbe.stopped = true
            return
          }
          if (probeSync) {
            const status = probeGl.clientWaitSync(probeSync, 0, 0)
            if (status === probeGl.ALREADY_SIGNALED || status === probeGl.CONDITION_SATISFIED) {
              const cpuStart = performance.now()
              probeGl.bindBuffer(probeGl.PIXEL_PACK_BUFFER, probePbo)
              probeGl.getBufferSubData(probeGl.PIXEL_PACK_BUFFER, 0, probePx, 0, probeUsed)
              probeGl.bindBuffer(probeGl.PIXEL_PACK_BUFFER, null)
              probeGl.deleteSync(probeSync)
              probeSync = null
              let hash = 2166136261
              const colors = new Set()
              for (let i = 0; i < probeUsed; i += 4) {
                if (!probePx[i + 3]) continue
                colors.add((probePx[i] << 16) | (probePx[i + 1] << 8) | probePx[i + 2])
                hash ^= probePx[i]; hash = Math.imul(hash, 16777619)
                hash ^= probePx[i + 1]; hash = Math.imul(hash, 16777619)
                hash ^= probePx[i + 2]; hash = Math.imul(hash, 16777619)
              }
              const cpuMs = performance.now() - cpuStart + probeIssueMs
              probeIssueMs = 0
              window.__canvasProbe.cpuMs += cpuMs
              window.__canvasProbe.samples++
              window.__canvasProbe.maxCpuMs = Math.max(window.__canvasProbe.maxCpuMs, cpuMs)
              window.__canvasProbe.frames.push({
                at: probePendingAt,
                hash: (hash >>> 0).toString(16),
                colors: colors.size,
              })
            }
          }
          if (!probeSync && now - probeLast >= 1500) {
            probeLast = now
            const issueStart = performance.now()
            const w = probeGl.drawingBufferWidth
            const h = probeGl.drawingBufferHeight
            const ww = Math.min(probeWMax, w)
            const x = Math.max(0, Math.floor((w - ww) / 2))
            probeGl.bindBuffer(probeGl.PIXEL_PACK_BUFFER, probePbo)
            let offset = 0
            for (let strip = 1; strip <= probeStrips; strip++) {
              const y = Math.max(0, Math.min(h - probeH, Math.floor(h * strip / 5) - probeH / 2))
              probeGl.readPixels(x, y, ww, probeH, probeGl.RGBA, probeGl.UNSIGNED_BYTE, offset)
              offset += ww * probeH * 4
            }
            probeGl.bindBuffer(probeGl.PIXEL_PACK_BUFFER, null)
            probeUsed = offset
            probeSync = probeGl.fenceSync(probeGl.SYNC_GPU_COMMANDS_COMPLETE, 0)
            probePendingAt = now - start
            probeIssueMs = performance.now() - issueStart
            probeGl.flush()
          }
          requestAnimationFrame(probeLoop)
        }
        requestAnimationFrame(probeLoop)
        }
      }
      window.__lt = []
      new PerformanceObserver(list => {
        for (const e of list.getEntries()) if (e.startTime >= start && e.startTime < start + duration) window.__lt.push([e.startTime,e.duration])
      }).observe({type:'longtask',buffered:false})
    })()`)
    let cpuMid = null
    if (sc.drag) {
      const box = await page.evaluate(`(()=>{const r=document.querySelector('[data-testid=replay3d-stage] canvas').getBoundingClientRect(); return [r.x+r.width/2, r.y+r.height/2]})()`)
      const send = (p) => chrome.client.send('Input.dispatchMouseEvent', p, sid)
      const end = Date.now() + SECS * 1000; let k = 0
      while (Date.now() < end) {
        const [cx, cy] = box
        if (sc.drag === 2) { await send({ type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: (k % 2 ? 120 : -120) }); await delay(250) }
        await send({ type: 'mouseMoved', x: cx, y: cy })
        await send({ type: 'mousePressed', x: cx, y: cy, button: 'left', buttons: 1, clickCount: 1 })
        for (let i = 1; i <= 10; i++) { await send({ type: 'mouseMoved', x: cx + i * 15 * (k % 2 ? -1 : 1), y: cy + i * 3, button: 'left', buttons: 1 }); await delay(30) }
        await send({ type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 })
        k++; await delay(300)
      }
    } else if (cpuMetrics && SECS === 60 && args.includes('--split-window')) {
      await delay(30000)
      cpuMid = await readCpuMetrics()
      await delay(Math.max(0, wall0 + 60000 - Date.now()))
    } else await delay(SECS * 1000)
    if (runtime) {
      await page.waitForValue('window.__raf.wallDurationMs', Number.isFinite, { timeout: 5000, label: 'final timed rAF' })
        .catch(() => { throw stopped('deadline', 'No final rAF within the wall-clock deadline') })
      if (await page.evaluate('!!window.__pbBenchmarkContextLost')) throw stopped('context-lost', 'Replay WebGL context was lost')
      if (!await page.probe(() => document.visibilityState === 'visible' && document.hasFocus() && !window.__raf.foregroundInterrupted)) throw stopped('invalid-identity', 'Benchmark window lost foreground')
    }
    const cpuAfter = cpuMetrics ? await readCpuMetrics() : null
    let scoredEvidence = null
    let canvasProbe = null
    if (!perf && !probeControl) {
      await page.evaluate('window.__canvasProbe.stopped = true')
      await delay(400)
      canvasProbe = await page.evaluate('({ frames: window.__canvasProbe.frames, error: window.__canvasProbe.error, cpuMs: window.__canvasProbe.cpuMs, samples: window.__canvasProbe.samples, maxCpuMs: window.__canvasProbe.maxCpuMs })')
      run.canvasProbe = canvasProbe
      if (canvasProbe.error) throw new Error('Canvas probe failed: ' + canvasProbe.error)
      try {
        scoredEvidence = verifyScoredFrames(canvasProbe.frames, { durationMs: SECS * 1000, maxGapMs: 2500 })
      } catch (error) {
        if (/frozen|stopped drawing/.test(error.message)) throw stopped('renderer-frozen', error.message)
        throw error
      }
      scoredEvidence.source = 'webgl-strips-async'
      scoredEvidence.probeError = canvasProbe.error
      // 采样成本只算 getBufferSubData/hash 的同步 CPU；GPU 异步回读已在 fence 后，
      // 百分比用于证明连续门禁没有把评分拖成另一个负载。
      scoredEvidence.probeCpuMs = Math.round(canvasProbe.cpuMs * 10) / 10
      scoredEvidence.probeSamples = canvasProbe.samples
      scoredEvidence.probeMaxCpuMs = Math.round(canvasProbe.maxCpuMs * 10) / 10
      scoredEvidence.probeCpuPct = Math.round((canvasProbe.cpuMs / (SECS * 1000)) * 1000) / 10
      scoredEvidence.hashes = canvasProbe.frames.map(frame => [Math.round(frame.at), frame.hash, frame.colors])
    }
    const cap = perf && await page.evaluate(`window.__pbPerf.stopCapture()`)
    const snap = perf && await page.evaluate(`(()=>{const s=window.__pbPerf.snapshot(); return {identity:s.identity, resources:s.resources, armorRt:s.armorRt, gpu:s.gpu, slowest:s.slowest, events:s.events, annotation:s.annotation}})()`)
    let profile = null
    if (PROFILE) { profile = (await chrome.client.send('Profiler.stop', {}, sid)).profile }
    const raf = await page.evaluate("({ts:window.__raf.ts, lt:window.__lt, ghost:window.__ghost, start:window.__raf.start, timeOrigin:window.__raf.timeOrigin, wallDurationMs:window.__raf.wallDurationMs, timelineStart:window.__raf.timelineStart, timelineEnd:window.__raf.timelineEnd ?? Number(document.querySelector('input.pb-range').value)})")
    run.raf = raf
    await page.evaluate('clearInterval(window.__ghost.timer)')
    if (saveTrace) {
      mkdirSync('out/traces', { recursive: true })
      await saveTrace(`out/traces/${name}.json`)
      raf.nativeCalls = await page.evaluate('window.__pbBenchCalls')
    }
    await page.evaluate('cancelAnimationFrame(window.__raf.id)')
    const iv = raf.ts.slice(1).map((t, i) => t - raf.ts[i])
    const fr = cap?.frames || []
    if (!(raf.timelineEnd > raf.timelineStart)) throw stopped('renderer-frozen', 'Replay timeline did not advance')
    if (!iv.length || (perf && (!fr.length || cap.interrupted))) throw new Error('Empty or interrupted capture')
    const countAbove = threshold => iv.filter(value => value > threshold).length
    const ordered = [...iv].sort((a, b) => a - b)
    const nearestRank = Object.fromEntries([50, 90, 95, 99].map(p => ['p' + p, ordered[Math.ceil(p / 100 * ordered.length) - 1]]))
    const stat = {
      n: iv.length, p50: pct(iv, .5), p90: pct(iv, .9), p95: pct(iv, .95), p99: pct(iv, .99), max: Math.max(...iv),
      percentileMethod: 'rounded index p*(n-1), retained for historical comparisons', nearestRank,
      gt33: countAbove(33.4), gt50: countAbove(50), gt100: countAbove(100), gt200: countAbove(200), gt400: countAbove(400),
      wallSec: (Date.now() - wall0) / 1000, observedSec: (raf.ts.at(-1) - raf.ts[0]) / 1000,
      longtasks: raf.lt.length, longtaskTotalMs: raf.lt.reduce((a, b) => a + b[1], 0),
      longtaskMax: Math.max(0, ...raf.lt.map(entry => entry[1])),
    }
    const cpu = fr.map(frame => frame.cpuFrameMs)
    const dpr = fr.map(frame => frame.dpr)
    const frameStat = fr.length ? {
      n: fr.length, rebuilds: fr.at(-1).terrainRebuilds - fr[0].terrainRebuilds, checks: fr.at(-1).terrainChecks,
      cpu_p50: pct(cpu, .5), cpu_p95: pct(cpu, .95), cpu_max: Math.max(...cpu),
      armorCallFrames: fr.filter(f => f.armorCalls > 0).length,
      dprMin: Math.min(...dpr), dprMax: Math.max(...dpr), tRange: [fr[0].t, fr.at(-1).t],
    } : null
    const stageAfter = !perf && await page.probe(sampleRenderedStage)
    const out = Object.assign(run, {
      stageBefore, stageAfter, canvasProbe,
      name, fixture, scenario: id, sc, rate, windowSize, secs: SECS, captureMode: policy.mode, runId: policy.runId, scoredScene, scoredEvidence, stat, frameStat, captureStats: cap?.statistics,
      captureEvents: cap?.events, captureDroppedEvents: cap?.droppedEvents,
      loadingEvents: pre?.loadingEvents, captureReason: cap?.reason, interrupted: cap?.interrupted,
      identity: cap?.identity ?? snap?.identity,
      resources: snap?.resources, gpu: snap?.gpu, raf, frames: fr, sourceSha, localTrackedPatchSha256, servedEntry,
      product, renderer, dataset, assets, wasm, viewport, replayDigest, playbackSpeed, perf, followTank, startedAt: cap?.startedAt, stoppedAt: cap?.stoppedAt,
      lastKnown: LAST_KNOWN, ghost: LAST_KNOWN === null ? null : raf.ghost,
    })
    if (runtime && environment) {
      const expectedStart = sc.cam === 'follow' ? 66 : sc.t0
      const expectedEnd = expectedStart + SECS * requestedSpeed
      const registration = environment.artifacts?.[runtime]
      const foreground = await page.probe(() => document.visibilityState === 'visible' && document.hasFocus())
      if (!foreground || Math.abs(raf.timelineStart - expectedStart) > environment.replayToleranceSeconds ||
          Math.abs(raf.timelineEnd - expectedEnd) > environment.replayToleranceSeconds) {
        throw stopped('invalid-identity', 'Timed window differs from the registered foreground replay workload')
      }
      if (!registration || !run.actualArtifactSha256 || registration.sha256 !== run.actualArtifactSha256 ||
          !servedEntry || registration.entrySha256 !== servedEntry.sha256 || environment.sourceSha !== sourceSha) {
        throw stopped('invalid-identity', 'Actual source/artifact/entry differs from the preregistered identity')
      }
      if (sc.drag) throw stopped('invalid-identity', 'Wall-paced orbit gestures cannot be paired as a fixed camera path')
      const vehicleEid = await page.evaluate("document.querySelector('.pb-roster-3d .pb-roster-row.followed')?.dataset.accountId || null")
      if (sc.cam === 'follow' && !vehicleEid) throw stopped('invalid-identity', 'Missing followed vehicle entity ID')
      const { artifacts, ...conditions } = environment
      run.pairingIdentity = checkedIdentity(validatePairingIdentity, { protocolSha256, collectorSha256, sourceSha, patchSha256: localTrackedPatchSha256,
          replaySha256: replayDigest, wasmCommit: wasm.upstream_commit, ...payload, dataset: dataset_id,
          assetManifestSha256: sha256(assetManifest), scenario: id, camera: expectedCamera, vehicleEid,
          cameraPathSha256: sha256(JSON.stringify([sc.cam, vehicleEid, expectedStart, expectedEnd, requestedSpeed])),
          quality: sc.q, armorHighlight: sc.armorhl, dynres: sc.dynres, lastKnown: LAST_KNOWN, viewport: normalizedViewport,
          renderer: run.mainContext.observedRenderer, playbackSpeed, replayStart: expectedStart, replayEnd: expectedEnd, seconds: SECS, rate,
          captureMode: policy.mode, hooks: policy.hooks, cpuMetrics, environment: conditions }, run.mainContext, servedEntry)
    }
    if (profile) out.profile = { p0: profile.startTime / 1000 - navigationStartMs, startTime: profile.startTime, nodes: profile.nodes, samples: profile.samples, timeDeltas: profile.timeDeltas }
    if (args.includes('--count-anchors')) out.anchorWrites = await page.evaluate('window.__pbBenchAnchorWrites')
    if (cpuBefore && cpuAfter) {
      const names = ['Timestamp', 'TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'LayoutCount', 'RecalcStyleCount']
      out.chromeMetricDelta = Object.fromEntries(names.map(key => [key, cpuAfter[key] - cpuBefore[key]]))
      if (cpuMid) out.first30MetricDelta = Object.fromEntries(names.map(key => [key, cpuMid[key] - cpuBefore[key]]))
    }
    console.log(name, JSON.stringify(stat), JSON.stringify(frameStat), 'camMode', snap?.identity?.cameraMode, 'errs', page.consoleErrors.length)
    await chrome.client.send('Emulation.setCPUThrottlingRate', { rate: 1 }, sid)
    if (soakSeconds) {
      run.soak = { eventsFile: name + '-soak.jsonl' }
      const file = resolve('out', run.soak.eventsFile)
      writeFileSync(file, '', { flag: 'wx' })
      await captureSoak({ page, seek, seconds: soakSeconds, file, result: run.soak, tolerance: environment.replayToleranceSeconds })
    }
    if (args.includes('--verify-labels') || args.includes('--verify-resize')) {
      await page.evaluate("document.querySelector('[data-test=pb-play]').click()")
      for (const time of [66, 95]) {
        if (time === 95 && args.includes('--verify-resize')) {
          await page.emulate({ width: 840, height: 420, deviceScaleFactor: 2, touch: false })
        }
        await seek(time)
        await delay(1000)
        const rows = await page.probe(() => Array.from(document.querySelectorAll('.vehicle-label-anchor'), anchor => ({
          eid: anchor.dataset.eid,
          visible: !anchor.hidden,
          text: anchor.textContent.trim(),
          hpWidth: anchor.querySelector('.pb-hp-fill')?.style.width,
          reload: Array.from(anchor.querySelectorAll('.reload-shell'), el => [el.dataset.state, el.firstElementChild?.style.width]),
        })))
        const contentHash = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
        const geometry = await page.probe(() => {
          const canvas = document.querySelector('[data-testid=replay3d-stage] canvas')
          return {
            cssSize: [canvas.clientWidth, canvas.clientHeight], bufferSize: [canvas.width, canvas.height],
            anchors: Array.from(document.querySelectorAll('.vehicle-label-anchor:not([hidden])'), el => ({
              eid: el.dataset.eid, transform: el.style.transform,
            })),
          }
        })
        mkdirSync('out/visual', { recursive: true })
        writeFileSync(`out/visual/${name}-${time}s.json`, JSON.stringify({ geometry, contentHash }), { flag: 'wx' })
        const { data } = await chrome.client.send('Page.captureScreenshot', { format: 'png' }, sid)
        writeFileSync(`out/${name}-${time}s.png`, Buffer.from(data, 'base64'), { flag: 'wx' })
        if (!rows.some(row => row.visible)) throw new Error('No projected label visible at ' + time + 's; rows=' + rows.length)
        console.log(time + 's label snapshot', rows.length, contentHash)
      }
    }
  } catch (error) {
    if (runtime) {
      run.networkFailures = networkFailures
      run.pendingAssets = [...new Set(pendingAssets.values())].slice(0, 40)
      if (page && !expired && !chrome.client.closed) {
        const partial = await Promise.race([page.probe(() => ({
          contextLost: !!window.__pbBenchmarkContextLost,
          loading: !!document.querySelector('[data-testid="scene3d-loading"]')?.getClientRects().length,
          degraded: !!document.querySelector('[data-testid="scene3d-asset-degraded"]')?.getClientRects().length,
          sceneError: document.querySelector('[data-testid="scene3d-error"]')?.innerText?.slice(0, 320) ?? null,
          raf: window.__raf ?? null, canvas: window.__canvasProbe?.frames ?? null,
        })).catch(() => null), delay(1500).then(() => null)])
        if (partial) {
          const { raf, canvas, ...stage } = partial
          run.stageAtFailure = stage
          if (raf && !run.raf) run.raf = raf
          if (canvas && !run.canvasProbe) run.canvasProbe = { frames: canvas }
          if (stage.contextLost) throw stopped('context-lost', error.message)
        }
      }
    }
    if (expired) throw stopped('deadline', 'Benchmark exceeded the wall-clock watchdog')
    if (runtime && error.message.startsWith('timeout waiting for')) throw stopped('deadline', error.message)
    throw error
  } finally {
    clearTimeout(watchdog)
    await chrome.close()
    if (sampler) {
      writeFileSync(samplerStop, '', { flag: 'wx' })
      const end = setTimeout(() => sampler.kill(), 10000)
      try {
        const error = await samplerDone
        if (error) run.memorySamplerError = error
      } finally {
        clearTimeout(end)
        unlinkSync(samplerStop)
      }
    }
    if (runtime && run.captureMode === 'score' && Number.isFinite(run.raf?.timeOrigin) && Number.isFinite(run.raf.start)) {
      const timedStart = run.raf.timeOrigin + run.raf.start
      run.scoreStartedAt = new Date(timedStart).toISOString()
      run.scoreEndedAt = Number.isFinite(run.raf.wallDurationMs) ? new Date(timedStart + run.raf.wallDurationMs).toISOString() : null
    }
  }
}
