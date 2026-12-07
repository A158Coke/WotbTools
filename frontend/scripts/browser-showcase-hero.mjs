import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { FIXTURE_TANK_CACHE, FIXTURE_TANK_DATA, FIXTURE_TANK_ID } from './browser-fixtures/fixture-asset-pack.mjs'
import { findChrome, launchChromeForCdp } from './browser-chrome.mjs'
import { Page } from './browser-page.mjs'
import { assertHeroCoverage, heroPages, homeView } from './browser-fixtures/showcase-hero-coverage.mjs'
import { createBattleDataFixture } from './browser-fixtures/battle-data.mjs'
import { createHofAdminFixture } from './browser-fixtures/hof-admin-fixture.mjs'
import { createTournamentFixture } from './browser-fixtures/tournament-admin.mjs'
import { createAdminDirectory } from './browser-fixtures/admin-directory.mjs'
import { startFixtureServer } from './browser-fixtures/fixture-server.mjs'

const PROFILE_INIT_SCRIPTS = {
  spring: "localStorage.setItem('wotb-ui-profile', 'spring'); localStorage.setItem('wotb-lang', 'zh');",
  summer: "localStorage.setItem('wotb-ui-profile', 'summer'); localStorage.setItem('wotb-lang', 'zh');",
  autumn: "localStorage.setItem('wotb-ui-profile', 'autumn'); localStorage.setItem('wotb-lang', 'zh');",
  winter: "localStorage.setItem('wotb-ui-profile', 'winter'); localStorage.setItem('wotb-lang', 'zh');",
}


function relativeLuminance([r, g, b]) {
  const linearize = value => value / 255 <= 0.04045 ? value / (255 * 12.92) : ((value / 255 + 0.055) / 1.055) ** 2.4
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b)
}

function heroProbe() {
  const hero = [...document.querySelectorAll('.showcase-hero')].find(node => node.getClientRects().length)
  const stage = hero?.querySelector('.showcase-hero-photo')
  const svg = stage?.querySelector('svg')
  const image = svg?.querySelector('image')
  if (!image) return null

  const box = hero.getBoundingClientRect()
  const art = stage.getBoundingClientRect()
  const viewport = svg.getBoundingClientRect()
  const copy = hero.querySelector('.showcase-hero-content').getBoundingClientRect()
  const heading = hero.querySelector('h1')
  const title = heading.getBoundingClientRect()
  const matrix = image.getScreenCTM()
  const { x, y, width, height } = svg.viewBox.baseVal
  const corners = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]]
  const clip = {
    left: Math.max(box.left, art.left, viewport.left), right: Math.min(box.right, art.right, viewport.right),
    top: Math.max(box.top, art.top, viewport.top), bottom: Math.min(box.bottom, art.bottom, viewport.bottom),
  }
  const wholeFrame = matrix && corners.every(([px, py]) => {
    const point = new DOMPoint(px, py).matrixTransform(matrix)
    return point.x >= clip.left - 2 && point.x <= clip.right + 2 && point.y >= clip.top - 2 && point.y <= clip.bottom + 2
  })
  const compact = hero.classList.contains('is-compact')
  return {
    section: hero.dataset.section, compact,
    heightMode: hero.dataset.heightMode, height: box.height, width: box.width, windowHeight: innerHeight,
    minHeight: parseFloat(getComputedStyle(hero).minBlockSize),
    textInCopy: title.left >= copy.left - 1 && title.right <= copy.right + 1 && title.top >= box.top && title.bottom <= box.bottom,
    textOverflows: hero.dataset.textLayout !== 'single-line' && heading.scrollWidth > heading.clientWidth + 1,
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1 || box.left < 0 || box.right > innerWidth + 1,
    separate: copy.right <= art.left + 1 || copy.bottom <= art.top + 1,
    cleanImage: !hero.querySelector('.showcase-hero-art') && getComputedStyle(stage).backgroundImage === 'none',
    wholeFrame, artHeight: art.height, artWidth: art.width,
    hasDescription: !!hero.querySelector('.showcase-hero-description'),
    hasStats: !!hero.querySelector('.showcase-hero-stats'),
    hasActions: !!hero.querySelector('.showcase-hero-actions'),
    topInset: box.top - document.querySelector('main').getBoundingClientRect().top,
    gutter: box.left - document.querySelector('main').getBoundingClientRect().left,
  }
}

