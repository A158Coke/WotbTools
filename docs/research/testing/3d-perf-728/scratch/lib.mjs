import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Page } from '../../../../../frontend/scripts/browser-page.mjs'
export { Page, delay } from '../../../../../frontend/scripts/browser-page.mjs'
export { findChrome, launchChromeForCdp } from '../../../../../frontend/scripts/browser-chrome.mjs'
export const root = fileURLToPath(new URL('../../../../../', import.meta.url))
export function fixturePath(fixture) {
  return resolve(root, fixture === 'example' ? 'common/assets/onboarding/replay-2.wotbreplay' : `common/fixtures/replays/${fixture}.wotbreplay`)
}
export const ORIGIN = process.env.ORIGIN || 'http://127.0.0.1:5190'
export async function openReplay3d(chrome, { fixture = 'random-battle-example', query = '', perf = true, desktopBenchmark = false, activateWindow = true, observeNetwork, beforeViewer, allowAutoStart = false, width = Number(process.env.VW||1280), height = Number(process.env.VH||720), dpr = Number(process.env.VDPR||1) } = {}) {
  const { sessionId } = await chrome.openPage()
  const page = new Page(chrome.client, sessionId)
  await page.enable()
  if (desktopBenchmark && activateWindow) await chrome.client.send('Page.bringToFront', {}, sessionId)
  if (observeNetwork) await observeNetwork(sessionId)
  await page.emulate({ width, height, deviceScaleFactor: dpr, touch: false })
  await chrome.client.send('Page.addScriptToEvaluateOnNewDocument', { source: 'performance.setResourceTimingBufferSize(4000)' }, sessionId)
  // Read-only audit of the bytes the page actually received. FileDrop clears input.value
  // after change, so the File object must be hashed from that event, not later.
  await chrome.client.send('Page.addScriptToEvaluateOnNewDocument', { source: "window.__pbInputAudit = { name: null, size: 0, sha256: null }\ndocument.addEventListener('change', event => {\n  const input = event.target\n  if (!input || input.getAttribute('data-testid') !== 'select-files-input') return\n  const file = input.files && input.files[0]\n  if (!file) return\n  window.__pbInputAudit.name = file.name\n  window.__pbInputAudit.size = file.size\n  file.arrayBuffer().then(buffer => crypto.subtle.digest('SHA-256', buffer)).then(digest => {\n    window.__pbInputAudit.sha256 = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')\n  }, () => { window.__pbInputAudit.error = 'read-failed' })\n}, true)" }, sessionId)
  await page.goto(`${ORIGIN}/?view=replay&ws-auth=1${perf ? '&perf' : ''}${query}`)
  await page.waitFor(() => !!document.querySelector('[data-testid="select-files-input"]'), { label: 'input' })
  const { root: r } = await chrome.client.send('DOM.getDocument', {}, sessionId)
  const { nodeId } = await chrome.client.send('DOM.querySelector', { nodeId: r.nodeId, selector: '[data-testid="select-files-input"]' }, sessionId)
  if (desktopBenchmark) {
    const expected = new URL(ORIGIN)
    const current = new URL(await page.evaluate('location.href'))
    if (current.protocol !== expected.protocol || current.host !== expected.host || current.username || current.password) {
      throw new Error('Refusing to open the replay in a redirected page')
    }
  }
  await chrome.client.send('DOM.setFileInputFiles', { nodeId, files: [fixturePath(fixture)] }, sessionId)
  await page.waitFor(() => !!document.querySelector('[data-testid="data-toolbar"]'), { timeout: 90000, label: 'parsed' })
  // 2026-11-20 起 2D/3D/事件流合并为「回放」能力，3D 是回放面板内的 viewer-mode 开关。
  await page.waitFor(() => !!document.querySelector('[data-testid="ws-tab"][data-cap="replay"]'), { timeout: 90000, label: 'replay tab' }).catch(async e => { console.log(await ids(page), await page.evaluate('document.body.innerText.slice(0,500)')); throw e })
  await page.evaluate(`document.querySelector('[data-testid="ws-tab"][data-cap="replay"]').click()`)
  await page.waitFor(() => !!document.querySelector('[data-testid="viewer-mode-3d"]'), { timeout: 30000, label: '3d mode' })
  if (beforeViewer) await beforeViewer(page)
  await page.evaluate(`document.querySelector('[data-testid="viewer-mode-3d"]').click()`)
  const ready = allowAutoStart ? '[data-test="replay3d-start"],[data-testid="scene3d-loading"],[data-testid="replay3d-stage"] canvas' : '[data-test="replay3d-start"]'
  await page.waitForValue(`!!document.querySelector(${JSON.stringify(ready)})`, Boolean, { timeout: 30000, label: '3D scene start' })
  return page
}
export const ids = (page) => page.evaluate(`Array.from(document.querySelectorAll('[data-testid],[data-test]')).map(e=>(e.dataset.testid||e.dataset.test)).filter((v,i,a)=>a.indexOf(v)===i).join(' ')`)
