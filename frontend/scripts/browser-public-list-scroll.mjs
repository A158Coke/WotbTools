import assert from 'node:assert/strict'
import { bottomRight, wheel } from './browser-list-scroll.mjs'

const count = 50
const date = '2026-11-01T00:00:00Z'
const event = { id: 1, version: 1, year: 2026, region: 'CN', season: 'SUMMER', roundCount: 4, daysPerRound: 2, dayLabels: ['Day 1', 'Day 2'], configLocked: true }

function leaderboard(tab) {
  const items = Array.from({ length: count }, (_, i) => {
    const common = { id: i + 1, rank: i + 1, nickname: 'Commander ' + (i + 1) }
    if (tab === 'single') return { ...common, tankId: 1, tankName: 'Fixture vehicle', damageDealt: 5000 - i,
      mapName: null, version: null, battleType: 'RATING', battleTime: date, createdAt: date, replayAvailable: true }
    const approved = { ...common, vehicleId: 1, vehicleName: 'Fixture vehicle', approvedBattleCount: 100 + i, approvedAverageDamage: 5000 - i, approvedAt: date }
    return tab === 'mark3' ? { ...approved, approvedWinRate: 0.6 } : approved
  })
  const page = { items, page: 1, size: count, totalItems: count * 2, totalPages: 2 }
  return tab === 'single' ? page : { ...page, vehicleId: null, vehicleName: null }
}

const fixtures = new Map([
  ['/api/hof', leaderboard('single')],
  ['/api/hof/hundred', leaderboard('hundred')],
  ['/api/hof/mark3', leaderboard('mark3')],
  ['/api/hof/vehicle-options', []],
  ['/api/users/hundred/status', { current: [], pending: [], rejected: [] }],
  ['/api/users/mark3/status', { current: [], pending: [], rejected: [] }],
  ['/api/tournaments', [event]],
  ['/api/tournaments/1/standings', { event,
    days: [{ roundNumber: 1, dayNumber: 1, label: 'Day 1', published: true }],
    rows: Array.from({ length: count }, (_, i) => ({ rank: i + 1, clanTag: 'CLAN-' + (i + 1), totalPoints: count - i, rounds: [] })),
  }],
])