function assertCover(hero, label, expectedSection) {
  const diagnostic = label + ': ' + JSON.stringify(hero)
  assert.ok(hero, diagnostic)
  assert.equal(hero.section, expectedSection, diagnostic)
  assert.equal(hero.heightMode, 'cover', diagnostic)
  assert.ok(hero.height >= hero.minHeight - 1 && hero.height >= 159 && hero.minHeight <= 480, diagnostic)
  assert.ok(hero.wholeFrame && hero.artHeight >= 159 && hero.artWidth > 0 && hero.cleanImage && hero.separate, diagnostic)
  assert.ok(hero.textInCopy && !hero.horizontalOverflow && !hero.textOverflows, diagnostic)
  if (hero.compact) assert.ok(!hero.hasDescription && !hero.hasStats && !hero.hasActions, diagnostic)
}

async function assertDecodes(page) {
  const result = await page.probe(async () => {
    const node = document.querySelector('.showcase-hero-photo image')
    const img = new Image()
    img.src = node.getAttribute('href')
    await img.decode()
    return {
      expected: [Number(node.getAttribute('width')), Number(node.getAttribute('height'))],
      actual: [img.naturalWidth, img.naturalHeight],
    }
  })
  assert.ok(result.actual.every(size => size > 0))
  assert.deepEqual(result.actual, result.expected)
}

function initialButtonVisible(selector) {
  const button = document.querySelector(selector)
  const rect = button.getBoundingClientRect()
  const main = document.querySelector('.app-main')
  const port = main.getBoundingClientRect()
  if (rect.top < Math.max(0, port.top) || rect.bottom > Math.min(innerHeight, port.bottom)) return false
  const points = [
    [rect.left + rect.width / 2, rect.top + rect.height / 2],
    [rect.left + rect.width / 2, rect.top + 2],
    [rect.left + rect.width / 2, rect.bottom - 2],
  ]
  return points.every(([x, y]) => button.contains(document.elementFromPoint(x, y)))
}

await assertHeroCoverage()

const screenshotDirectory = resolve('../tmp/section-heroes')
await mkdir(screenshotDirectory, { recursive: true })
const directory = createAdminDirectory(36)
const battleFixture = createBattleDataFixture()
const hofFixture = createHofAdminFixture()
const tournamentFixture = createTournamentFixture()
const profileNicknames = ['Atlas', 'North_America_Training_Atlas', 'Atlas'.repeat(24)]
let profileNickname = profileNicknames[0]
const toolActions = {
  'agent-tankopedia': '[data-testid=tank-search]',
  'map-preview': '[data-testid=map-search]',
  replay: '[data-testid=file-uploader-empty] .dropzone-actions',
  'league-broadcasts': '[data-testid=broadcast-toolbar]',
  recommendations: '[data-testid=recommendation-tabs]',
  creators: '[data-testid=creator-category-all]',
  'recommended-videos': '[data-testid=creator-category-all]',
}
let populateTables = false
const hofRows = Array.from({ length: 12 }, (_, index) => ({
  id: index + 1, rank: index + 1, tankId: FIXTURE_TANK_ID, tankName: 'E 100', nickname: 'Fixture_' + (index + 1),
  damageDealt: 7640 - index * 230, battleType: 'RANDOM', mapName: 'faust', version: '11.15',
  battleTime: '2026-01-01T00:00:00Z', createdAt: '2026-01-02T00:00:00Z', replayAvailable: false,
}))
const leagueEvent = { id: 1, version: 1, year: 2026, region: 'CN', season: 'SUMMER', roundCount: 4,
  daysPerRound: 2, dayLabels: ['Day 1', 'Day 2'], configLocked: false }
