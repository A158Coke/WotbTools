import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { findChrome, launchChromeForCdp } from './browser-chrome.mjs'
import { Page } from './browser-page.mjs'
import { sampleRenderedStage } from '../../docs/research/testing/3d-perf-728/scratch/capture-policy.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { origin: { type: 'string' }, out: { type: 'string' }, rounds: { type: 'string', default: '2' },
    deadline: { type: 'string', default: '150000' }, 'keep-network': { type: 'boolean', default: false } },
})
const rounds = Number(values.rounds)
const deadline = Number(values.deadline)
const keepNetwork = values['keep-network']
if (!values.origin || !values.out || !positionals.length || !Number.isSafeInteger(rounds) || rounds < 1 ||
    !Number.isSafeInteger(deadline) || deadline < 1) {
  throw new Error('Usage: node scripts/browser-replay-batch-lifecycle.mjs --origin URL --out NEW_DIR [--rounds 2] [--deadline 150000] [--keep-network] file.wotbreplay ...')
}
const files = positionals.map(f => resolve(f))
const names = files.map(f => basename(f))
if (new Set(names).size !== names.length) throw new Error('Use distinct replay filenames so collection rows can be identified')
const inputs = await Promise.all(files.map(async (f, index) => {
  const bytes = await readFile(f)
  return { inputIndex: index, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
}))
if (new Set(inputs.map(f => f.sha256)).size !== inputs.length) throw new Error('Duplicate replay content')
const dir = resolve(values.out)
await mkdir(dirname(dir), { recursive: true })
await mkdir(dir) // Never overwrite an earlier run.
const json = (name, value) => writeFile(join(dir, name), JSON.stringify(value, null, 2) + '\n')
async function bounded(action) {
  let timer
  try {
    return await Promise.race([action, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('External CDP deadline')), deadline)
    })])
  } finally { clearTimeout(timer) }
}

const chrome = await launchChromeForCdp(findChrome(), { gpu: true })
const rows = []
let snapshot = null
const networkErrors = []
function captureStatus() {
  const start = document.querySelector('[data-test="replay3d-start"]')
  if (start?.getClientRects().length) start.click()
  // Keep the same sampling path on both builds, including a baseline predating loadSnapshot().
  const s = window.__pbPerf?.snapshot()
  const events = s?.events.filter(e => e.sessionId === s.sessionId) ?? []
  const ready = events.find(e => e.stage === 'firstReadyFrameSubmittedMs')
  const visible = selector => !!document.querySelector(selector)?.getClientRects().length
  return { timeOrigin: performance.timeOrigin, observedAt: performance.now(), selectedAt: window.__batchSelectedAt ?? null,
    submittedAt: ready?.at ?? null, sessionId: s?.sessionId, identity: s?.identity, load: s?.load,
    firstFrameMs: ready?.durationMs ?? null, events, resources: s?.resources, droppedEvents: s?.droppedEvents,
    error: visible('[data-testid="scene3d-error"]') ? document.querySelector('[data-testid="scene3d-error"]').innerText.slice(0, 300) : null,
    degraded: visible('[data-testid="scene3d-asset-degraded"]'), heapUsed: performance.memory?.usedJSHeapSize ?? null }
}

