import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { preview } from 'vite'
import { findChrome, launchChromeForCdp } from './browser-chrome.mjs'
import { Page } from './browser-page.mjs'

const apk = '/download/android/fixture.apk'
let delayStartupAsset
let releaseStartupAsset
const server = await preview({
  configFile: false, preview: { host: '127.0.0.1', port: 0, open: false },
  plugins: [{
    name: 'download-fixture',
    configurePreviewServer(host) {
      host.middlewares.use(async (req, res, next) => {
        if (req.url === delayStartupAsset) await new Promise(resolve => { releaseStartupAsset = resolve })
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
    const withoutHasOwn = path === '/download/android'
    if (withoutHasOwn) {
      await send('Page.addScriptToEvaluateOnNewDocument', { source: 'delete Object.hasOwn' })
    }
    await send('Page.navigate', { url: new URL(path, server.resolvedUrls.local[0]).href })
    if (withoutHasOwn) {
      assert.equal(await page.evaluate('typeof Object.hasOwn'), 'undefined')
      await page.waitForValue("!document.querySelector('#app-startup') && !document.querySelector('#app[inert]')", Boolean)
      console.log('Built startup without Object.hasOwn OK')
    }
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

  const screenshots = resolve('../tmp/section-heroes')
  await mkdir(screenshots, { recursive: true })
  async function screenshot(sessionId, name) {
    const shot = await browser.client.send('Page.captureScreenshot', { format: 'webp', quality: 84 }, sessionId)
    await writeFile(resolve(screenshots, name + '.webp'), Buffer.from(shot.data, 'base64'))
  }

  const build = await readFile('dist/index.html', 'utf8')
  const initialAssets = [
    ['entry', build.match(/<script type="module"[^>]+src="([^"]+)"/)?.[1]],
    ['stylesheet', build.match(/<link rel="stylesheet"[^>]+href="([^"]+)"/)?.[1]],
  ]
  const previewOrigin = server.resolvedUrls.local[0]
  for (const [type, asset] of initialAssets) {
    assert.ok(asset, 'built HTML needs a startup ' + type)
    const { sessionId, targetId } = await browser.openPage()
    const page = new Page(browser.client, sessionId)
    const send = (method, params = {}) => browser.client.send(method, params, sessionId)
    try {
      await page.enable()
      await page.emulate({ width: 1366, height: 900 })
      await send('Network.enable')
      await send('Network.setBlockedURLs', { urls: ['*' + asset] })
      await send('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('wotb-lang', 'en')" })
      const url = new URL('/download/android?startup=fixture#retry', previewOrigin).href
      await send('Page.navigate', { url })
      await page.waitForValue("document.querySelector('#app-startup [role=status]')?.textContent", text => text?.includes('could not start'))
      assert.ok(await page.evaluate("document.querySelector('#app[inert]') !== null"))
      if (type === 'stylesheet') {
        await page.waitForValue("!!document.querySelector('.android-page')", Boolean)
        assert.ok(await page.evaluate("!document.querySelector('#app-startup button').hidden"))
      }
      await screenshot(sessionId, 'startup-' + type)
      await send('Network.setBlockedURLs', { urls: [] })
      await page.tapSelector('#app-startup button')
      await page.waitForValue("!document.querySelector('#app-startup') && !!document.querySelector('.android-page')", Boolean)
      assert.equal(await page.evaluate('location.href'), url)
      console.log('Built startup ' + type + ' failure and reload OK')
    } finally { await browser.client.send('Target.closeTarget', { targetId }) }
  }


  {
    const { sessionId, targetId } = await browser.openPage()
    const page = new Page(browser.client, sessionId)
    const send = (method, params = {}) => browser.client.send(method, params, sessionId)
    delayStartupAsset = initialAssets[0][1]
    try {
      await page.enable()
      await page.emulate({ width: 390, height: 844, touch: true, deviceScaleFactor: 1 })
      await send('Network.enable')
      await send('Network.setCacheDisabled', { cacheDisabled: true })
      await send('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('wotb-lang', 'en')" })
      await send('Page.navigate', { url: new URL('/download/android?slow=fixture', previewOrigin).href })
      await page.waitForValue("document.querySelector('#app-startup [role=status]')?.textContent",
        text => text?.includes('taking longer'), { timeout: 24000 })
      await screenshot(sessionId, 'startup-slow')
      assert.ok(releaseStartupAsset)
      releaseStartupAsset()
      await page.waitForValue("!document.querySelector('#app-startup') && !!document.querySelector('.android-page')", Boolean)
      await page.evaluate("window.dispatchEvent(new CustomEvent('wotb:bootstrap', { detail: 'failed' }))")
      assert.ok(await page.evaluate("!document.querySelector('#app-startup') && !document.querySelector('#app[inert]')"))
      console.log('Slow built startup recovers and ignores late startup signals')
    } finally {
      delayStartupAsset = undefined
      releaseStartupAsset?.()
      await browser.client.send('Target.closeTarget', { targetId })
    }
  }

  for (const locale of ['zh', 'en']) {
    for (const width of [1366, 390]) {
      const { sessionId, targetId } = await browser.openPage()
      const page = new Page(browser.client, sessionId)
      const send = (method, params = {}) => browser.client.send(method, params, sessionId)
      try {
        await page.enable()
        await page.emulate({ width, height: width === 390 ? 844 : 900, touch: width === 390 })
        await send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('wotb-lang', ${JSON.stringify(locale)})` })
        await send('Page.navigate', { url: new URL('/download/android/', previewOrigin).href })
        await page.waitForValue("!!document.querySelector('[data-testid=android-download-link]')", Boolean)
        await page.evaluate('document.fonts.ready')
        const layout = await page.probe(() => {
          const heading = document.querySelector('.android-page h1')
          const link = document.querySelector('[data-testid=android-download-link]')
          return {
            title: heading.textContent, lines: Math.round(heading.getBoundingClientRect().height / parseFloat(getComputedStyle(heading).lineHeight)),
            visible: link.getBoundingClientRect().bottom <= innerHeight,
            noOverflow: document.documentElement.scrollWidth <= innerWidth && heading.scrollWidth <= heading.clientWidth + 1,
            steps: document.querySelectorAll('.install-steps li').length,
            target: link.pathname,
          }
        })
        assert.ok(layout.visible && layout.noOverflow, JSON.stringify(layout))
        if (locale === 'en') {
          assert.equal(layout.title, 'WoTBTools for Android')
          assert.ok(layout.lines <= 2, JSON.stringify(layout))
        }
        assert.equal(layout.steps, 3)
        assert.equal(layout.target, apk)
        await screenshot(sessionId, `android-${locale}-${width}`)
      } finally { await browser.client.send('Target.closeTarget', { targetId }) }
    }
  }
  {
    const enLocaleAsset = (await readdir('dist/assets')).find(name => /^locale-en-[A-Za-z0-9_-]+\.json$/.test(name))
    assert.ok(enLocaleAsset, 'built dist/assets needs a hashed locale-en JSON asset')
    const { sessionId, targetId } = await browser.openPage()
    const page = new Page(browser.client, sessionId)
    const send = (method, params = {}) => browser.client.send(method, params, sessionId)
    try {
      await page.enable()
      await page.emulate({ width: 1366, height: 900 })
      await send('Network.enable')
      await send('Network.setBlockedURLs', { urls: ['https://*', '*/assets/' + enLocaleAsset] })
      await send('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('wotb-lang', 'zh')" })
      await send('Page.navigate', { url: new URL('/download/android/', previewOrigin).href })
      await page.waitForValue("!!document.querySelector('[data-testid=android-download-link]')", Boolean)
      assert.equal(await page.evaluate('document.documentElement.lang'), 'zh-CN')
      await page.tapSelector('[data-testid=nav-more]')
      await page.waitForValue("!!document.querySelector('[data-testid=more-panel-language]')", Boolean)
      await page.tapSelector('[data-testid=more-panel-language] [data-value=en]')
      await page.waitForValue("!!document.querySelector('[data-testid=more-language-error]')", Boolean)
      assert.equal(await page.evaluate('document.documentElement.lang'), 'zh-CN')
      assert.equal(await page.evaluate("localStorage.getItem('wotb-lang')"), 'zh')
      await send('Network.setBlockedURLs', { urls: ['https://*'] })
      await page.tapSelector('[data-testid=more-language-retry]')
      await page.waitForValue("document.documentElement.lang === 'en' && !document.querySelector('[data-testid=more-language-error]')", Boolean)
      assert.equal(await page.evaluate("localStorage.getItem('wotb-lang')"), 'en')
      assert.equal(await page.evaluate("document.querySelector('.android-page h1')?.textContent"), 'WoTBTools for Android')
      console.log('Built locale switch failure and retry OK')
    } finally { await browser.client.send('Target.closeTarget', { targetId }) }
  }
} finally {
  await browser?.close()
  server.httpServer.close()
}
