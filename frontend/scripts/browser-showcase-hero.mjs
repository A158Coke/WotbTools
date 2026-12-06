import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { FIXTURE_TANK_CACHE, FIXTURE_TANK_DATA, FIXTURE_TANK_ID } from './browser-fixtures/fixture-asset-pack.mjs'
import { findChrome, launchChromeForCdp } from './browser-chrome.mjs'
import { Page } from './browser-page.mjs'
import { createAdminDirectory } from './browser-fixtures/admin-directory.mjs'
import { startFixtureServer } from './browser-fixtures/fixture-server.mjs'

const PROFILE_INIT_SCRIPTS = {
  spring: "localStorage.setItem('wotb-ui-profile', 'spring'); localStorage.setItem('wotb-lang', 'zh');",
  summer: "localStorage.setItem('wotb-ui-profile', 'summer'); localStorage.setItem('wotb-lang', 'zh');",
  autumn: "localStorage.setItem('wotb-ui-profile', 'autumn'); localStorage.setItem('wotb-lang', 'zh');",
  winter: "localStorage.setItem('wotb-ui-profile', 'winter'); localStorage.setItem('wotb-lang', 'zh');",
}

const WINTER_PORTRAIT_STOPS = ['rgba(238, 243, 248, 0.15)', 'rgba(238, 243, 248, 0)']
const WINTER_TITLE_COLOR = 'rgb(242, 247, 251)'

function relativeLuminance([r, g, b]) {
  const rel = c => (c /= 255) <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  return 0.2126 * rel(r) + 0.7152 * rel(g) + 0.0722 * rel(b)
}

function backgroundContrastFraction(raw, channels, textLum) {
  let pass = 0
  let total = 0
  for (let i = 0; i < raw.length; i += channels) {
    const bgLum = relativeLuminance([raw[i], raw[i + 1], raw[i + 2]])
    if ((Math.max(bgLum, textLum) + 0.05) / (Math.min(bgLum, textLum) + 0.05) >= 4.5) pass += 1
    total += 1
  }
  return total ? pass / total : 0
}

{
  const white = [255, 255, 255]
  const black = [0, 0, 0]
  const mixed = []
  for (let i = 0; i < 1000; i++) mixed.push(...(i % 9 === 0 ? black : white))
  const fraction = backgroundContrastFraction(mixed, 3, relativeLuminance([216, 230, 244]))
  assert.ok(fraction < 0.9, `contrast self-test must reject a mostly-white background: ${(fraction * 100).toFixed(1)}%`)
  const dark = []
  for (let i = 0; i < 3000; i++) dark.push(...[10, 14, 20])
  assert.equal(backgroundContrastFraction(dark, 3, relativeLuminance([216, 230, 244])), 1, 'contrast self-test must accept a uniformly dark background')
}

function heroProbe() {
  const host = document.querySelector('.showcase-hero-host.is-compact-host') ?? document.querySelector('.showcase-hero-host')
  const section = host?.querySelector('.showcase-hero')
  const art = section?.querySelector('.showcase-hero-art')
  if (!section || !art) return null
  const cs = getComputedStyle(art)
  const imageLayer = cs.backgroundImage.startsWith('url(') ? 0 : 1
  const positions = cs.backgroundPosition.split(',').map(s => s.trim())
  const rect = section.getBoundingClientRect()
  const content = section.querySelector('.showcase-hero-content')
  const sectionStyle = getComputedStyle(section)
  const contentHeight = content.getBoundingClientRect().height
    + parseFloat(sectionStyle.borderTopWidth) + parseFloat(sectionStyle.borderBottomWidth)
  return {
    section: section.dataset.section ?? null,
    compact: section.classList.contains('is-compact'),
    height: Math.round(rect.height),
    heightMode: section.dataset.heightMode, contentHeight,
    width: rect.width,
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth || rect.left < 0 || rect.right > innerWidth + 1,
    artWidth: art.getBoundingClientRect().width,
    gutter: rect.left - document.querySelector('main').getBoundingClientRect().left,
    topInset: rect.top - document.querySelector('main').getBoundingClientRect().top,
    contentScrim: getComputedStyle(section.querySelector('.showcase-hero-content')).backgroundImage,
    backgroundImage: cs.backgroundImage,
    imagePosition: positions[imageLayer] ?? null,
    backgroundSize: cs.backgroundSize.split(',').map(s => s.trim())[imageLayer] ?? null,
    titleColor: getComputedStyle(section.querySelector('h1')).color,
    titleBottom: Math.round(section.querySelector('h1').getBoundingClientRect().bottom),
    heroBottom: Math.round(rect.bottom),
  }
}

