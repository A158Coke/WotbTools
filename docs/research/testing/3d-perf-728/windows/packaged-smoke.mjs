import { basename, resolve } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { Page, fixturePath, root } from '../scratch/lib.mjs'
import { openBenchmarkRuntime, sha256, verifyCandidateHost } from '../scratch/runtime-capture.mjs'

// 连接候选程序独占的已有窗口。保持 WebView 的真实应用协议和页面安全配置。
const { values } = parseArgs({ options: {
  ...Object.fromEntries(['runtime', 'cdp-port-file', 'root-pid', 'host-sha256', 'out'].map(key => [key, { type: 'string' }])),
  anonymous: { type: 'boolean' },
} })
const origin = { electron: 'wotbtools://app', tauri: 'https://tauri.localhost' }[values.runtime]
if (!origin || !values.out) throw new Error('Select --runtime=electron|tauri and a new --out file')
const file = fixturePath('random-battle-example')
const agent = JSON.parse(readFileSync(resolve(root, 'deploy/agent/source.json'), 'utf8'))
const evidence = { runtime: values.runtime, origin, replaySha256: sha256(readFileSync(file)), tests: {}, startedAt: new Date().toISOString() }
writeFileSync(values.out, JSON.stringify({ ...evidence, status: 'interrupted' }), { flag: 'wx' })
let host
try {
  host = await openBenchmarkRuntime(values.runtime, values['cdp-port-file'], origin)
  evidence.host = await verifyCandidateHost(host.client, Number(values['root-pid']), values['host-sha256'])
  const { sessionId } = await host.openPage()
  const page = new Page(host.client, sessionId)
  const send = (method, params = {}) => host.client.send(method, params, sessionId)
  await page.enable()
  await page.goto(origin + '/?view=replay' + (values.anonymous ? '' : '&ws-auth=1'))
  if (values.anonymous) {
    const fixtureAuthPresent = await page.evaluate('typeof window.__wsAuth !== "undefined"')
    if (fixtureAuthPresent) throw new Error('Research authentication fixture loaded in the anonymous preview')
    evidence.tests.noResearchAuthFixture = true
  }
  await page.waitFor(() => !!document.querySelector('[data-testid=select-files-input]'), { label: 'replay file input' })
  const actual = new URL(await page.evaluate('location.href'))
  const expected = new URL(origin)
  if (actual.protocol !== expected.protocol || actual.host !== expected.host || actual.username || actual.password) throw new Error('Unexpected application origin')
  const { root: document } = await send('DOM.getDocument')
  const { nodeId } = await send('DOM.querySelector', { nodeId: document.nodeId, selector: '[data-testid=select-files-input]' })
  await send('DOM.setFileInputFiles', { nodeId, files: [file] })
  await page.waitFor(() => !!window.document.querySelector('[data-testid=collection-trigger]:not(:disabled)'), { timeout: 60000, label: 'collection available' })
  await page.evaluate('document.querySelector("[data-testid=collection-trigger]").click()')
  const row = await page.waitForValue('[...document.querySelectorAll("[data-testid=collection-row]")].map(el => ({ name: el.title, status: el.dataset.status }))',
    rows => rows.length === 1 && rows[0].status !== 'loading', { timeout: 60000, label: 'replay parsing result' })
  if (row[0].status !== 'ready' || row[0].name !== basename(file)) throw new Error('Selected replay failed parsing')
  evidence.tests.replayReady = true
  const resources = await page.probe(async () => {
    const doc = await fetch('/')
    const missing = await fetch('/assets/nonexistent-smoke-module.js')
    const gl = window.document.createElement('canvas').getContext('webgl2')
    return { secureContext: isSecureContext, webGL2: !!gl, rendererNode: typeof window.require,
      androidBridge: typeof window.WotbNative, missingStatus: missing.status, csp: doc.headers.get('Content-Security-Policy') }
  })
  evidence.tests.resources = resources
  if (!resources.secureContext || !resources.webGL2 || resources.missingStatus !== 404 ||
      resources.rendererNode !== 'undefined' || resources.androidBridge !== 'undefined' || !resources.csp?.includes("object-src 'none'")) {
    throw new Error('Packaged origin, WebGL2, resource or sandbox check failed')
  }
  evidence.tests.wasmCommit = await page.evaluate('fetch(' + JSON.stringify('/wasm/' + agent.ref + '/fingerprint.json') + ').then(r=>r.json()).then(r=>r.upstream_commit)')
  if (evidence.tests.wasmCommit !== agent.ref) throw new Error('Unexpected packaged WASM fingerprint')
  await page.goto(origin + '/sponsor')
  await page.waitFor(() => window.document.querySelector('#app')?.childElementCount > 0 && !window.document.querySelector('.app-loader'), { label: 'SPA deep link' })
  evidence.tests.spaRoute = true
  evidence.versions = await host.client.send('Browser.getVersion')
  evidence.status = 'passed'
} catch (error) {
  evidence.status = 'failed'
  evidence.error = error.message
  process.exitCode = 1
} finally {
  if (host) await host.close()
  writeFileSync(values.out, JSON.stringify(evidence, null, 2) + '\n')
  console.log(evidence.status, evidence.error ?? values.out)
}
