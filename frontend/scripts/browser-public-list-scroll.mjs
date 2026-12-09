import assert from 'node:assert/strict'
import { bottomRight, waitForListOwner, wheel } from './browser-list-scroll.mjs'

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

async function verifyPageScroll(page, selector, action, mode, nestedTable = false) {
  const result = await page.callWith(({ selector, action, mode }) => {
    const body = document.querySelector(selector)
    const board = body.closest('[data-scroll-mode]')
    const main = document.querySelector('main')
    const footer = document.querySelector('.app-footer')
    const root = mode === 'main' ? main : document.scrollingElement
    const otherRoot = mode === 'main' ? document.scrollingElement : main
    const hit = target => {
      target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      const rect = target.getBoundingClientRect()
      const x = Math.max(0, rect.left) + (Math.min(innerWidth, rect.right) - Math.max(0, rect.left)) / 2
      return target.contains(document.elementFromPoint(x, rect.top + rect.height / 2))
    }
    root.scrollTop = 0
    const first = hit(body.querySelector('tbody tr:first-child td:first-child'))
    const last = hit(body.querySelector('tbody tr:last-child ' + action))
    const offsets = { root: root.scrollTop, body: body.scrollTop, other: otherRoot.scrollTop }
    const pager = board.querySelector('.pagination .page-jump-input')
    const pageEnd = (!body.matches('.hof-board-body') || (pager && hit(pager))) && hit(footer.querySelector('a'))
    root.scrollTop = 0
    return { mode: board.dataset.scrollMode, first, last, pageEnd, offsets, backToTop: root.scrollTop === 0 }
  }, { selector, action, mode })
  assert.equal(result.mode, mode)
  assert.ok(result.first && result.last && result.pageEnd && result.backToTop
    && result.offsets.root > 0 && result.offsets.other === 0
    && (nestedTable ? result.offsets.body > 0 : result.offsets.body === 0),
    selector + ': page scroll must keep both ends of the list and the footer reachable: ' + JSON.stringify(result))
  return result
}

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

    const mode = `document.querySelector(${JSON.stringify(selector)}).closest('[data-scroll-mode]').dataset.scrollMode`
    const action = tab === 'single' ? '.lb-download' : 'td:last-child'
    if (await waitForListOwner(page, selector, true) === 'main') {
      const scrollRange = await page.waitForValue(
        "document.querySelector('main').scrollHeight - document.querySelector('main').clientHeight",
        range => range > 0, { label: id + ' main has a vertical scroll range' },
      )
      await page.probe(() => document.querySelector('main').scrollTo({ top: 0, behavior: 'instant' }))
      // Chromium can ignore the first wheel gesture after changing the scroll owner.
      // Re-hit-test before retrying and require the real gesture to move main.
      const maxAttempts = 4
      let wheelAttempts = 0
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        await wheel(page, '#app > main', 0, scrollRange)
        wheelAttempts = attempt
        try {
          await page.waitForValue("document.querySelector('main').scrollTop", y => y > 0,
            { timeout: 1000, label: id + ' real wheel moves main (attempt ' + attempt + ')' })
          break
        } catch (error) {
          if (attempt === maxAttempts) throw error
        }
      }
      report.push({ view: id, wheelAttempts, fallback: await verifyPageScroll(page, selector, action, 'main'), errors: [] })
    }
    if (tab === 'single' || tab === 'tournament') {
      await page.emulate({ ...initialViewport, height: 699, touch: false, deviceScaleFactor: 1 })
      await page.waitForValue(mode, value => value === 'document')
      await page.animationsSettled()
      // 短屏积分表保留现有表格内滚动，外部文档负责到达表格和页脚。
      report.push({ view: id, fallback: await verifyPageScroll(page, selector, action, 'document', !ranking), errors: [] })
    }
    // Keep the independent horizontal/vertical wheel and sticky header checks in pane mode.
    await page.emulate({ ...initialViewport, height: 1450, touch: false, deviceScaleFactor: 1 })
    await page.waitForValue(mode, value => value === 'pane')
    await page.animationsSettled()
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
    await page.emulate({ ...initialViewport, touch: false, deviceScaleFactor: 1 })
    report.push({ view: id, before, after, errors: [] })
  }
}