function fullHeroProbe() {
  const section = document.querySelector('.showcase-hero')
  const h1 = section?.querySelector('h1')
  const description = section?.querySelector('.showcase-hero-description')
  const statsLabel = section?.querySelector('.showcase-hero-stats span')
  if (!section || !h1) return null
  return {
    section: section.dataset.section ?? null,
    compact: section.classList.contains('is-compact'),
    titleColor: getComputedStyle(h1).color,
    descriptionColor: description ? getComputedStyle(description).color : null,
    descriptionShadow: description ? getComputedStyle(description).textShadow : null,
    statsLabelColor: statsLabel ? getComputedStyle(statsLabel).color : null,
  }
}

function assertDesktopCompact(hero, { section, position }) {
  assert.equal(hero.section, section, `desktop ${section} must use its section hero`)
  assert.ok(hero.compact, `desktop ${section} must render compact`)
  assert.equal(hero.imagePosition, position, `desktop ${section} compact focus must be ${position}`)
  assert.equal(hero.backgroundSize, 'cover', 'desktop image sizing for ' + section)
  assert.ok(hero.titleBottom <= hero.heroBottom, `desktop ${section} title must stay inside the banner`)
}

function assertContentHeight(hero, view) {
  assert.equal(hero.heightMode, 'content', view + ' requires a content-height Hero')
  assert.ok(hero.height > 0 && Math.abs(hero.height - hero.contentHeight) <= 2,
    view + ' banner height must follow its text, padding and borders: ' + JSON.stringify(hero))
  assert.ok(hero.titleBottom <= hero.heroBottom, view + ' title clipped')
}

function assertCover(hero, view, minimum) {
  assert.equal(hero.heightMode, 'cover', view)
  assert.ok(hero.height >= minimum, view + ' cover must retain its image area: ' + JSON.stringify(hero))
  assert.ok(hero.titleBottom <= hero.heroBottom, view + ' title must stay inside its cover')
  assert.equal(hero.horizontalOverflow, false, view + ' cover must stay within the viewport')
}

function assertMobileCompact(hero, { section, position }) {
  assert.equal(hero.section, section, `mobile ${section} must use its section hero`)
  assert.ok(hero.compact, `mobile ${section} must render compact`)
  assert.equal(hero.imagePosition, position, `mobile ${section} must fall back to mobilePosition ${position}`)
  assert.equal(hero.backgroundSize, 'cover', `mobile ${section} must keep cover`)
}

