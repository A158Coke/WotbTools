import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { findChrome, launchChromeForCdp } from '../../frontend/scripts/browser-chrome.mjs'
import { Page } from '../../frontend/scripts/browser-page.mjs'
import { stageSecurity } from './build-security-manifest.mjs'
import policy from './bundle-policy.cjs'
import protocol from './protocol.cjs'

// Exercise Chromium's parser with the actual header. Only the HTTP fixture appends
// a script after integrity verification. Missing startup assets exercise retry UI.
const dist = resolve(import.meta.dirname, '../../frontend/dist')
const app = mkdtempSync(join(tmpdir(), 'windows-csp-'))
const server = createServer()
let browser
try {
  const ui = join(app, 'ui')
  mkdirSync(ui)
  for (const file of [...policy.pages, 'version.json']) copyFileSync(join(dist, file), join(ui, file))
  writeFileSync(join(app, 'package.json'), '{"windowsLogin":true}')
  stageSecurity(dist, app, 'windows-login', process.env.BUILD_COMMIT)
  const bundle = policy.loadBundle(app, 'windows-login')
  const response = await protocol.serveBundle(bundle, new Request('wotbtools://app/'), assert.fail)
  assert.equal(response.status, 200)
  const html = await response.text() + '<script>window.unapproved=true</script>'
  server.on('request', (req, res) => {
    if (req.url !== '/') return res.writeHead(404).end()
    res.writeHead(200, Object.fromEntries(response.headers)).end(html)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  browser = await launchChromeForCdp(findChrome(), { retryStartupTimeout: true })
  const { sessionId } = await browser.openPage()
  const page = new Page(browser.client, sessionId)
  await page.enable()
  const url = 'http://127.0.0.1:' + server.address().port + '/'
  await browser.client.send('Page.navigate', { url }, sessionId)
  await page.waitFor(() => document.readyState === 'complete' && !!document.querySelector('#app-startup button:not([hidden])'))
  assert.equal(await page.evaluate('document.documentElement.dataset.sidebar'), 'expanded')
  assert.equal(await page.evaluate('document.documentElement.dataset.theme'), 'dark')
  assert.equal(await page.evaluate('window.unapproved === undefined'), true)
  console.log('Chromium applied Windows theme, sidebar and startup failure UI and blocked the injected inline script')
} finally {
  await browser?.close()
  server.close()
  rmSync(app, { recursive: true, force: true })
}
