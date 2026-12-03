import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CdpClient, launchChromeForCdp } from '../../../../../frontend/scripts/browser-chrome.mjs'

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
export async function fileDigest(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
// 在受测页面加载前安装，预热结束即撤销。只记真正发回首条消息的 Worker 入口，不读消息数据。
export function beginWorkerAudit() {
  const NativeWorker = window.Worker
  const workers = []
  const wrap = new Proxy(NativeWorker, { construct(target, args, newTarget) {
    const worker = Reflect.construct(target, args, newTarget)
    if (workers.length >= 64) return worker
    const url = new URL(String(args[0]), document.baseURI)
    const item = { url: url.href, replied: false, failed: false }
    const reply = () => { item.replied = true }
    const error = () => { item.failed = true }
    worker.addEventListener('message', reply, { once: true })
    worker.addEventListener('error', error, { once: true })
    workers.push({ item, worker: new WeakRef(worker), reply, error })
    return worker
  } })
  window.Worker = wrap
  window.__pbEndWorkerAudit = () => {
    if (window.Worker === wrap) window.Worker = NativeWorker
    for (const entry of workers) {
      const worker = entry.worker.deref()
      worker?.removeEventListener('message', entry.reply)
      worker?.removeEventListener('error', entry.error)
    }
    delete window.__pbEndWorkerAudit
    return workers.map(entry => entry.item)
  }
}
export function pairingViewport(observed, requested) {
  if (!observed.foreground || observed.window[0] !== requested.width || observed.window[1] !== requested.height ||
      !Number.isFinite(observed.deviceDpr) || Math.abs(observed.deviceDpr - requested.dpr) > 1e-6) {
    throw new Error('Benchmark window is backgrounded or differs from the requested viewport/DPR')
  }
  // 实测 DPR 会带 float32 往返误差；实际 CSS 尺寸和 WebGL drawing buffer 维持精确配对。
  return { ...observed, deviceDpr: requested.dpr }
}
const runtimes = ['edge', 'chrome', 'tauri', 'electron']
const digest = /^[a-f0-9]{64}$/
export function validateRegistration(record) {
  for (const field of ['osBuild', 'cpu', 'gpuInventory', 'driverVersion', 'powerMode', 'cacheCondition', 'adapter', 'adapterEvidenceSource']) {
    const value = record?.[field]
    if (typeof value !== 'string' || !value.trim() || /^(unknown|unavailable)\b/i.test(value.trim())) throw new Error('Missing registered ' + field)
  }
  for (const field of ['ram', 'refreshRate', 'fov', 'replayToleranceSeconds']) {
    if (!Number.isFinite(record[field]) || record[field] <= 0) throw new Error('Register a positive ' + field)
  }
  for (const field of ['contactShadows', 'logDepth']) {
    if (typeof record[field] !== 'boolean') throw new Error('Missing registered ' + field)
  }
  return record
}

export function validatePairingIdentity(identity, mainContext, servedEntry) {
  const canvasRenderer = mainContext?.observedRenderer
  if (typeof canvasRenderer !== 'string' || !canvasRenderer.trim() || mainContext.contextLost !== false ||
      canvasRenderer !== identity?.renderer || /swiftshader|llvmpipe|software|basic render/i.test(canvasRenderer)) {
    throw new Error('Missing matching hardware renderer on the live replay canvas')
  }
  for (const key of ['protocolSha256', 'collectorSha256', 'patchSha256', 'replaySha256', 'wasmSha256', 'assetManifestSha256', 'cameraPathSha256']) {
    if (!digest.test(identity?.[key] ?? '')) throw new Error('Missing pairing identity: ' + key)
  }
  const servedEntrySha256 = servedEntry?.sha256
  if (typeof servedEntrySha256 !== 'string' || !digest.test(servedEntrySha256) ||
      (identity.servedEntrySha256 !== undefined && identity.servedEntrySha256 !== servedEntrySha256)) {
    throw new Error('Missing or mismatched served entry identity')
  }
  if (!/^[a-f0-9]{40}$/.test(identity.sourceSha ?? '') ||
      !/^[a-f0-9]{40}$/.test(identity.wasmCommit ?? '')) throw new Error('Missing pairing source identity')
  if (!Array.isArray(identity.workerHashes) || !identity.workerHashes.length ||
      !identity.workerHashes.every(hash => digest.test(hash))) throw new Error('Missing served worker identity')
  if (!identity.dataset || !identity.renderer || !identity.scenario || !identity.playbackSpeed ||
      !identity.captureMode || !identity.viewport || !identity.camera || !identity.quality ||
      !Number.isFinite(identity.replayStart) || !Number.isFinite(identity.replayEnd) ||
      !(identity.replayEnd > identity.replayStart && identity.seconds > 0 && identity.rate >= 1) ||
      ![0, 1].includes(identity.armorHighlight) || ![0, 1].includes(identity.dynres) ||
      !Array.isArray(identity.hooks) || typeof identity.cpuMetrics !== 'boolean' ||
      (identity.camera === 'follow' && !/^\d+$/.test(String(identity.vehicleEid)))) throw new Error('Incomplete pairing workload')
  for (const field of ['window', 'stage', 'buffer']) {
    if (identity.viewport[field]?.length !== 2 || !identity.viewport[field].every(n => Number.isFinite(n) && n > 0)) {
      throw new Error('Missing observed viewport: ' + field)
    }
  }
  if (!(identity.viewport.deviceDpr > 0) || !identity.viewport.foreground) throw new Error('Invalid viewport/DPR or background window')
  validateRegistration(identity.environment)
  if (identity.environment.replayToleranceSeconds >= identity.replayEnd - identity.replayStart) throw new Error('Replay tolerance must distinguish completed work')
  return { ...identity, servedEntrySha256 }
}

export function candidateSocket(portFileContent) {
  const [port, path] = portFileContent.trim().split(/\r?\n/)
  if (!/^[1-9]\d{0,4}$/.test(port) || +port > 65535 || !/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(path)) {
    throw new Error('Invalid dedicated DevToolsActivePort file')
  }
  return 'ws://127.0.0.1:' + port + path
}

export function candidatePage(targetInfos, origin) {
  const expected = new URL(origin)
  const windows = targetInfos.filter(target => target.type === 'page')
  if (windows.length !== 1) throw new Error('Expected a single dedicated benchmark window')
  const actual = new URL(windows[0].url)
  const local = (expected.protocol === 'http:' && expected.hostname === '127.0.0.1') ||
    (expected.protocol === 'wotbtools:' && expected.host === 'app') ||
    (expected.protocol === 'https:' && expected.host === 'tauri.localhost')
  if (!local || expected.username || expected.password || !['', '/'].includes(expected.pathname) || expected.search || expected.hash ||
      actual.username || actual.password || actual.protocol !== expected.protocol || actual.host !== expected.host) {
    throw new Error('Candidate window differs from the registered local origin')
  }
  return windows[0].targetId
}

// 检查连接的 CDP browser 进程属于指定宿主；进程命令行和用户目录不写入实验记录。
export async function verifyCandidateHost(client, rootPid, expectedHostSha256) {
  const { processInfo } = await client.send('SystemInfo.getProcessInfo')
  const browserPid = processInfo.find(process => process.type === 'browser')?.id
  if (![rootPid, browserPid].every(id => Number.isSafeInteger(id) && id > 0) || !digest.test(expectedHostSha256 ?? '')) {
    throw new Error('Missing registered host PID, executable digest or CDP browser PID')
  }
  const lookup = browserPid === rootPid
    ? `[Diagnostics.Process]::GetProcessById(${rootPid}).MainModule.FileName`
    : `$id = ${browserPid}
    $childTime = [datetime]::MaxValue
    for ($depth = 0; $depth -lt 32 -and $id -gt 0; $depth++) {
      $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -Property ParentProcessId,CreationDate,ExecutablePath
      if (!$p -or $p.CreationDate -gt $childTime) { break }
      if ($id -eq ${rootPid}) {
        $p.ExecutablePath
        exit 0
      }
      $childTime = $p.CreationDate
      $id = $p.ParentProcessId
    }
    exit 1`
  const check = `$ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    ${lookup}`
  let hostSha256
  try {
    const executable = execFileSync(process.env.BENCH_POWERSHELL || 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', check],
      { windowsHide: true, encoding: 'utf8', timeout: 45000, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    if (!executable) throw new Error('Empty executable path')
    hostSha256 = await fileDigest(executable)
  } catch (error) {
    const reason = error.code === 'ETIMEDOUT' ? 'OS query timed out' : 'OS query or file read failed'
    throw new Error(`Could not verify the CDP process tree and registered host executable (${reason})`)
  }
  if (hostSha256 !== expectedHostSha256) throw new Error('CDP process tree differs from the registered host executable')
  return { browserPid, rootPid, hostSha256 }
}

export async function openBenchmarkRuntime(runtime, portFile, origin) {
  if (!runtimes.includes(runtime)) throw new Error('Unknown benchmark runtime: ' + runtime)
  if (process.platform !== 'win32') throw new Error('Desktop benchmark requires Windows')
  if (runtime === 'edge' || runtime === 'chrome') {
    if (portFile) throw new Error('Web baselines must launch a fresh, isolated browser instance')
    const isEdge = runtime === 'edge'
    const relative = isEdge ? 'Microsoft/Edge/Application/msedge.exe' : 'Google/Chrome/Application/chrome.exe'
    const binaries = [process.env[isEdge ? 'EDGE_BIN' : 'CHROME_BIN'],
      ...['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].filter(key => process.env[key]).map(key => join(process.env[key], relative))]
    const binary = binaries.find(path => path && existsSync(path))
    if (!binary) throw new Error('No installed browser for ' + runtime)
    return launchChromeForCdp(binary, { desktopBenchmark: true })
  }
  if (!portFile) throw new Error('Desktop capture requires --cdp-port-file from the dedicated candidate profile')
  const client = await CdpClient.connect(candidateSocket(readFileSync(portFile, 'utf8')))
  try {
    const { targetInfos } = await client.send('Target.getTargets')
    const targetId = candidatePage(targetInfos, origin)
    return {
      client,
      async openPage() {
        const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true })
        return { targetId, sessionId }
      },
      async close() { client.dispose() },
    }
  } catch (error) {
    client.dispose()
    throw error
  }
}