export async function publicListScroll(page, origin, report) {
  const cdp = (method, args) => page.client.send(method, args, page.sessionId)
  const downloadPath = '/api/hof/' + count + '/replay'
  const downloadRequests = []
  const initialViewport = await page.probe(() => ({ width: innerWidth, height: innerHeight }))
  page.client.on('Fetch.requestPaused', async (request, session) => {
    if (session !== page.sessionId) return
    const path = new URL(request.request.url).pathname
    if (path === downloadPath) downloadRequests.push(path)
    const body = fixtures.get(path)
    if (path !== downloadPath && body === undefined) return cdp('Fetch.continueRequest', { requestId: request.requestId })
    // 下载回包交给现有错误呈现；断言真实点击命中末行且发起了对应请求。
    return cdp('Fetch.fulfillRequest', { requestId: request.requestId, responseCode: path === downloadPath ? 404 : 200,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify(body ?? {})).toString('base64') })
  })
  await cdp('Fetch.enable', { patterns: [...fixtures.keys(), downloadPath].map(path => ({ urlPattern: origin + path + '*' })) })
  for (const tab of ['single', 'hundred', 'mark3', 'tournament']) {
    const ranking = tab !== 'tournament'
    const id = ranking ? 'hof:' + tab : 'tournament:standings'
    const selector = '[data-scroll-id="' + id + '"]'
    const route = ranking ? 'hof&tab=' + tab : 'tournament-points'
    await cdp('Page.navigate', { url: origin + '/?view=' + route + '&ws-auth=1' })
    await page.waitForValue('document.querySelectorAll(' + JSON.stringify(selector + ' tbody tr') + ').length', n => n === count,
      { timeout: 240_000, label: id + ' loaded all rows' })
    await page.animationsSettled()

    if (tab === 'single') {
      const podium = await page.callWith(sel => {
        const body = document.querySelector(sel)
        const podium = body.parentElement.querySelector('[data-testid="hof-podium"]')
        return { cards: podium?.querySelectorAll('article').length, separated: !!podium && !body.contains(podium),
          bottom: podium?.getBoundingClientRect().bottom, bodyTop: body.getBoundingClientRect().top }
      }, selector)
      assert.equal(podium.cards, 3)
      assert.ok(podium.separated && podium.bottom <= podium.bodyTop + 1, 'podium is above and outside the results pane')
    }

    const mode = await page.callWith(sel => document.querySelector(sel).closest('[data-scroll-mode]').dataset.scrollMode, selector)
    if (mode === 'main' && (tab === 'single' || tab === 'tournament')) {
      const main = '#app > main'
      await wheel(page, main, 0, await page.evaluate("document.querySelector('main').scrollHeight"))
      await page.waitForValue("document.querySelector('main').scrollTop", y => y > 0)
      const fallback = await page.callWith(({ sel, action }) => {
        const body = document.querySelector(sel)
        const target = body.querySelector('tbody tr:last-child ' + action)
        target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        const rect = target.getBoundingClientRect()
        return {
          hit: target.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)),
          mainTop: document.querySelector('main').scrollTop,
          bodyTop: body.scrollTop,
          documentTop: document.scrollingElement.scrollTop,
        }
      }, { sel: selector, action: tab === 'single' ? '.lb-download' : 'td:last-child' })
      assert.ok(fallback.hit && fallback.mainTop > 0 && fallback.bodyTop === 0 && fallback.documentTop === 0,
        id + ': main scroll fallback must keep the last result reachable: ' + JSON.stringify(fallback))
      report.push({ view: id, fallback, errors: [] })

      // Preserve the independent horizontal/vertical wheel and sticky header checks in pane mode.
      await page.emulate({ ...initialViewport, height: 900, touch: false, deviceScaleFactor: 1 })
      await page.waitForValue(`document.querySelector(${JSON.stringify(selector)}).closest('[data-scroll-mode]').dataset.scrollMode`, value => value === 'pane')
      await page.animationsSettled()
      await page.callWith(sel => {
        document.querySelector('main').scrollTop = 0
        document.querySelector(sel).scrollTo(0, 0)
      }, selector)
    }
    const { before, after } = await bottomRight(page, selector)
    const last = await page.callWith((sel, download, tournament) => {
      const body = document.querySelector(sel)
      const row = body.querySelector('tbody tr:last-child')
      const target = row.querySelector(download ? '.lb-download' : 'td:last-child')
      const bounds = body.getBoundingClientRect()
      const r = target.getBoundingClientRect()
      const x = r.left + r.width / 2, y = r.top + r.height / 2
      const sticky = body.querySelector(tournament ? 'thead' : 'thead th').getBoundingClientRect()
      return { x, y, hit: target.contains(document.elementFromPoint(x, y)), text: row.textContent, stickyTop: sticky.top, bodyTop: bounds.top + body.clientTop }
    }, selector, tab === 'single', !ranking)
    assert.ok(last.hit, 'bottom-right cell or action must receive a pointer: ' + id)
    assert.ok(Math.abs(last.stickyTop - last.bodyTop) < 3, 'header must remain pinned to ' + id + ': ' + JSON.stringify(last))
    assert.ok(last.text.includes((ranking ? 'Commander ' : 'CLAN-') + count))
    if (tab === 'single') {
      await page.tap({ x: last.x, y: last.y, touch: false })
      await page.waitForValue('performance.getEntriesByType("resource").some(r => new URL(r.name).pathname === ' + JSON.stringify(downloadPath) + ')', Boolean)
      assert.deepEqual(downloadRequests, [downloadPath])
    }
    if (mode === 'main') await page.emulate({ ...initialViewport, touch: false, deviceScaleFactor: 1 })
    report.push({ view: id, before, after, errors: [] })
  }
}
