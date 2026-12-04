import assert from 'node:assert/strict'
import { preview } from 'vite'
import { findChrome, launchChromeForCdp } from './browser-chrome.mjs'
import { Page } from './browser-page.mjs'

const apk = '/download/android/fixture.apk'
const server = await preview({
  configFile: false, preview: { host: '127.0.0.1', port: 0, open: false },
  plugins: [{
    name: 'download-fixture',
    configurePreviewServer(host) {
      host.middlewares.use((req, res, next) => {
        if (req.url !== '/download/android/version.json' && !req.url.startsWith('/api/')) return next()
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ latestVersionName: '1.2.3', apkUrl: apk, apkSizeBytes: 1024, items: [] }))
      })
    },
  }],
})
let browser
try {
  browser = await launchChromeForCdp(findChrome(), { retryStartupTimeout: true })
  for (const [path, width] of [['/download/android', 390], ['/download/windows', 1280], ['/download', 390]]) {
    const { sessionId, targetId } = await browser.openPage()
    const page = new Page(browser.client, sessionId)
    const send = (method, params = {}) => browser.client.send(method, params, sessionId)
    await page.enable()
    await send('Network.enable')
    await send('Network.setBlockedURLs', { urls: ['https://*'] })
    await send('Emulation.setDeviceMetricsOverride', { width, height: 840, deviceScaleFactor: 1, mobile: width < 500 })
    await send('Page.navigate', { url: new URL(path, server.resolvedUrls.local[0]).href })
    for (const windows of [path.endsWith('windows'), !path.endsWith('windows')]) {
      const current = windows ? '/download/windows' : '/download/android'
      await page.waitForValue(`({
        path: location.pathname,
        current: document.querySelector('.platforms [aria-current=page]')?.pathname,
        apk: document.querySelector('[data-testid=android-download-link]')?.pathname,
        windows: !!document.querySelector('.windows-download p'),
      })`, state => state.current === current && (windows ? state.windows && !state.apk : state.apk === apk))
      assert.ok(await page.probe(() => document.documentElement.scrollWidth <= innerWidth))
      await page.probe(() => document.querySelector('.platforms a:not([aria-current=page])').click())
    }
    console.log('Download routes OK', path, width)
    await browser.client.send('Target.closeTarget', { targetId })
  }
} finally {
  await browser?.close()
  server.httpServer.close()
}
