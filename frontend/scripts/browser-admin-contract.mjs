import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { layoutMatrix, lastHofActions, historyAndBreakpoint } from './browser-list-scroll.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { ADMIN_NAV } from '../src/app/navigation.js'
import { findChrome, launchChromeForCdp } from './browser-chrome.mjs'
import { Page } from './browser-page.mjs'
import { MOBILE_VIEWPORTS } from './browser-shell-overlays.mjs'
import { measureTouchTargets, measureViewportSafety } from './browser-occlusion.mjs'
import { auditAdminNames } from './browser-admin-accessibility.mjs'
import { startFixtureServer } from './browser-fixtures/fixture-server.mjs'
import { createAdminDirectory } from './browser-fixtures/admin-directory.mjs'
import { createBattleDataFixture } from './browser-fixtures/battle-data.mjs'
import { createHofAdminFixture } from './browser-fixtures/hof-admin-fixture.mjs'
import { createTournamentFixture } from './browser-fixtures/tournament-admin.mjs'

const views = {
  'admin-users': '[data-testid=admin-row-open]',
  'admin-battle-data': '[data-testid=battle-row-open]',
  'admin-ai-review-feedback': '[data-testid=feedback-row-open]',
  'admin-site-feedback': '[data-testid=feedback-row-open]',
  'hof-admin': '.hof-admin-tabs',
  'tournament-points-config': '.tournament-config [data-testid=event-compact]',
  'tournament-points-admin': '[data-testid=tournament-admin-more]',
  'creators-config': '[data-testid=creator-new-category]',
}
assert.deepEqual(Object.keys(views).sort(), ADMIN_NAV.map(item => item.view).sort())
const site = ['admin-users', 'admin-battle-data', 'admin-ai-review-feedback', 'admin-site-feedback', 'hof-admin']
const actors = [
  { name: 'anonymous', claims: [], allowed: [], authenticated: false },
  { name: 'member', claims: [], allowed: [] },
  { name: 'site', claims: ['wotbtools-admin'], allowed: site },
  { name: 'hof', claims: ['HoF-admin'], allowed: ['hof-admin'] },
  { name: 'tournament', claims: ['tournament-admin'], allowed: ['tournament-points-config', 'tournament-points-admin'] },
  { name: 'content', claims: ['content-admin'], allowed: ['creators-config'] },
  { name: 'combined', claims: ['wotbtools-admin', 'tournament-admin', 'content-admin'], allowed: Object.keys(views) },
]
const seasons = ['spring', 'summer', 'autumn', 'winter']
const sizes = [
  ...MOBILE_VIEWPORTS.map((size, i) => ({ ...size, profile: seasons[i % seasons.length], touch: true })),
  { id: 'tablet', width: 900, height: 900, profile: 'autumn', touch: true },
  { id: 'desktop', width: 1280, height: 850, profile: 'summer', touch: false },
]
const renderingSizes = [sizes.find(size => size.width === 390), sizes.at(-1)]
const renderingCases = renderingSizes.flatMap(size => seasons.map(profile => ({ ...size, profile, key: 'render-' + size.width + '-' + profile })))
const only = process.argv.slice(2)
const scenarioNames = ['probe-scrollport', 'list-matrix', 'list-end', 'list-history', 'list-public', 'backdrop-desktop', 'backdrop-mobile', ...actors.map(a => 'role-' + a.name), ...sizes.map(s => 'layout-' + s.id), ...seasons.map(p => 'theme-' + p), ...renderingCases.map(c => c.key)]
for (const prefix of only) assert.ok(scenarioNames.some(name => name.startsWith(prefix)), 'Unknown scenario prefix: ' + prefix)
const output = fileURLToPath(new URL('../../tmp/admin-contract/', import.meta.url))
const git = args => execFileSync('git', args, { cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8' }).trim()
const revision = { head: git(['rev-parse', 'HEAD']), dirty: Boolean(git(['status', '--porcelain', '--', 'frontend'])) }
const directory = createAdminDirectory(90)
const hofFixture = createHofAdminFixture()
let delayDirectory = false
const domains = [
  [/^\/api\/admin\/battle-data\//, createBattleDataFixture().middleware],
  [/^\/api\/admin\/hof(?:\/|$)/, hofFixture.middleware],
  [/^\/api\/(?:admin\/)?tournaments(?:\/|$)/, createTournamentFixture().middleware],
  [/^\/api\/admin\/(?:users|ai-review-feedback|site-feedback)(?:\/|$)/, directory.middleware],
]
const { server, origin } = await startFixtureServer({ async middleware(req, res, next) {
  const url = new URL(req.url, 'http://fixture')
  const path = url.pathname
  if (!path.startsWith('/api/')) return next()
  const json = (body, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
  if (!['GET', 'HEAD'].includes(req.method)) return json({ error: 'Read-only fixture' }, 405)
  if (path === '/api/admin/recommendations/metadata') {
    return json({ type: url.searchParams.get('type'), categories: [], levels: [], imageUploadsAvailable: false })
  }
  if (path === '/api/recommendations') return json([])
  if (path === '/api/admin/users' && delayDirectory) {
    delayDirectory = false
    await delay(1300)
  }
  const handler = domains.find(([match]) => match.test(path))?.[1]
  if (handler) return handler(req, res, next)
  if (path.startsWith('/api/admin/')) return json({ error: 'Unmatched admin fixture' }, 404)
  return next()
} })
const chrome = await launchChromeForCdp(findChrome())
const errors = []
await mkdir(output, { recursive: true })
const selected = key => !only.length || only.some(prefix => key.startsWith(prefix))
const themeReference = new Map()
let fixtureBooted = false

async function scenario(key, size, run) {
  if (!selected(key)) return
  const { sessionId, targetId } = await chrome.openPage()
  const page = new Page(chrome.client, sessionId)
  const rows = []
  try {
    await page.enable()
    await page.emulate({ ...size, deviceScaleFactor: 1 })
    const profile = size.profile ?? 'summer'
    await chrome.client.send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'localStorage.setItem("wotb-lang","en");localStorage.setItem("wotb-ui-profile",' + JSON.stringify(profile) + ')',
    }, sessionId)
    await run(page, rows)
  } catch (error) {
    const state = await page.probe(() => ({
      route: location.search, mode: document.querySelector('main [data-scroll-mode]')?.dataset.scrollMode,
      scope: [...document.querySelectorAll('main [data-scroll-id]')].filter(el => el.getClientRects().length)
        .map(el => ({ id: el.dataset.scrollId, overflow: getComputedStyle(el).overflowY,
          range: [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight], position: [el.scrollLeft, el.scrollTop] })),
    })).catch(() => null)
    rows.push({ errors: [error.stack ?? error.message], state, consoleErrors: page.consoleErrors })
  }
  finally { await chrome.client.send('Target.closeTarget', { targetId }) }
  const failures = rows.flatMap(row => (row.errors ?? []).map(message => (row.view ?? key) + ': ' + message))
  await writeFile(resolve(output, key + '.json'), JSON.stringify({ key, revision, size, locale: 'en', pointer: size.touch ? 'coarse' : 'fine', rows }, null, 2))
  if (failures.length) errors.push(key)
  console.log(key, 'rows', rows.length, 'failures', failures.length, failures.slice(0, 3))
}
async function visit(page, view, actor) {
  const params = new URLSearchParams({ view, 'ws-auth': actor.authenticated === false ? '0' : '1', 'ws-roles': actor.claims.join(',') })
  await page.client.send('Page.navigate', { url: origin + '/?' + params }, page.sessionId)
  await page.waitForValue('location.search===' + JSON.stringify('?' + params) + ' && window.__wsAuth?.initialized.value && !!document.querySelector("#main")', Boolean,
    { timeout: fixtureBooted ? 45_000 : 240_000, label: view + ' AppShell and authentication ready' })
  fixtureBooted = true
}
async function waitElement(page, selector) {
  return page.waitForValue('!!document.querySelector(' + JSON.stringify(selector) + ')', Boolean, { label: selector, timeout: 12000 })
}
async function roleMatrix(actor, page, rows) {
  const requests = []
  await chrome.client.send('Network.enable', {}, page.sessionId)
  chrome.client.on('Network.requestWillBeSent', ({ request }, session) => {
    if (session !== page.sessionId) return
    const url = new URL(request.url)
    if (url.pathname.startsWith('/api/admin/')) requests.push({ method: request.method, path: url.pathname, query: Object.fromEntries(url.searchParams) })
  })
  for (const view of Object.keys(views)) {
    requests.length = 0
    await visit(page, view, actor)
    const gate = actor.authenticated === false ? '[data-testid=capability-auth-gate],.hof-admin-login' : '[data-testid=admin-required],.hof-admin-denied'
    const allowed = actor.allowed.includes(view)
    await waitElement(page, views[view] + ',' + gate)
    const canReadCounts = actor.allowed.includes('hof-admin')
    if (canReadCounts) await page.waitForValue('document.querySelector("[data-testid=hof-pending-badge]")?.textContent', text => /^\d+\+?$/.test(text?.trim()))
    const actual = await page.callWith((owner, gate) => ({
      allowed: !!document.querySelector(owner), gated: !!document.querySelector(gate), actualRoles: [...window.__wsAuth.tokenParsed.value.realm_access.roles],
    }), views[view], gate)
    const wrong = actual.allowed !== allowed || actual.gated === allowed || actor.claims.join(',') !== actual.actualRoles.join(',')
    const errors = wrong ? ['direct route access state disagrees with the expected role'] : []
    const background = requests.filter(({ method, path, query }) => method === 'GET' && /^\/api\/admin\/hof\/(hundred|mark3)\/submissions$/.test(path)
      && Object.keys(query).length === 3 && query.status === 'PENDING' && query.page === '1' && query.size === '1')
    if (background.length !== (canReadCounts ? 2 : 0) || new Set(background.map(read => read.path)).size !== background.length) errors.push('unexpected background count reads')
    if (!allowed && requests.length !== background.length) errors.push('protected request from a denied view')
    if (requests.some(({ method }) => !['GET', 'HEAD'].includes(method))) errors.push('unexpected write on navigation')
    rows.push({ view, expected: allowed, ...actual, requests: [...requests], errors })
  }
  for (const size of [sizes.at(-1), sizes[0]]) {
    await page.emulate({ ...size, deviceScaleFactor: 1 })
    await visit(page, 'more', actor)
    await waitElement(page, '[data-testid=more-page]')
    if (size.touch) await page.openNavDrawer()
    if (actor.allowed.includes('creators-config')) await waitElement(page, '[data-testid=nav-creators-config]')
    const items = await page.evaluate('Array.from(document.querySelectorAll("[aria-labelledby=sidebar-admin-title] a"), a => a.dataset.testid.slice(4))')
    rows.push({ nav: size.touch ? 'drawer' : 'sidebar', items, errors: items.join(',') === actor.allowed.join(',') ? [] : ['unexpected admin navigation ' + items.join(',')] })
    if (size.touch) await page.closeNavDrawer()
  }
}
async function selectTournament(page, view, touch) {
  const selector = '[data-testid=event-compact] input'
  await page.waitForValue('document.querySelector(' + JSON.stringify(selector) + ')?.disabled', disabled => disabled === false)
  await page.tapSelector(selector, touch)
  await waitElement(page, '[role=option][data-value="1"]')
  await page.tapSelector('[role=option][data-value="1"]', touch)
  await waitElement(page, view.endsWith('config') ? '[data-testid=rule-1-1]' : '[data-testid=tournament-day-actions]')
}
function inspectHero() {
  const main = document.querySelector('#main')
  const hero = main.querySelector('.showcase-hero')
  const visible = node => node.getClientRects().length > 0
  const controls = [...main.querySelectorAll('button,input:not([type=hidden]),select,textarea,a[href]')].filter(visible)
  const swatch = document.createElement('span')
  swatch.style.backgroundColor = 'var(--color-accent)'
  main.append(swatch)
  const accent = getComputedStyle(swatch).backgroundColor
  swatch.remove()
  const primary = controls.filter(node => node.matches('.app-button.is-primary,.btn-primary') || getComputedStyle(node).backgroundColor === accent).map(node => ({
    label: node.textContent.trim() || node.getAttribute('aria-label'), role: node.getAttribute('role'),
    selected: node.matches('.active,.is-active,[aria-pressed=true],[aria-checked=true],[aria-selected=true]'),
    disabled: node.matches(':disabled'), fill: getComputedStyle(node).backgroundColor,
  }))
  return {
    profile: document.documentElement.dataset.uiProfile,
    headings: [...main.querySelectorAll('h1,h2')].filter(visible).map(node => node.textContent.trim()),
    h1Count: [...main.querySelectorAll('h1')].filter(visible).length, compact: hero?.classList.contains('is-compact'),
    heroControls: controls.filter(node => hero?.contains(node)).length,
    primary,
    controlShape: controls.map(node => node.dataset.testid ?? node.getAttribute('role') ?? node.tagName),
    heroTitleFont: getComputedStyle(hero.querySelector('h1')).fontSize,
  }
}
async function themes(profile, page, rows) {
  for (const view of Object.keys(views)) {
    const actor = actors.find(a => a.allowed.includes(view))
    await visit(page, view, actor)
    await waitElement(page, views[view])
    if (view.startsWith('tournament-')) await selectTournament(page, view, false)
    await page.evaluate('document.fonts.ready')
    await page.animationsSettled()
    const state = await page.probe(inspectHero)
    const { controlShape, ...facts } = state
    const shape = JSON.stringify([state.headings, state.heroTitleFont, controlShape])
    const errors = []
    if (state.profile !== profile) errors.push('unexpected active profile')
    if (state.h1Count !== 1 || !state.compact || state.heroControls) errors.push('expected one compact hero title with actions outside the banner')
    if (themeReference.has(view) && themeReference.get(view) !== shape) errors.push('headings, title size or rendered control sequence changed with theme')
    else themeReference.set(view, shape)
    rows.push({ view, actor: actor.name, ...facts, controls: controlShape.length, errors })
  }
}
async function backdrop(size, page, rows) {
  const reduced = size.touch
  await page.client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] }, page.sessionId)
  await page.client.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const decode = HTMLImageElement.prototype.decode
    window.backdropDecodes = {}
    HTMLImageElement.prototype.decode = function () {
      const match = this.src.match(/backdrop-(spring|summer|autumn|winter)-(wide|portrait)/)
      if (!match) return decode.call(this)
      return decode.call(this).then(() => new Promise(resolve => { window.backdropDecodes[match[1]] = resolve }))
    }` }, page.sessionId)
  await visit(page, 'more', actors[1])
  await waitElement(page, '[data-testid=theme-winter]')
  const ready = "document.querySelector('.app-backdrop').classList.contains('is-ready')"
  const waitDecode = theme => page.waitForValue('typeof window.backdropDecodes[' + JSON.stringify(theme) + ']', type => type === 'function', { timeout: 5000, label: theme + ' backdrop decode' })
  const release = theme => page.callWith(name => window.backdropDecodes[name](), theme)
  const hidden = async () => {
    assert.equal(await page.evaluate(ready), false, 'background must wait for the current decode')
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.app-backdrop')).opacity"), '0')
  }
  await waitDecode(size.profile)
  await hidden()
  await page.tapSelector('[data-testid=theme-winter]', size.touch)
  await waitDecode('winter')
  await release(size.profile)
  await hidden()
  await release('winter')
  await page.waitForValue(ready, Boolean)
  const style = await page.probe(() => {
    const s = getComputedStyle(document.querySelector('.app-backdrop'))
    return { opacity: s.opacity, duration: parseFloat(s.transitionDuration), property: s.transitionProperty, image: s.backgroundImage }
  })
  assert.ok(style.image.includes('backdrop-winter-' + (size.touch ? 'portrait' : 'wide')))
  assert.equal(style.duration === 0, reduced)
  if (reduced) assert.equal(style.opacity, '1')
  else assert.equal(style.property, 'opacity')
  rows.push({ theme: 'winter', reduced, duration: style.duration, errors: [] })
}

function inspectRendering() {
  const hero = document.querySelector('.showcase-hero')
  const main = document.querySelector('#main')
  const probe = document.createElement('span')
  probe.style.font = 'var(--type-display-hero)'
  main.append(probe)
  const displayLimit = parseFloat(getComputedStyle(probe).fontSize)
  probe.remove()
  const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT)
  const typeErrors = new Set()
  let textNodes = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement
    if (!node.textContent.trim() || parent.closest('style,script,svg,.visually-hidden,.sr-only')) continue
    if (!parent.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    if (!range.getBoundingClientRect().width) continue
    textNodes++
    const px = parseFloat(getComputedStyle(parent).fontSize)
    if (px < 12 || (px > displayLimit && !hero.contains(parent))) {
      typeErrors.add(`${px}px on ${parent.tagName.toLowerCase()}: ${node.textContent.trim().slice(0, 40)}`)
    }
  }
  const fields = [...document.querySelectorAll('#main input:not([type]), #main input:is([type=text],[type=search],[type=number]), #main textarea')]
    .filter(el => !el.disabled && !el.readOnly && el.getClientRects().length)
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', '12345')
  const blockedPaste = fields.filter(el => !el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData })))
    .map(el => el.id || el.name || el.tagName)
  return {
    reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    profile: document.documentElement.dataset.uiProfile,
    heroMotion: [...window.heroMotion, ...hero.getAnimations({ subtree: true }).map(a => a.constructor.name)],
    fonts: [...document.fonts].map(face => face.family),
    fields: fields.length, blockedPaste, textNodes, typeErrors: [...typeErrors],
  }
}

async function rendering(size, page, rows) {
  const fontRequests = []
  await page.client.send('Network.enable', {}, page.sessionId)
  page.client.on('Network.requestWillBeSent', (event, session) => {
    if (session === page.sessionId && event.type === 'Font') fontRequests.push(event.request.url)
  })
  await page.client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, page.sessionId)
  await page.client.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.heroMotion = []
    for (const type of ['animationstart', 'transitionrun']) {
      document.addEventListener(type, event => {
        if (event.target.closest?.('.showcase-hero')) window.heroMotion.push(event.animationName || event.propertyName)
      }, true)
    }` }, page.sessionId)
  for (const [view, selector] of Object.entries(views)) {
    fontRequests.length = 0
    const actor = actors.find(a => a.allowed.includes(view))
    await visit(page, view, actor)
    await waitElement(page, selector)
    await waitElement(page, '.app-backdrop.is-ready')
    await page.evaluate('document.fonts.ready')
    await page.animationsSettled()
    const state = await page.probe(inspectRendering)
    const errors = []
    if (!state.reduced || state.profile !== size.profile) errors.push('unexpected motion preference or theme')
    if (state.heroMotion.length) errors.push('hero moved with reduced motion')
    if (fontRequests.length || state.fonts.length) errors.push('downloadable fonts present')
    if (state.blockedPaste.length) errors.push('paste canceled')
    if (!state.textNodes) errors.push('no rendered text measured in main')
    errors.push(...state.typeErrors)
    rows.push({ view, ...state, fontRequests: [...fontRequests], errors })
    if (size.profile === 'summer' || size.profile === 'winter') {
      const shot = await page.client.send('Page.captureScreenshot', { format: 'webp', quality: 82 }, page.sessionId)
      await writeFile(resolve(output, size.key + '-' + view + '.webp'), Buffer.from(shot.data, 'base64'))
    }
  }
  if (!rows.some(row => row.fields > 0)) throw new Error('no editable fields tested')
}