const leagueStandings = {
  event: leagueEvent,
  days: [{ roundNumber: 1, dayNumber: 1, label: 'Day 1', published: true }],
  rows: Array.from({ length: 12 }, (_, i) => ({ rank: i + 1, clanTag: 'CLAN-' + (i + 1), totalPoints: 24 - i, rounds: [] })),
}
const fixtureData = new Map([
  ['/api/users/profile', { id: 7, keycloakUserId: 'fixture-user', username: 'fixture', displayName: 'Fixture', wotbServer: 'CN', wotbAccountSource: 'MANUAL' }],
  ['/fixture-assets/data/tank_cache.json', FIXTURE_TANK_CACHE],
  ['/fixture-assets/tank/' + FIXTURE_TANK_ID + '.json', FIXTURE_TANK_DATA],
  ['/fixture-assets/index.json', { schema: 1, maps: { 26: { key: 'faust', display: 'Faust' } } }],
])
const { server, origin } = await startFixtureServer({ middleware(req, res, next) {
  const path = req.url.split('?')[0]
  const list = { page: 1, size: 50, totalPages: 1 }
  const data = path === '/api/hof/vehicle-options' ? []
    : path === '/api/hof' ? { ...list, items: hofRows, totalItems: hofRows.length }
    : ['/api/hof/hundred', '/api/hof/mark3'].includes(path)
      ? { ...list, items: [], totalItems: 0, vehicleId: null, vehicleName: '' }
      : path === '/api/tournaments' ? [leagueEvent] : path === '/api/tournaments/1/standings' ? leagueStandings : undefined
  if (populateTables && data) {
    res.setHeader('Content-Type', 'application/json')
    return res.end(JSON.stringify(data))
  }
  if (req.url === '/download/android/version.json') {
    res.setHeader('Content-Type', 'application/json')
    return res.end(JSON.stringify({ latestVersionName: '1.2.3', apkUrl: '/download/android/fixture.apk', apkSizeBytes: 80 * 1024 ** 2 }))
  }
  if (req.url === '/api/users/profile') {
    res.setHeader('Content-Type', 'application/json')
    return res.end(JSON.stringify({ ...fixtureData.get(req.url), displayName: profileNickname }))
  }
  if (fixtureData.has(req.url)) {
    res.setHeader('Content-Type', 'application/json')
    return res.end(JSON.stringify(fixtureData.get(req.url)))
  }
  if (path.startsWith('/api/admin/battle-data/')) return battleFixture.middleware(req, res, next)
  if (path.startsWith('/api/admin/hof/')) return hofFixture.middleware(req, res, next)
  if (/^\/api\/(?:admin\/)?tournaments(?:\/|$)/.test(path)) return tournamentFixture.middleware(req, res, next)
  if (path === '/api/admin/recommendations/metadata') {
    res.setHeader('Content-Type', 'application/json')
    return res.end(JSON.stringify({ type: new URL(req.url, 'http://fixture').searchParams.get('type'), categories: [], levels: [], imageUploadsAvailable: false }))
  }
  if (path === '/api/recommendations/categories') {
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify([
      { id: 1, name: 'Fixture creators', type: 'UP' }, { id: 2, name: 'Fixture videos', type: 'VIDEO' },
    ]))
  }
  if (path === '/api/recommendations') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('[]')
  if (path.startsWith('/api/admin/')) return directory.middleware(req, res, next)
  return next()
} })
let chrome
try {
  chrome = await launchChromeForCdp(findChrome())

  async function openAppPage({ width, height = 900, profile = 'summer', view, path = '/', extraAuth = '', locale = 'zh', readySelector = '[data-testid="showcase-hero"]' }) {
    const { targetId, sessionId } = await chrome.openPage()
    const page = new Page(chrome.client, sessionId)
    await page.enable()
    await page.emulate({ width, height, touch: width < 1200, deviceScaleFactor: 1 })
    const initScript = PROFILE_INIT_SCRIPTS[profile]
    if (!initScript) throw new Error(`unknown UI profile: ${profile}`)
    await chrome.client.send('Page.addScriptToEvaluateOnNewDocument', {
      source: initScript + `localStorage.setItem('wotb-lang',${JSON.stringify(locale)})`,
    }, sessionId)
    const query = view ? 'view=' + view + extraAuth : extraAuth.slice(1)
    await chrome.client.send('Page.navigate', { url: origin + path + (query ? '?' + query : '') }, sessionId)
    await page.waitForValue('document.readyState', value => value === 'complete', { timeout: 90_000, label: 'application modules loaded' })
    await page.waitForValue(`!!document.querySelector(${JSON.stringify(readySelector)})`, Boolean, { timeout: 90_000, label: `${readySelector} on ${view}` })
    return { targetId, page }
  }


  for (const [index, nickname] of profileNicknames.entries()) {
    profileNickname = nickname
    for (const width of [1366, 390]) {
      const view = 'profile'
      const { targetId, page } = await openAppPage({ width, height: width === 390 ? 844 : 900, view, extraAuth: '&ws-auth=1', locale: 'en', readySelector: '.profile-left .info-value' })
      try {
        await page.animationsSettled()
        const { title, identity, lines, clipped, overflow, action } = await page.probe(() => {
          const title = document.querySelector('.profile-hero h1')
          const identity = document.querySelector('.profile-left .info-value')
          const box = title.getBoundingClientRect()
          const profile = document.querySelector('.profile-page').getBoundingClientRect()
          const panels = [...document.querySelectorAll('.profile-card, .profile-hero')]
          const buttons = [...document.querySelectorAll('.profile-hero button, .profile-hero a')]
          return {
            title: title.textContent, identity: identity.textContent,
            lines: Math.round(box.height / parseFloat(getComputedStyle(title).lineHeight)),
            clipped: title.scrollWidth > title.clientWidth,
            overflow: document.documentElement.scrollWidth > innerWidth || identity.scrollWidth > identity.clientWidth + 1
              || panels.some(panel => panel.getBoundingClientRect().right > profile.right + 1),
            action: buttons.length && buttons.every(button => button.getBoundingClientRect().right <= innerWidth),
          }
        })
        assert.equal(title, nickname)
        assert.equal(identity, nickname)
        assert.equal(lines, 1)
        if (width === 1366 && index < 2) assert.equal(clipped, false)
        assert.ok(!overflow && action, 'nickname and actions must stay within the viewport')
        const shot = await chrome.client.send('Page.captureScreenshot', { format: 'webp', quality: 80 }, page.sessionId)
        await writeFile(resolve(screenshotDirectory, `profile-nickname-${index}-${width}.webp`), Buffer.from(shot.data, 'base64'))
      } finally { await chrome.client.send('Target.closeTarget', { targetId }) }
    }
  }
  profileNickname = profileNicknames[0]


  populateTables = true
  for (const [view, selector] of [['hof', '.hof-board-body tbody tr'], ['tournament-points', '.tournament-table tbody tr']]) {
    for (const width of [1366, 390]) {
      const { targetId, page } = await openAppPage({ width, height: width === 390 ? 844 : 900, view, locale: 'en' })
      try {
        const isHof = view === 'hof'
        const visibleResult = isHof && width === 390 ? '[data-testid=hof-podium]' : selector
        await page.waitForValue(`!!document.querySelector(${JSON.stringify(visibleResult)})`, Boolean)
        await page.animationsSettled()
        const observation = await page.callWith(({ isHof, visibleResult }) => {
          const wrap = document.querySelector(isHof ? '.hof-board-body' : '.tournament-table-wrap')
          const target = document.querySelector(isHof ? '[data-testid=hof-podium]' : '.tournament-table tbody .clan')
          const firstResult = document.querySelector(visibleResult)
          const mode = wrap.closest('[data-scroll-mode]').dataset.scrollMode
          if (mode !== 'pane') firstResult.scrollIntoView({ block: 'center', inline: 'nearest' })
          const result = firstResult.getBoundingClientRect()
          const main = document.querySelector('.app-main').getBoundingClientRect()
          const scrollport = mode === 'pane' ? wrap.getBoundingClientRect() : main
          const top = target.getBoundingClientRect().left
          const scrollsHorizontally = wrap.scrollWidth > wrap.clientWidth
          const outerRight = wrap.getBoundingClientRect().right
          if (scrollsHorizontally) wrap.scrollLeft = wrap.scrollWidth
          const moved = target.getBoundingClientRect().left - top
          return {
            mode,
            firstResultVisible: result.top >= Math.max(0, scrollport.top) - 1 && result.bottom <= Math.min(innerHeight, scrollport.bottom) + 1,
            podiumSeparated: isHof && !wrap.contains(target),
            scrollsHorizontally, hint: !!document.querySelector('.tournament-scroll-hint'),
            targetVisibleAfterScroll: target.getBoundingClientRect().left >= wrap.getBoundingClientRect().left - 1
              && target.getBoundingClientRect().right <= outerRight + 1,
            stickyAtStart: Math.abs(target.getBoundingClientRect().left - wrap.getBoundingClientRect().left - wrap.clientLeft) <= 1,
            moved, scrollLeft: wrap.scrollLeft, tabindex: wrap.getAttribute('tabindex'),
          }
        }, { isHof, visibleResult })
        assert.ok(observation.firstResultVisible, JSON.stringify(observation))
        if (isHof) {
          assert.ok(observation.podiumSeparated && Math.abs(observation.moved) <= 1, JSON.stringify(observation))
        } else {
          assert.equal(observation.hint, observation.scrollsHorizontally, JSON.stringify(observation))
          assert.equal(observation.tabindex, '0')
          if (width === 390) assert.ok(observation.scrollLeft > 0 && observation.stickyAtStart && observation.targetVisibleAfterScroll, JSON.stringify(observation))
        }
        if (!isHof && width === 390) {
          await page.evaluate("document.querySelector('.tournament-table tbody').rows[2].scrollIntoView({ block: 'center', inline: 'nearest' })")
          await page.evaluate("document.querySelector('.tournament-table-wrap').scrollLeft = document.querySelector('.tournament-table-wrap').scrollWidth")
        }
        const shot = await chrome.client.send('Page.captureScreenshot', { format: 'webp', quality: 80 }, page.sessionId)
        await writeFile(resolve(screenshotDirectory, `standings-${view}-${width}.webp`), Buffer.from(shot.data, 'base64'))
        console.log('[browser-showcase-hero] populated table', view, width, observation)
      } finally { await chrome.client.send('Target.closeTarget', { targetId }) }
    }
  }

  populateTables = false


  async function screenshot(page, name) {
    const shot = await chrome.client.send('Page.captureScreenshot', { format: 'webp', quality: 80 }, page.sessionId)
    await writeFile(resolve(screenshotDirectory, name + '.webp'), Buffer.from(shot.data, 'base64'))
  }

  async function checkLayoutStates(page, label, desktop) {
    const switchers = {
      'hof-admin': Array.from({ length: 4 }, (_, index) => '.hof-admin-tabs [role=tab]:nth-child(' + (index + 1) + ')'),
      'admin-users': ['.admin-segment button:nth-child(2)', '.admin-segment button:nth-child(1)'],
      'creators-config': ['[data-testid=recommendation-type-VIDEO]', '[data-testid=recommendation-type-UP]'],
    }
    async function checkHeight(state) {
      await page.animationsSettled()
      const hero = await page.probe(heroProbe)
      assertCover(hero, label + ' ' + state, 'admin')
      // A main scrollbar can change the cover's available width across tabs.
      assert.ok(Math.abs(hero.height - desktop.height) <= 2 + Math.abs(hero.minHeight - desktop.minHeight),
        label + ' cover height must only change with available width: ' + JSON.stringify({ desktop, hero }))
    }
    for (const selector of switchers[label] ?? []) {
      await page.tapSelector(selector, false)
      const active = await page.callWith(sel => {
        const button = document.querySelector(sel)
        return button.matches('[aria-selected=true], [aria-pressed=true], .is-active')
      }, selector)
      assert.ok(active, selector + ' must be active')
      await checkHeight(selector)
    }
    if (label === 'tournament-points-config') {
      const chooser = '[data-testid=event-compact] input'
      for (const key of ['1', 'GLOBAL']) {
        await page.waitForValue('document.querySelector(' + JSON.stringify(chooser) + ')?.disabled', value => value === false)
        await page.tapSelector(chooser, false)
        await page.tapSelector('[role=option][data-value="' + key + '"]', false)
        const season = 'document.querySelector("[data-testid=config-season]")?.tagName'
        await page.waitForValue(season, value => value === (key === 'GLOBAL' ? 'STRONG' : 'SELECT'))
        await checkHeight(key)
      }
    }
  }

  const fixtureAuth = {
    member: '&ws-auth=1',
    admin: '&ws-auth=1&ws-roles=wotbtools-admin,content-admin,tournament-admin',
  }
  for (const entry of heroPages) {
    const cases = [...entry.views.map(view => ({ view })), ...(entry.paths ?? []).map(path => ({ path }))]
    for (const [index, target] of cases.entries()) {
      const label = target.view ?? target.path
      const { targetId, page } = await openAppPage({
        width: 1440, profile: 'winter', ...target, readySelector: entry.ready,
        extraAuth: (fixtureAuth[entry.auth] ?? '') + '&assets=' + encodeURIComponent(origin + '/fixture-assets'),
      })
      try {
        await page.waitForValue("document.querySelector('.showcase-hero')?.dataset.section", value => value === entry.section)
        await page.evaluate('document.fonts.ready')
        await page.animationsSettled()
        const desktop = await page.probe(heroProbe)
        assertCover(desktop, label, entry.section)
        await assertDecodes(page)
        if (label === 'map-preview') assert.ok(desktop.topInset >= 16 && desktop.gutter >= 16, 'map maintains work area gutters')
        if (label === 'agent-tankopedia') await page.waitForValue("!!document.querySelector('[data-testid=tankopedia-count]')", Boolean)
        if (label in toolActions) {
          const selector = toolActions[label]
          await page.waitForValue('!!document.querySelector(' + JSON.stringify(selector) + ')', Boolean)
          const inside = await page.callWith(sel => {
            const action = document.querySelector(sel).getBoundingClientRect()
            const main = document.querySelector('.app-main').getBoundingClientRect()
            return action.top >= Math.max(0, main.top) && action.bottom <= Math.min(innerHeight, main.bottom)
          }, selector)
          assert.ok(inside, label + ' primary action is outside the initial scrollport')
        }
        const name = label.replaceAll('&', '-')
        if (entry.screenshot && index === 0) await screenshot(page, name)
        if (entry.ultrawide || label === 'replay') {
          await page.emulate({ width: 1920, height: 540, touch: false, deviceScaleFactor: 1 })
          await page.animationsSettled()
          const short = await page.probe(heroProbe)
          assertCover(short, label + ' short-window', entry.section)
          if (entry.ultrawide) assert.ok(short.width / short.height >= 4.65, label + ' did not reach an ultrawide Hero ratio')
          await screenshot(page, name + '-short')
        }
        await page.emulate({ width: 390, height: 844, touch: true, deviceScaleFactor: 1 })
        await page.animationsSettled()
        const mobile = await page.probe(heroProbe)
        assertCover(mobile, label + ' mobile', entry.section)
        if (entry.screenshot && index === 0) await screenshot(page, name + '-390')
        if (label === 'league-broadcasts') {
          await page.probe(() => {
            const title = document.querySelector('.showcase-hero-title')
            title.textContent = (title.textContent + ' ').repeat(24)
          })
          const expanded = await page.probe(heroProbe)
          assertCover(expanded, label + ' multilingual title', entry.section)
          assert.ok(expanded.height > mobile.height + 48, 'long titles must grow the banner')
        }
        if (['hof-admin', 'admin-users', 'creators-config', 'tournament-points-config'].includes(label)) {
          await page.emulate({ width: 1440, height: 900, touch: false, deviceScaleFactor: 1 })
          await page.animationsSettled()
          await checkLayoutStates(page, label, desktop)
        }
        console.log('[browser-showcase-hero] ' + label + ' desktop and mobile passed')
      } finally { await chrome.client.send('Target.closeTarget', { targetId }) }
    }
  }

  for (const locale of ['en', 'zh']) {
    for (const [width, height] of [[1366, 900], [390, 844]]) {
      const download = '[data-testid=android-download-link]'
      const { targetId, page } = await openAppPage({ width, height, path: '/download/android', locale, readySelector: download })
      try {
        await page.evaluate('document.fonts.ready')
        await page.animationsSettled()
        assertCover(await page.probe(heroProbe), 'Android ' + locale + ' ' + width, 'community')
        const title = await page.probe(() => {
          const h1 = document.querySelector('.android-page h1')
          return { text: h1.textContent, lines: h1.offsetHeight / parseFloat(getComputedStyle(h1).lineHeight) }
        })
        if (locale === 'en') {
          assert.equal(title.text, 'WoTBTools for Android')
          assert.ok(title.lines < 2.1, JSON.stringify(title))
        }
        assert.ok(await page.callWith(initialButtonVisible, download), locale + ' APK button must be unobstructed in the initial scrollport at ' + width)
        await screenshot(page, 'android-' + locale + '-' + width)
      } finally { await chrome.client.send('Target.closeTarget', { targetId }) }
    }
  }

  {
    const { targetId, page } = await openAppPage({ width: 1440, view: homeView, readySelector: '.home-stage' })
    try {
      for (const [width, height] of [[1440, 900], [390, 844]]) {
        await page.emulate({ width, height, touch: width === 390, deviceScaleFactor: 1 })
        await page.animationsSettled()
        assert.ok(await page.probe(() => {
          const stage = document.querySelector('.home-stage')
          return stage.getBoundingClientRect().height > 0 && getComputedStyle(stage, '::before').backgroundImage.includes('url(')
            && !document.querySelector('.showcase-hero') && document.documentElement.scrollWidth <= innerWidth + 1
        }), 'home maintains its independent artwork at ' + width)
        await screenshot(page, 'home-' + width)
      }
    } finally { await chrome.client.send('Target.closeTarget', { targetId }) }
  }

  {
    const { targetId, page } = await openAppPage({
      width: 1440,
      view: 'agent-tankopedia&tank=' + FIXTURE_TANK_ID,
      extraAuth: '&assets=' + encodeURIComponent(origin + '/fixture-assets'),
      readySelector: '.tp-detail-head h1',
    })
    const assertTankDetailHeader = async () => {
      const detail = await page.probe(() => {
        const root = document.querySelector('[data-testid="tankopedia"]')
        const head = root.querySelector('.tp-detail-head')
        return {
          titles: [...root.querySelectorAll('h1')].filter(node => node.getClientRects().length).map(node => node.textContent),
          bannerVisible: !!root.querySelector('.showcase-hero')?.getClientRects().length,
          cover: !!head.querySelector('.tp-media > img'),
          bottom: head.getBoundingClientRect().bottom,
          viewport: innerHeight,
        }
      })
      assert.deepEqual(detail.titles, [FIXTURE_TANK_DATA.name])
      assert.equal(detail.bannerVisible, false)
      assert.ok(detail.cover && detail.bottom < detail.viewport / 2, JSON.stringify(detail))
    }
    try {
      await page.animationsSettled()
      await assertTankDetailHeader()
      await page.emulate({ width: 390, height: 844, touch: true })
      await page.animationsSettled()
      await assertTankDetailHeader()
      await page.tapSelector('[data-testid="tank-back"]', true)
      await page.waitFor(() => !!document.querySelector('.showcase-hero')?.getClientRects().length)
      await page.tapSelector('[data-testid="tank-card"][data-tank-id="' + FIXTURE_TANK_ID + '"]', true)
      await page.waitFor(() => !!document.querySelector('.tp-detail-head h1'))
      await page.animationsSettled()
      await assertTankDetailHeader()
      console.log('[browser-showcase-hero] tank detail header on deep link and list navigation passed')
    } finally { await chrome.client.send('Target.closeTarget', { targetId }) }
  }

  // 管理页文字区随标题长度扩展，长标签也要测实际底图上的最差像素。
  for (const profile of Object.keys(PROFILE_INIT_SCRIPTS)) {
    for (const width of [390, 1280]) {
      const { targetId, page } = await openAppPage({ width, profile, locale: 'en', view: 'admin-users', extraAuth: '&ws-auth=1&ws-roles=wotbtools-admin' })
      try {
        await page.waitForValue("document.querySelector('.showcase-hero-title')?.textContent", label => label === 'User Management')
        await page.waitForValue('!!document.querySelector("[data-testid=admin-row-open]")', Boolean)
        await page.evaluate('document.fonts.ready')
        await page.animationsSettled()
        for (const selector of ['.showcase-hero-title', '.showcase-hero-kicker']) {
          const sample = await page.callWith(({ sel, siblings }) => {
            const node = document.querySelector(sel)
            const style = getComputedStyle(node)
            const range = document.createRange()
            range.selectNodeContents(node)
            const rect = range.getBoundingClientRect()
            const color = style.color.match(/[\d.]+/g).map(Number)
            const large = parseFloat(style.fontSize) >= 24 || (Number(style.fontWeight) >= 700 && parseFloat(style.fontSize) >= 18.667)
            // 只隐藏被采样的文字本身：相邻文字（如标题上方金色 kicker）会压进
            // 标题的 range 矩形，若不隐藏会把文字像素当成背景。
            for (const other of siblings) {
              const el = document.querySelector(other)
              if (el) el.style.visibility = 'hidden'
            }
            return { color, threshold: large ? 3 : 4.5, clip: { x: rect.x + scrollX, y: rect.y + scrollY, width: rect.width, height: rect.height, scale: 1 } }
          }, { sel: selector, siblings: ['.showcase-hero-title', '.showcase-hero-kicker'] })
          await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
          const { data } = await page.client.send('Page.captureScreenshot', { format: 'png', clip: sample.clip }, page.sessionId)
          await page.callWith(siblings => {
            for (const other of siblings) {
              const el = document.querySelector(other)
              if (el) el.style.visibility = ''
            }
          }, ['.showcase-hero-title', '.showcase-hero-kicker'])
          const { default: sharp } = await import('sharp')
          const { data: pixels, info } = await sharp(Buffer.from(data, 'base64')).raw().toBuffer({ resolveWithObject: true })
          const textLum = relativeLuminance(sample.color)
          let minimum = Infinity
          for (let offset = 0; offset < pixels.length; offset += info.channels) {
            const bg = relativeLuminance(pixels.subarray(offset, offset + 3))
            minimum = Math.min(minimum, (Math.max(textLum, bg) + 0.05) / (Math.min(textLum, bg) + 0.05))
          }
          assert.ok(minimum >= sample.threshold, [profile, width, selector, minimum, sample.threshold].join(' '))
        }
      } finally { await chrome.client.send('Target.closeTarget', { targetId }) }
    }
  }

  console.log('[browser-showcase-hero] all scenarios passed')
} finally {
  if (chrome) await chrome.close()
  await server.close()
}