try {
  const { sessionId } = await chrome.openPage()
  const page = new Page(chrome.client, sessionId)
  const send = (method, params = {}) => chrome.client.send(method, params, sessionId)
  const browser = await chrome.client.send('Browser.getVersion')
  const gpu = (await chrome.client.send('SystemInfo.getInfo')).gpu.devices
  await json('manifest.json', { browser: browser.product, gpu, cache: 'new browser profile, default HTTP cache',
    viewport: [1280, 720], dpr: 1, quality: 'ultra', rounds, deadline, keepNetwork, inputs, headless: true,
    origin: new URL(values.origin).origin })
  await page.enable()
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `document.addEventListener('click', event => {
    if (event.target.closest?.('[data-testid="viewer-mode-3d"],[data-testid="battle-picker-option"]'))
      window.__batchSelectedAt = performance.now()
  }, true)` })
  await send('Network.enable')
  const chunks = new Map()
  const chunkHashes = {}
  const digestTasks = new Set()
  let networkTracking = true
  const note = item => {
    networkErrors.push(item)
    if (networkErrors.length > 100) networkErrors.shift()
  }
  const onLoadingFailed = (e, id) => {
    if (!networkTracking || id !== sessionId) return
    note({ type: e.type, error: e.errorText, cancelled: !!e.canceled })
  }
  const onResponseReceived = (e, id) => {
    if (!networkTracking || id !== sessionId) return
    const path = new URL(e.response.url).pathname
    if (e.response.status >= 400) note({ path, status: e.response.status })
    if (e.type === 'Script' && (/\/assets\/[^/]+\.js$/.test(path) ||
        /\/(useReplayWorkspace|sessionLifecycle|vehicleModelAssets|mapWorldLoader)\.ts$/.test(path))) chunks.set(e.requestId, path)
  }
  const onLoadingFinished = (e, id) => {
    if (!networkTracking || id !== sessionId) return
    const path = chunks.get(e.requestId)
    if (!path) return
    chunks.delete(e.requestId)
    const task = send('Network.getResponseBody', { requestId: e.requestId }).then(({ body, base64Encoded }) => {
      chunkHashes[path] = createHash('sha256').update(body, base64Encoded ? 'base64' : 'utf8').digest('hex')
    }).catch(() => { chunkHashes[path] ??= null }).finally(() => digestTasks.delete(task))
    digestTasks.add(task)
  }
  chrome.client.on('Network.loadingFailed', onLoadingFailed)
  chrome.client.on('Network.responseReceived', onResponseReceived)
  chrome.client.on('Network.loadingFinished', onLoadingFinished)
  const detachListener = (method, handler) => {
    const list = chrome.client.listeners?.get(method)
    if (!list) return
    const idx = list.indexOf(handler)
    if (idx >= 0) list.splice(idx, 1)
  }
  async function stopNetworkTracking() {
    if (!networkTracking || keepNetwork) return
    networkTracking = false
    detachListener('Network.loadingFailed', onLoadingFailed)
    detachListener('Network.responseReceived', onResponseReceived)
    detachListener('Network.loadingFinished', onLoadingFinished)
    await bounded(Promise.all([...digestTasks]))
    chunks.clear()
    digestTasks.clear()
    await send('Network.disable').catch(() => {})
  }
  await page.emulate({ width: 1280, height: 720, deviceScaleFactor: 1, touch: false })
  const url = new URL(values.origin)
  for (const [k, v] of Object.entries({ view: 'replay', 'ws-auth': '1', perf: '1', q: 'ultra' })) url.searchParams.set(k, v)
  await bounded(send('Page.navigate', { url: url.href }))
  const tap = sel => page.tapSelector(sel, false)
  await bounded(page.waitFor(() => !!document.querySelector('[data-testid="select-files-input"]'), { timeout: deadline }))
  const { root } = await send('DOM.getDocument')
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-testid="select-files-input"]' })
  await bounded(send('DOM.setFileInputFiles', { nodeId, files }))
  await bounded(page.waitFor(() => !!document.querySelector('[data-testid="data-toolbar"]'), { timeout: deadline }))
  await bounded(tap('[data-testid="collection-trigger"]'))
  const collection = await bounded(page.waitForValue(
    `[...document.querySelectorAll('[data-testid="collection-row"]')].map(el => ({name: el.title, status: el.dataset.status}))`,
    items => items.length === inputs.length && items.every(item => item.status !== 'loading'), { timeout: deadline, label: 'batch collection' },
  ))
  for (const input of inputs) {
    const index = collection.findIndex(row => row.name === names[input.inputIndex])
    if (index < 0 || collection[index].status !== 'ready') throw new Error('Input ' + input.inputIndex + ' unavailable in batch: ' + (collection[index]?.status ?? 'missing'))
    input.sourceId = 'r' + index
  }
  await json('source-map.json', inputs)
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await bounded(tap('[data-testid="ws-tab"][data-cap="replay"]'))
  await bounded(page.waitFor(() => !!document.querySelector('[data-testid="viewer-mode-3d"]')))
  if (files.length > 1) {
    await bounded(tap('[data-testid="replay-battle-picker"]'))
    await bounded(tap('[data-testid="battle-picker-option"][data-value="' + inputs[0].sourceId + '"]'))
  }
  let previousIndex = null
  let previousSession = null
  const pageOrigin = await bounded(page.evaluate('performance.timeOrigin'))
  for (let round = 1; round <= rounds; round++) {
    for (const direction of ['forward', 'reverse']) {
      const indices = inputs.map((_, i) => i)
      if (direction === 'reverse') indices.reverse()
      for (const index of indices) {
        if (previousIndex === index) continue // An endpoint click on the same File starts no new load.
        snapshot = null
        const target = inputs[index]
        if (previousIndex !== null) await bounded(tap('[data-testid="replay-battle-picker"]'))
        await bounded(tap(previousIndex === null
          ? '[data-testid="viewer-mode-3d"]'
          : '[data-testid="battle-picker-option"][data-value="' + target.sourceId + '"]'))
        let outcome
        try {
          await bounded(page.waitForValue('(' + captureStatus.toString() + ')()', s => {
            snapshot = s
            if (s.timeOrigin !== pageOrigin) return true
            if (s.sessionId == null || (s.sessionId === previousSession && s.identity?.replayDigest === inputs[previousIndex]?.sha256)) return false
            if (s.error) return true
            return s.firstFrameMs != null
          }, { timeout: deadline, label: 'selected replay frame' }))
          if (snapshot.timeOrigin !== pageOrigin) throw new Error('Page reloaded during batch')
          outcome = snapshot.error ? 'failed' : snapshot.identity?.replayDigest !== target.sha256 ? 'identity-mismatch'
            : snapshot.identity?.quality !== 'ultra' ? 'quality-mismatch' : snapshot.degraded ? 'degraded' : 'frame-submitted'
          if (outcome === 'frame-submitted') {
            try { snapshot.canvas = await bounded(page.probe(sampleRenderedStage)) }
            catch (error) { outcome = 'canvas-unverified'; snapshot.canvasError = String(error.message).slice(0, 160) }
          }
        } catch (error) {
          outcome = snapshot?.timeOrigin != null && snapshot.timeOrigin !== pageOrigin ? 'reloaded' : 'timeout'
          if (!snapshot) snapshot = { error: String(error.message).slice(0, 160) }
        }
        rows.push({ selectionId: rows.length + 1, round, direction, sourceId: target.sourceId, expectedDigest: target.sha256,
          observedMs: snapshot.observedAt != null && snapshot.selectedAt != null ? snapshot.observedAt - snapshot.selectedAt : null,
          selectionToFrameMs: snapshot.submittedAt != null && snapshot.selectedAt != null ? snapshot.submittedAt - snapshot.selectedAt : null,
          outcome, ...snapshot })
        previousSession = snapshot.sessionId ?? previousSession
        previousIndex = index
        if (rows.length === 1) await stopNetworkTracking()
        await json('per-load.json', rows)
        await json('scripts.json', chunkHashes)
        const fields = ['selectionId', 'round', 'direction', 'sourceId', 'expectedDigest', 'sessionId',
          'outcome', 'firstFrameMs', 'selectionToFrameMs', 'observedMs', 'heapUsed', 'droppedEvents',
          'geometries', 'textures', 'canvasColors', 'heavyEntries', 'scenePending', 'canonicalPending', 'issueCount']
        await writeFile(join(dir, 'per-load.csv'), [fields.join(','), ...rows.map(row => {
          const values = { ...row, ...row.resources, ...row.load?.workspace, issueCount: row.load?.issueCount, canvasColors: row.canvas?.colors }
          return fields.map(field => values[field] ?? '').join(',')
        })].join('\n') + '\n')
        await json('failures.json', { networkErrors, console: page.consoleErrors.slice(-10).map(s => s.slice(0, 400)) })
        console.log(round, direction, target.sourceId, outcome)
        if (outcome !== 'frame-submitted') process.exitCode = 1
        if (outcome === 'reloaded') throw new Error('Page reloaded during batch')
        if (outcome === 'timeout' && !snapshot.observedAt) throw new Error('Browser stopped responding')
      }
    }
  }
  await bounded(Promise.all([...digestTasks]))
  await json('scripts.json', chunkHashes)
} catch (error) {
  await json('run-error.json', { error: String(error.message).slice(0, 600), lastSample: snapshot, networkErrors })
  throw error
} finally {
  await chrome.close()
}