async function layout(size, page, rows) {
  const insets = { top: 0, right: 0, bottom: 0, left: 0, ...size.insets }
  await chrome.client.send('Emulation.setSafeAreaInsetsOverride', { insets }, page.sessionId)
  const scopeByView = {
    'admin-users': 'admin-users:list', 'admin-site-feedback': 'admin-site-feedback:list',
    'admin-ai-review-feedback': 'admin-ai-feedback:list', 'hof-admin': 'hof-admin:records',
  }
  for (const view of Object.keys(views)) {
    const actor = actors.find(a => a.allowed.includes(view))
    const problems = new Set()
    let steps = 0, checked = 0, mainChecked = 0
    try {
      await visit(page, view, actor)
      await waitElement(page, views[view])
      await page.waitForValue('document.querySelector(' + JSON.stringify(views[view]) + ')?.getBoundingClientRect().width', n => n > 0)
      if (view.startsWith('tournament-')) await selectTournament(page, view, size.touch)
      const desktop = size.width >= 768 && size.height >= 700
      const expectedScope = scopeByView[view]
      let selector = '#app > .app-main'
      if (desktop && expectedScope) {
        selector = '[data-scroll-id="' + expectedScope + '"]'
        // 首行到达后，ResizeObserver 仍要测量工具栏、分页和滚动条，再提交最终布局。
        await page.waitForValue(`(() => {
          const body = document.querySelector(${JSON.stringify(selector)})
          const root = body?.closest('[data-scroll-mode]')
          if (!root) return null
          return { mode: root.dataset.scrollMode, main: root.parentElement.clientHeight,
            body: body.clientHeight, header: body.querySelector('thead')?.offsetHeight,
            row: body.querySelector('tbody tr')?.offsetHeight }
        })()`, state => state?.mode === 'pane', { label: 'fixed layout for ' + expectedScope })
      }
      const scrollPort = desktop ? 'document.querySelector(' + JSON.stringify(selector) + ')' : 'document.scrollingElement'
      if (desktop) {
        const overflow = await page.evaluate('getComputedStyle(' + scrollPort + ').overflowY')
        if (!['auto', 'scroll'].includes(overflow)) problems.add('owner cannot be scrolled by the user: ' + selector + ' ' + overflow)
      }
      await page.evaluate('(' + scrollPort + ').scrollTo(0, 0)')
      const reached = new Set(), deferred = new Map()
      await page.animationsSettled()
      const state = await page.probe(() => {
        const marker = document.createElement('div')
        marker.style.cssText = 'position:fixed;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)'
        document.body.append(marker)
        const style = getComputedStyle(marker)
        const cssInsets = { top: parseFloat(style.paddingTop), right: parseFloat(style.paddingRight), bottom: parseFloat(style.paddingBottom), left: parseFloat(style.paddingLeft) }
        marker.remove()
        return { profile: document.documentElement.dataset.uiProfile, drawer: !!document.querySelector('[data-testid=nav-menu]'), width: document.documentElement.scrollWidth, cssInsets }
      })
      if (Object.keys(insets).some(edge => state.cssInsets[edge] !== insets[edge])) problems.add('CSS environment insets differ from the requested fixture')
      if (state.profile !== size.profile) problems.add('expected profile ' + size.profile + ', got ' + state.profile)
      if (Boolean(size.insets) !== state.drawer) problems.add('unexpected shell navigation topology')
      if (state.width > size.width + 1) problems.add('document overflow ' + state.width + ' > ' + size.width)
      if (size.touch) {
        const targets = await measureTouchTargets(page, { root: '#main' })
        if (!targets.scanned) problems.add('no touch targets measured inside main')
        for (const failure of targets.failures) problems.add(failure)
        state.touchTargets = targets.scanned
      }
      if (view === 'admin-battle-data' && size.width < 768) {
        await waitElement(page, '.spawn-cell .spawn-bar')
        const barsFit = await page.probe(() => [...document.querySelectorAll('.spawn-cell .spawn-bar')].every(bar => {
          const cell = bar.closest('td').getBoundingClientRect(), rect = bar.getBoundingClientRect()
          return rect.width > 0 && rect.left >= cell.left - 1 && rect.right <= cell.right + 1
        }))
        if (!barsFit) problems.add('spawn bar extends beyond its mobile card cell')
      }
      for (let done = false; !done && steps < 120; steps++) {
        await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        await page.animationsSettled()
        const probe = await measureViewportSafety(page, { insets, chrome: ['[data-testid=app-top-bar]'] })
        for (const error of probe.failures) problems.add(error)
        for (const id of probe.reached) reached.add(id)
        for (const item of probe.deferred) deferred.set(item.id, item.name)
        checked += probe.checked
        mainChecked += probe.mainChecked
        done = await page.evaluate(`(() => {
          const root = ${scrollPort}
          const old = root.scrollTop
          root.scrollBy(0, Math.max(1, Math.round(root.clientHeight * 0.5)))
          return old === root.scrollTop
        })()`)
        if (!done && steps === 119) problems.add('scan did not reach the end')
      }
      for (const [id, label] of deferred) if (!reached.has(id)) problems.add(label + ' remained completely covered by a sticky heading')
      if (desktop && expectedScope) {
        const finalMode = await page.evaluate(`(${scrollPort}).closest('[data-scroll-mode]')?.dataset.scrollMode`)
        if (finalMode !== 'pane') problems.add('layout changed to ' + finalMode + ' while scanning ' + expectedScope)
      }
      if (!mainChecked) problems.add('no controls sampled inside main')
      if ([390, 900, 1280].includes(size.width)) {
        state.accessibility = await auditAdminNames(page, view, views[view], size)
        for (const sample of state.accessibility) for (const error of sample.errors) problems.add(error)
      }
      rows.push({ view, actor: actor.name, ...state, steps, checked, mainChecked, errors: [...problems] })
    } catch (error) { rows.push({ view, actor: actor.name, errors: [error.message] }) }
  }
}
try {
  await scenario('probe-scrollport', sizes[0], async (page, rows) => {
    await page.evaluate(`document.body.innerHTML = '<div id="port" style="width:180px;height:60px;overflow:auto"><div style="height:100px"></div><button data-testid="nested-button" style="width:100px;height:40px">Fixture</button></div><div id="cover" style="height:160px;background:white"></div>'`)
    await page.evaluate("document.querySelector('#port').style.position = 'fixed'")
    const check = () => measureViewportSafety(page, { insets: {} })
    let probe = await check()
    assert.equal(probe.checked, 0, 'button outside its scrollport is not visible yet')
    assert.deepEqual(probe.failures, [])
    await page.evaluate('document.querySelector("#port").scrollTop=100')
    probe = await check()
    assert.equal(probe.checked, 1, 'scrolling the same button into view enables hit testing')
    assert.deepEqual(probe.failures, [])
    await page.evaluate('document.querySelector("#cover").style.cssText="position:fixed;inset:0;background:white;z-index:1"')
    probe = await check()
    assert.equal(probe.checked, 0, 'occluded controls cannot count as reachable')
    assert.ok(probe.failures.some(message => message.includes('nested-button')), 'real overlay remains a failure')
    await page.callWith(html => { document.body.innerHTML = html },
      '<style>*{box-sizing:border-box}body{margin:0}table{border-spacing:0}td,th{padding:0}th{height:44px;background:white;position:sticky;top:0;z-index:2}button{width:120px;height:60px}</style>'
      + '<div id="port" style="height:120px;overflow:auto"><table><thead><tr><th>Header</th></tr></thead><tbody><tr><td><button>Action</button></td></tr><tr><td style="height:230px"></td></tr></tbody></table></div>')
    await page.evaluate('document.querySelector("#port").scrollTop = 40')
    probe = await check()
    assert.equal(probe.checked, 1, 'partially occluded by its own sticky heading')
    assert.deepEqual(probe.failures, [])
    await page.probe(() => {
      const rect = document.querySelector('button').getBoundingClientRect()
      const cover = document.createElement('div')
      cover.id = 'late-blocker'
      Object.assign(cover.style, { position: 'fixed', left: '0', width: '150px', height: '5px',
        top: (rect.top + rect.height * 0.75 - 2) + 'px', zIndex: '10', background: 'red' })
      document.body.append(cover)
    })
    probe = await check()
    assert.ok(probe.failures.some(message => message.includes('covered by div')), 'later overlay after first legal sticky point must fail')
    await page.evaluate("document.querySelector('#late-blocker').remove();document.querySelector('th').style.height = '90px';document.querySelector('#port').scrollTop = 86")
    probe = await check()
    assert.equal(probe.checked, 0)
    assert.equal(probe.deferred.length, 1, 'all points behind a header must be retested')
    await page.evaluate("document.querySelector('#port').scrollTop = 0; document.querySelector('th').style.height = '44px'")
    assert.ok((await check()).reached.includes(probe.deferred[0].id))
    await page.probe(() => {
      const foreign = document.createElement('table')
      foreign.style.cssText = 'position:fixed;top:44px;left:0;z-index:9;width:160px'
      foreign.innerHTML = '<thead><tr><th>Other table</th></tr></thead>'
      document.body.append(foreign)
    })
    assert.ok((await check()).failures.some(message => message.includes('covered by th')), 'another sticky table is an obstruction')
    await page.evaluate('document.elementFromPoint = () => null')
    assert.ok((await check()).failures.some(message => /null at .*viewport=.*scrollport=/.test(message)), 'null hit has diagnostic context')
    rows.push({ errors: [] })
  })
  const criticalSize = { width: 768, height: 700, profile: 'winter', touch: false }
  const admin = actors.find(actor => actor.name === 'site')
  await scenario('list-matrix', criticalSize, async (page, rows) => {
    await visit(page, 'admin-users', admin)
    await waitElement(page, views['admin-users'])
    await layoutMatrix(page, rows, async (p, name) => {
      const shot = await p.client.send('Page.captureScreenshot', { format: 'webp', quality: 82 }, p.sessionId)
      await writeFile(resolve(output, 'list-matrix-' + name + '-' + criticalSize.profile + '.webp'), Buffer.from(shot.data, 'base64'))
    })
  })
  await scenario('list-public', criticalSize, async (page, rows) => {
    const { publicListScroll } = await import('./browser-public-list-scroll.mjs')
    await publicListScroll(page, origin, rows)
  })
  await scenario('list-end', criticalSize, async (page, rows) => {
    hofFixture.reset(30, 30)
    try {
      await visit(page, 'hof-admin', admin)
      await lastHofActions(page, rows, hofFixture)
    } finally { hofFixture.reset() }
  })
  await scenario('list-history', { ...criticalSize, width: 900, height: 740 }, async (page, rows) => {
    await visit(page, 'admin-users', admin)
    await waitElement(page, views['admin-users'])
    try { await historyAndBreakpoint(page, rows, directory, () => { delayDirectory = true }) }
    finally { delayDirectory = false }
  })
  for (const size of [{ ...sizes.at(-1), profile: 'summer' }, { ...renderingSizes[0], profile: 'spring' }]) {
    await scenario(size.touch ? 'backdrop-mobile' : 'backdrop-desktop', size, (page, rows) => backdrop(size, page, rows))
  }
  for (const actor of actors) await scenario('role-' + actor.name, sizes.at(-1), (page, rows) => roleMatrix(actor, page, rows))
  for (const size of sizes) await scenario('layout-' + size.id, size, (page, rows) => layout(size, page, rows))
  for (const profile of seasons) await scenario('theme-' + profile, { ...sizes.at(-1), profile }, (page, rows) => themes(profile, page, rows))
  for (const size of renderingCases) await scenario(size.key, size, (page, rows) => rendering(size, page, rows))
} finally {
  await chrome.close()
  await server.close()
}
if (errors.length) process.exitCode = 1