const screenshotDirectory = resolve('../tmp/section-heroes')
await mkdir(screenshotDirectory, { recursive: true })
const directory = createAdminDirectory()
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
const coverViews = new Set([...Object.keys(toolActions), 'hof', 'hof&tab=hundred', 'hof&tab=mark3', 'tournament-points'])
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
  if (req.url.startsWith('/api/admin/')) return directory.middleware(req, res, next)
  return next()
} })
let chrome
try {
  chrome = await launchChromeForCdp(findChrome())

  async function openAppPage({ width, height = 900, profile = 'summer', view, extraAuth = '', locale = 'zh', readySelector = '[data-testid="showcase-hero"]' }) {
    const { targetId, sessionId } = await chrome.openPage()
    const page = new Page(chrome.client, sessionId)
    await page.enable()
    await page.emulate({ width, height, touch: width < 1200, deviceScaleFactor: 1 })
    const initScript = PROFILE_INIT_SCRIPTS[profile]
    if (!initScript) throw new Error(`unknown UI profile: ${profile}`)
    await chrome.client.send('Page.addScriptToEvaluateOnNewDocument', {
      source: initScript + `localStorage.setItem('wotb-lang',${JSON.stringify(locale)})`,
    }, sessionId)
    await chrome.client.send('Page.navigate', { url: `${origin}/?view=${view}${extraAuth}` }, sessionId)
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

  // Exercise the real routes so a page-specific thumbnail or missing gutter fails here.
  for (const [section, views] of Object.entries({
    tankopedia: ['agent-tankopedia'],
    maps: ['map-preview'],
    community: ['recommendations', 'creators', 'recommended-videos', 'contact', 'more', 'android', 'sponsor'],
    admin: ['admin-battle-data', 'admin-ai-review-feedback', 'admin-site-feedback', 'admin-users', 'creators-config', 'hof-admin', 'tournament-points-admin', 'tournament-points-config'],
    replay: ['replay'],
    hof: ['hof', 'hof&tab=hundred'],
    mark3: ['hof&tab=mark3'],
    docs: ['history', 'technical-evolution', 'rating-docs'],
    events: ['league-broadcasts', 'tournament-points'],
    profile: ['profile'],
  })) {
    for (const view of views) {
      const { targetId, page } = await openAppPage({ width: 1440, profile: 'winter', view, extraAuth: '&ws-auth=1&ws-roles=wotbtools-admin,content-admin,tournament-admin&assets=' + encodeURIComponent(origin + '/fixture-assets') })
      try {
        await page.waitForValue("document.querySelector('.showcase-hero')?.dataset.section", value => value === section)
        const hero = await page.probe(heroProbe)
        if (coverViews.has(view)) assertCover(hero, view, Math.max(240, hero.width * 0.26))
        else if (['android', 'profile', 'admin-ai-review-feedback', 'admin-site-feedback', 'admin-users', 'hof-admin'].includes(view)) assertContentHeight(hero, view)
        else assert.equal(hero.height, 480, view + ' expanded height')
        assert.ok(Math.abs(hero.artWidth - hero.width) <= 2, `${view} art width ${hero.artWidth} of ${hero.width}`)
        assert.equal(hero.backgroundSize, 'cover', view)
        assert.match(hero.backgroundImage, /^url\(/, view + ' clear artwork')
        assert.match(hero.contentScrim, /linear-gradient/, view + ' text contrast')
        assert.equal(hero.titleColor, WINTER_TITLE_COLOR, view)
        if (view === 'map-preview') {
          assert.ok(hero.topInset >= 16 && hero.gutter >= 16, 'map picker must have page gutters')
          await page.waitForValue("!!document.querySelector('[data-testid=map-search]')", Boolean)
        }
        if (view === 'agent-tankopedia') await page.waitForValue("!!document.querySelector('[data-testid=tankopedia-count]')", Boolean)
        if (view in toolActions) {
          const selector = JSON.stringify(toolActions[view])
          await page.waitForValue(`!!document.querySelector(${selector})`, Boolean)
          assert.ok(await page.callWith(sel => {
            const action = document.querySelector(sel).getBoundingClientRect()
            const main = document.querySelector('.app-main').getBoundingClientRect()
            return action.top >= Math.max(0, main.top) && action.bottom <= Math.min(innerHeight, main.bottom)
          }, toolActions[view]), view + ' primary action is outside the initial scrollport')
        }
        await page.evaluate('document.fonts.ready')
        await page.probe(async () => {
          const img = new Image()
          img.src = getComputedStyle(document.querySelector('.showcase-hero-art')).getPropertyValue('--hero-image').trim().replace(/^url\(["']?|["']?\)$/g, '')
          await img.decode()
        })
        const shot = await chrome.client.send('Page.captureScreenshot', { format: 'webp', quality: 80 }, page.sessionId)
        await writeFile(resolve(screenshotDirectory, view.replaceAll('&', '-') + '.webp'), Buffer.from(shot.data, 'base64'))
        await page.emulate({ width: 390, height: 844, touch: true, deviceScaleFactor: 1 })
        // 跨断点时 --sidebar-w 会过渡；先等 shell 布局稳定再量 hero，避免量到过渡中的半宽内容区。
        await page.animationsSettled()
        const mobile = await page.probe(heroProbe)
        if (coverViews.has(view)) assertCover(mobile, view, 155)
        assert.ok(mobile.width > 0 && mobile.width <= 390 && mobile.height > 0, view + ' mobile banner bounds')
        assert.ok(mobile.titleBottom <= mobile.heroBottom, view + ' mobile title bounds')
        const mobileShot = await chrome.client.send('Page.captureScreenshot', { format: 'webp', quality: 80 }, page.sessionId)
        await writeFile(resolve(screenshotDirectory, view.replaceAll('&', '-') + '-390.webp'), Buffer.from(mobileShot.data, 'base64'))
        console.log('[browser-showcase-hero] ' + view + ' desktop and mobile passed')
      } finally { await chrome.client.send('Target.closeTarget', { targetId }) }
    }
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

  for (const [view, extraAuth, section, mobilePosition] of [
    ['replay', '', 'replay', '45% 50%'],
    ['admin-users', '&ws-auth=1&ws-roles=wotbtools-admin', 'admin', '40% 50%'],
  ]) {
    const { targetId, page } = await openAppPage({ width: 1440, view, extraAuth })
    try {
      const desktop = await page.probe(heroProbe)
      assertDesktopCompact(desktop, { section, position: section === 'replay' ? '50% 50%' : '50% 45%' })
      if (section === 'admin') {
        for (const width of [900, 1280, 1890]) {
          await page.emulate({ width, height: 900, touch: false, deviceScaleFactor: 1 })
          await page.animationsSettled()
          const hero = await page.probe(heroProbe)
          assertDesktopCompact(hero, { section, position: '50% 45%' })
          assertContentHeight(hero, 'users at ' + width)
          assert.ok(Math.abs(hero.artWidth - hero.width) <= 2, 'the background image must span the whole users section')
          const firstRow = await page.waitForValue('document.querySelector("[data-testid=admin-row-open]")?.getBoundingClientRect().top', Number.isFinite)
          assert.ok(firstRow < 900, 'first user row must remain in the initial viewport')
          const edges = await page.probe(() => ['.showcase-hero', '.admin-filter-bar', '.admin-list-table-wrap'].map(
            selector => document.querySelector(selector).getBoundingClientRect().right))
          assert.ok(Math.max(...edges) - Math.min(...edges) <= 1, 'users hero, filters and table must share their right edge at ' + width)
        }
      }
      await page.emulate({ width: 390, height: 844, touch: true })
      await page.waitForValue(`window.innerWidth`, value => value === 390, { timeout: 20_000, label: 'mobile viewport applied' })
      await page.animationsSettled()
      const mobile = await page.probe(heroProbe)
      assertMobileCompact(mobile, { section, position: mobilePosition })
      if (section === 'admin') assert.ok(mobile.height >= 88 && mobile.height <= 112, `mobile admin hero compact height: ${mobile.height}`)
      await page.evaluate(`localStorage.setItem('wotb-ui-profile', 'winter'); document.documentElement.setAttribute('data-ui-profile', 'winter'); document.documentElement.setAttribute('data-theme', 'light')`)
      await page.waitForValue(`getComputedStyle(document.querySelector('.showcase-hero-art')).backgroundImage`, value => value.includes(WINTER_PORTRAIT_STOPS[0]), { timeout: 20_000, label: 'winter portrait scrim' })
      const winter = await page.probe(heroProbe)
      for (const stop of WINTER_PORTRAIT_STOPS) {
        assert.ok(winter.backgroundImage.includes(stop), `mobile ${section} winter portrait scrim must contain ${stop}: ${winter.backgroundImage}`)
      }
      assert.equal(winter.titleColor, WINTER_TITLE_COLOR, `mobile ${section} winter title must switch to white: ${winter.titleColor}`)
      console.log(`[browser-showcase-hero] breakpoint ${section}: desktop pos=${desktop.imagePosition} → mobile pos=${mobile.imagePosition} height=${mobile.height}, winter scrim stops ok passed`)
    } catch (error) {
      console.error(await page.diagnose(heroProbe))
      throw error
    } finally { await chrome.client.send('Target.closeTarget', { targetId }) }
  }

  {
    const { targetId, page } = await openAppPage({ width: 1920, height: 540, view: 'replay' })
    try {
      const hero = await page.probe(heroProbe)
      assertCover(hero, 'short-window replay', 235)
      console.log(`[browser-showcase-hero] short-window replay: height=${hero.height} at 1920x540 passed`)
    } finally { await chrome.client.send('Target.closeTarget', { targetId }) }
  }

  const fullTextProbe = () => {
    const section = document.querySelector('.showcase-hero')
    if (!section) return null
    const pick = sel => {
      const el = section.querySelector(sel)
      return el ? Math.round(el.getBoundingClientRect().height) : null
    }
    return {
      kickerH: pick('.showcase-hero-kicker'),
      titleH: pick('h1'),
      descriptionH: pick('.showcase-hero-description'),
      textH: Math.round(section.querySelector('.showcase-hero-text')?.getBoundingClientRect().height ?? 0),
      contentH: Math.round(section.querySelector('.showcase-hero-content')?.getBoundingClientRect().height ?? 0),
    }
  }
  for (const [view, extraAuth] of [['league-broadcasts', ''], ['hof', ''], ['tournament-points', '']]) {
    const { targetId, page } = await openAppPage({ width: 1440, view, extraAuth })
    try {
      const probe = heroProbe
      const desktop = await page.probe(probe)
      // 榜单采用 compact，联赛回放保留描述。封面高度与内容密度独立。
      const compact = view !== 'league-broadcasts'
      assert.equal(desktop.compact, compact, `desktop hero on ${view} must ${compact ? '' : 'not '}be compact`)
      const text = await page.probe(fullTextProbe)
      assert.ok(text.kickerH === null || text.kickerH <= 30, `full hero kicker on ${view} must keep its natural row height (grid rows must not stretch): ${text.kickerH}`)
      assert.ok(text.titleH <= 90, `full hero title on ${view} must keep its natural row height (grid rows must not stretch): ${text.titleH}`)
      assert.ok(text.descriptionH === null || text.descriptionH <= 60, `full hero description on ${view} must keep its natural row height: ${text.descriptionH}`)
      assert.ok(text.textH <= text.contentH, `full hero text block on ${view} must fit inside the content grid`)
      await page.emulate({ width: 1920, height: 540, touch: false })
      await page.waitForValue(`window.innerHeight`, v => v === 540, { timeout: 20_000, label: 'short window applied' })
      await page.animationsSettled()
      const short = await page.probe(probe)
      assertCover(short, 'short-window ' + view, 235)
      await page.emulate({ width: 390, height: 844, touch: true })
      await page.waitForValue(`window.innerWidth`, v => v === 390, { timeout: 20_000, label: 'mobile viewport applied' })
      await page.animationsSettled()
      const mobile = await page.probe(probe)
      if (view === 'league-broadcasts') {
        // 模拟多行本地化标题，确认标题可以撑高容器。
        await page.probe(() => {
          const title = document.querySelector('.showcase-hero-title')
          title.textContent = (title.textContent + ' ').repeat(24)
        })
        const expanded = await page.probe(heroProbe)
        assert.ok(expanded.height > mobile.height + 48 && expanded.height >= expanded.contentHeight - 1,
          'localized title must be able to grow the cover')
      }
      console.log(`[browser-showcase-hero] full-hero height ${view}: desktop=${desktop.height} short=${short.height} mobile=${mobile.height} kicker=${text.kickerH} title=${text.titleH} desc=${text.descriptionH} passed`)
    } catch (error) {
      console.error(await page.diagnose(heroProbe))
      throw error
    } finally { await chrome.client.send('Target.closeTarget', { targetId }) }
  }

  {
    const { targetId, page } = await openAppPage({ width: 390, height: 844, profile: 'winter', view: 'contact' })
    try {
      const hero = await page.probe(fullHeroProbe)
      assert.equal(hero.descriptionColor, 'rgb(216, 230, 244)', `winter full hero description must switch to light: ${hero.descriptionColor}`)
      assert.ok(hero.descriptionShadow.includes('rgba(4, 10, 18'), `winter full hero description must keep its dark text-shadow: ${hero.descriptionShadow}`)
      assert.equal(hero.titleColor, WINTER_TITLE_COLOR, `winter full hero title must switch to white: ${hero.titleColor}`)
      const rect = await page.evaluate(`(() => { const el = document.querySelector('.showcase-hero-description'); el.style.visibility = 'hidden'; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })()`)
      const { data } = await chrome.client.send('Page.captureScreenshot', { format: 'png', clip: { ...rect, scale: 2 } }, page.sessionId)
      await page.evaluate(`(() => { document.querySelector('.showcase-hero-description').style.visibility = '' })()`)
      const { default: sharp } = await import('sharp')
      const { info, data: raw } = await sharp(Buffer.from(data, 'base64')).raw().toBuffer({ resolveWithObject: true })
      const textLum = relativeLuminance([216, 230, 244])
      const lums = []
      for (let i = 0; i < raw.length; i += info.channels) lums.push(relativeLuminance([raw[i], raw[i + 1], raw[i + 2]]))
      lums.sort((a, b) => a - b)
      const medianLum = lums[Math.floor(lums.length / 2)]
      const medianRatio = (Math.max(medianLum, textLum) + 0.05) / (Math.min(medianLum, textLum) + 0.05)
      const passFraction = backgroundContrastFraction(raw, info.channels, textLum)
      assert.ok(medianRatio >= 4.5, `winter full hero description median background contrast must be >= 4.5:1: ${medianRatio.toFixed(2)}:1`)
      assert.ok(passFraction >= 0.8, `winter full hero description contrast must hold over >=80% of its area (unfavorable bright area <=20%): ${(passFraction * 100).toFixed(1)}%`)
      console.log(`[browser-showcase-hero] winter full hero (contact 390x844): description light + median ${medianRatio.toFixed(2)}:1 + ${(passFraction * 100).toFixed(1)}% area passed`)
    } finally { await chrome.client.send('Target.closeTarget', { targetId }) }
  }

  {
    const { targetId, page } = await openAppPage({ width: 390, height: 844, profile: 'winter', view: 'hof' })
    try {
      const hero = await page.probe(fullHeroProbe)
      let statsLabelColor = hero.statsLabelColor
      if (!statsLabelColor) {
        statsLabelColor = await page.evaluate(`(() => {
          const section = document.querySelector('.showcase-hero')
          const content = section?.querySelector('.showcase-hero-content')
          if (!content) return null
          const scopeName = root => [...root.querySelectorAll('*')].find(el => el.getAttributeNames().some(n => n.startsWith('data-v-')))?.getAttributeNames().find(n => n.startsWith('data-v-'))
          const pageScope = scopeName(document.querySelector('.app-main') ?? document.body)
          const heroScope = [...section.attributes].find(a => a.name.startsWith('data-v-'))?.name
          const stats = document.createElement('div')
          stats.className = 'showcase-hero-stats'
          if (heroScope) stats.setAttribute(heroScope, '')
          const span = document.createElement('span')
          span.className = 'lb-hero-stat-label'
          if (pageScope) span.setAttribute(pageScope, '')
          span.textContent = 'stats'
          stats.appendChild(span)
          content.appendChild(stats)
          return getComputedStyle(span).color
        })()`)
      }
      assert.notEqual(statsLabelColor, 'rgb(59, 84, 112)', `winter full hero stat label must not stay dark: ${statsLabelColor}`)
      assert.equal(statsLabelColor, 'rgb(216, 230, 244)', `winter full hero stat label must follow the light container color: ${statsLabelColor}`)
      console.log(`[browser-showcase-hero] winter full hero (hof 390x844): stat label color=${statsLabelColor} passed`)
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
