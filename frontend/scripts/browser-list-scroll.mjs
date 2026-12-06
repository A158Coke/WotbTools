import assert from 'node:assert/strict'

const users = '[data-scroll-id="admin-users:list"]'
const records = '[data-scroll-id="hof-admin:records"]'
const audit = '[data-scroll-id="hof-admin:audit"]'
const userButton = '[data-testid=admin-row-open]'

// The expected owner is part of each scenario. Geometry and input hit testing are independent of production scroll helpers.
async function geometry(page, selector) {
  return page.callWith(sel => {
    const body = document.querySelector(sel)
    const rect = el => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, height: r.height }
    }
    const main = document.querySelector('main'), footer = document.querySelector('.app-footer')
    const header = body.querySelector('thead'), row = body.querySelector('tbody tr')
    const pager = [...main.querySelectorAll('.admin-pagination,.lb-wrap .pagination,.hof-admin-section .pagination')].find(el => el.getClientRects().length)
    const hero = [...main.querySelectorAll('.showcase-hero')].find(el => el.getClientRects().length)
    return { scope: body.dataset.scrollId, mode: body.closest('[data-scroll-mode]')?.dataset.scrollMode,
      clientHeight: body.clientHeight, clientWidth: body.clientWidth, scrollHeight: body.scrollHeight, scrollWidth: body.scrollWidth,
      top: body.scrollTop, left: body.scrollLeft, body: rect(body), main: rect(main), footer: rect(footer),
      hero: hero && rect(hero), pager: pager && rect(pager),
      budget: header && row ? rect(header).height + 3 * rect(row).height : null,
      overflow: getComputedStyle(body).overflowY, docTop: document.scrollingElement.scrollTop,
      mainTop: main.scrollTop, docRange: document.scrollingElement.scrollHeight - innerHeight }
  }, selector)
}

export async function wheel(page, selector, dx, dy) {
  const { x, y } = await page.callWith(sel => {
    const el = document.querySelector(sel), rect = el.getBoundingClientRect()
    const x = rect.left + el.clientWidth / 2, y = rect.top + el.clientHeight / 2
    const hit = document.elementFromPoint(x, y)
    if (!hit || !el.contains(hit)) throw Error('wheel at ' + [x,y] + ' for ' + sel + ' hits ' + hit?.outerHTML.slice(0,260)
      + '; root offsets=' + [window.scrollY,document.querySelector('main').scrollTop,document.querySelector('#app').scrollTop])
    return { x, y }
  }, selector)
  await page.client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, page.sessionId)
  await page.client.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: dx, deltaY: dy }, page.sessionId)
}

export async function bottomRight(page, selector) {
  const before = await geometry(page, selector)
  assert.equal(before.mode, 'pane', selector)
  assert.match(before.overflow, /^(auto|scroll)$/)
  if (before.budget !== null) assert.ok(before.clientHeight >= before.budget - 2, 'body must fit header and three rows: ' + JSON.stringify(before))
  assert.ok(before.scrollHeight > before.clientHeight + 2, 'long fixture must require user scrolling')
  // Send independent wheel gestures. Chromium can latch a diagonal gesture to its dominant axis.
  for (const horizontal of [true, false]) {
    const axis = horizontal ? 'left' : 'top'
    const field = horizontal ? 'scrollLeft' : 'scrollTop'
    const readOffset = 'document.querySelector(' + JSON.stringify(selector) + ').' + field
    const maxAttempts = 4
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const current = await geometry(page, selector)
      const extent = horizontal ? current.scrollWidth - current.clientWidth : current.scrollHeight - current.clientHeight
      if (Math.abs(extent - current[axis]) <= 2) break
      await wheel(page, selector, horizontal ? extent : 0, horizontal ? 0 : extent)
      // After a responsive layout switch the first wheel may leave the pane stationary.
      // Re-hit-test and send real input again. A stationary pane must still fail.
      try {
        await page.waitForValue(readOffset, value => value > current[axis] + 1, {
          timeout: 1000, label: 'real wheel moved ' + axis + ' in ' + selector + ': ' + JSON.stringify(current),
        })
      } catch (error) {
        if (attempt === maxAttempts) throw error
      }
    }
  }
  const after = await geometry(page, selector)
  assert.ok(Math.abs(after.scrollHeight - after.clientHeight - after.top) <= 2 && Math.abs(after.scrollWidth - after.clientWidth - after.left) <= 2,
    'wheel must reach both ends: ' + JSON.stringify(after))
  assert.ok(Math.abs(after.docTop) <= 2 && Math.abs(after.mainTop) <= 2)
  for (const box of ['hero', 'pager', 'footer']) {
    if (before[box]) assert.ok(Math.abs(before[box].y - after[box].y) <= 1, box + ' shifted while scrolling')
  }
  return { before, after }
}

async function hitPoint(page, selector) {
  return page.callWith(sel => {
    const el = document.querySelector(sel), box = el.getBoundingClientRect()
    const x = box.left + box.width / 2, y = box.top + box.height / 2
    const hit = document.elementFromPoint(x, y)
    return { x, y, matches: hit === el || el.contains(hit), label: el.getAttribute('aria-label') || el.textContent.trim() }
  }, selector)
}

export async function layoutMatrix(page, rows, capture) {
  for (const [width, height] of [[767,800],[768,699],[768,700],[900,740],[1023,768],[1024,768],[1280,720],[1440,900],[390,844],[844,390]]) {
    await page.emulate({ width, height, touch: width < 768, deviceScaleFactor: 1 })
    const fixed = width >= 768 && height >= 700
    await page.waitForValue('document.querySelector(' + JSON.stringify(users) + ')?.closest("[data-scroll-mode]")?.dataset.scrollMode',
      mode => mode === (fixed ? 'pane' : 'document'), { label: 'layout mode for ' + width + 'x' + height })
    await page.animationsSettled()
    const m = await geometry(page, users)
    if (new Set(['768x700', '1024x768', '1440x900', '390x844']).has(width + 'x' + height)) {
      await capture(page, width + '-' + height)
    }
    if (fixed) {
      assert.ok(m.main.bottom <= m.footer.y + 1, 'main overlaps footer at ' + width)
      assert.ok(m.docRange <= 2, 'document scrolls at ' + width)
      assert.ok(m.clientHeight >= m.budget - 2, 'data budget: ' + JSON.stringify({width,height,m}))
      assert.ok(m.pager.y >= m.body.bottom - 2 && m.pager.bottom <= m.footer.y + 2, 'pager must remain within main')
      if (width === 768) await bottomRight(page, users)
    } else assert.ok(m.docRange > 2, 'long page must be scrollable at ' + width + 'x' + height)
    rows.push({ view: 'admin-users', width, height, ...m, errors: [] })
  }
  // Grow the actual fixed title without a resize. At this text size one scroller must keep the last row reachable.
  await page.emulate({ width: 768, height: 700, touch: false, deviceScaleFactor: 1 })
  await page.waitForValue("document.querySelector('.admin-users')?.dataset.scrollMode", m => m === 'pane')
  await page.probe(() => {
    const title = document.querySelector('.admin-users h1')
    title.style.fontSize = '3rem'
    title.textContent = Array.from({ length: 16 }, () => title.textContent).join(' ')
  })
  await page.waitForValue("document.querySelector('.admin-users')?.dataset.scrollMode", m => m === 'main')
  const fallback = await geometry(page, users)
  assert.ok(fallback.scrollHeight - fallback.clientHeight < 2, 'fallback released the inner vertical scroller')
  const main = '#app > main'
  await wheel(page, main, 0, await page.evaluate("document.querySelector('main').scrollHeight"))
  await page.waitForValue("(() => {const main=document.querySelector('main'); return main.scrollHeight-main.clientHeight-main.scrollTop})()", d => Math.abs(d) <= 2)
  const pager = await hitPoint(page, '.admin-page-next')
  assert.ok(pager.matches, 'fallback pager must be reachable below the table')
  assert.equal(await page.evaluate('window.scrollY'), 0)
  rows.push({ view: 'admin-users', largeText: true, fallback, pager, errors: [] })

}

export async function lastHofActions(page, rows, fixture) {
  await page.waitForValue('document.querySelectorAll(' + JSON.stringify(records + ' tbody tr') + ').length', n => n === 30)
  const { before, after } = await bottomRight(page, records)
  assert.ok(after.left > 0, 'wide fixture needs horizontal input')
  const last = records + ' tbody tr:last-child .actions'
  const download = await hitPoint(page, last + ' button:not(.danger)')
  assert.ok(download.matches, 'download must win hit test')
  await page.tap({ ...download, touch: false })
  assert.equal(fixture.requests.filter(r => r.pathname === '/api/admin/hof/100/replay' && r.method === 'GET').length, 1)
  const del = await hitPoint(page, last + ' button.danger')
  assert.ok(del.matches, 'last-row delete must win hit test')
  await page.tap({ ...del, touch: false })
  await page.waitForValue('!!document.querySelector(".hof-delete-modal")', Boolean)
  await page.tapSelector('.hof-delete-modal .modal-actions button:not(.danger)', false)
  rows.push({ view: 'hof-admin:records', before, after, download, deleteDialog: true, errors: [] })
  await page.tapSelector('.hof-admin-tabs button:nth-child(2)', false)
  await page.waitForValue('document.querySelectorAll(' + JSON.stringify(audit + ' tbody tr') + ').length', n => n === 30)
  const end = await bottomRight(page, audit)
  const lastCell = await hitPoint(page, audit + ' tbody tr:last-child td:last-child')
  assert.ok(lastCell.matches, 'audit lower-right hash must be visible')
  rows.push({ view: 'hof-admin:audit', ...end, lastCell, errors: [] })
}

export async function historyAndBreakpoint(page, rows, directory, delayNext) {
  await page.tapSelector('[data-testid=admin-search-input]', false)
  await page.client.send('Input.insertText', { text: 'fixture-' }, page.sessionId)
  await page.tapSelector('[data-testid=admin-search-btn]', false)
  for (const first of ['fixture-26', 'fixture-51']) {
    await page.tapSelector('.admin-page-next', false)
    await page.waitForValue('document.querySelector(' + JSON.stringify(userButton) + ')?.textContent.trim()', s => s === first)
  }
  // Establish a reproducible two-axis snapshot. Actual wheel reachability is exercised independently by bottomRight.
  await page.callWith(sel => {
    const port = document.querySelector(sel)
    port.scrollTo({ left: port.scrollWidth, top: Math.round(port.clientHeight * 0.8), behavior: 'instant' })
  }, users)
  await page.waitForValue('(() => {const e=document.querySelector(' + JSON.stringify(users) + ');return [e.scrollTop,e.scrollLeft]})()',
    p => p[0] > 20 && p[1] > 2, { label: 'nonzero page 3 scroll offsets' })
  const original = await geometry(page, users)
  await page.navigateViaShell('admin-site-feedback', false)
  await page.waitForValue('!!document.querySelector("[data-testid=feedback-row-open]")', Boolean)
  const firstRequest = directory.requests.length
  delayNext()
  await page.evaluate('history.back()')
  await page.waitForValue('document.querySelector(' + JSON.stringify(userButton) + ')?.textContent.trim()', s => s === 'fixture-51')
  await page.waitForValue('(() => {const e=document.querySelector(' + JSON.stringify(users) + ');return [e.scrollTop,e.scrollLeft]})()',
    p => Math.abs(original.top - p[0]) < 2 && Math.abs(original.left - p[1]) < 2, { label: 'restored top and left for the delayed page' })
  const reloads = directory.requests.slice(firstRequest).filter(r => r.path === '/api/admin/users')
  assert.equal(reloads.length, 1, 'restored query must drive the first request')
  assert.equal(reloads[0].query.page, '2')
  assert.equal(reloads[0].query.query, 'fixture-')
  rows.push({ view: 'admin-users', restored: await geometry(page, users), query: reloads[0].query, errors: [] })

  const anchor = await page.callWith(sel => {
    const pane = document.querySelector(sel), bounds = pane.getBoundingClientRect()
    // The sticky cells can remain visible while <thead> itself has scrolled above the pane.
    const top = Math.max(bounds.top + pane.clientTop, pane.querySelector('th').getBoundingClientRect().bottom)
    return [...pane.querySelectorAll('tbody [data-scroll-anchor]')].find(row => {
      const rect = row.getBoundingClientRect()
      return rect.bottom > top + 2 && rect.top < bounds.bottom
    })?.dataset.scrollAnchor
  }, users)
  assert.ok(anchor, 'identify a real row before crossing the breakpoint')
  for (const width of [767, 900]) {
    await page.emulate({ width, height: 740, touch: false, deviceScaleFactor: 1 })
    await page.waitForValue('(() => {const pane=document.querySelector(' + JSON.stringify(users) + ');const box=pane.querySelector('
      + JSON.stringify('[data-scroll-anchor="' + anchor + '"]') + ').getBoundingClientRect();const fixed=innerWidth>=768;const bounds=fixed?pane.getBoundingClientRect():{top:0,bottom:innerHeight};'
      + 'return {mode:pane.closest("[data-scroll-mode]").dataset.scrollMode,visible:box.bottom>bounds.top+1&&box.top<bounds.bottom-1}})()',
    result => result.visible && result.mode === (width < 768 ? 'document' : 'pane'), { label: 'same row ' + anchor + ' visible after resize to ' + width })
    rows.push({ width, anchor, view: 'admin-users', errors: [] })
  }
  // Leave the wide table, change only the height on another route, then remount with Back.
  await page.callWith(sel => {
    const pane = document.querySelector(sel)
    pane.scrollLeft = pane.scrollWidth
  }, users)
  const { left } = await geometry(page, users)
  assert.ok(left > 2)
  await page.navigateViaShell('admin-site-feedback', false)
  await page.waitForValue('!!document.querySelector("[data-testid=feedback-row-open]")', Boolean)
  await page.emulate({ width: 900, height: 699, touch: false, deviceScaleFactor: 1 })
  await page.evaluate('history.back()')
  await page.waitForValue('document.querySelector(' + JSON.stringify(userButton) + ')?.textContent.trim()', s => s === 'fixture-51')
  const migrated = await page.waitForValue(`(() => {
    const pane = document.querySelector(${JSON.stringify(users)})
    return { mode: pane.closest('[data-scroll-mode]').dataset.scrollMode, left: pane.scrollLeft,
      maxLeft: pane.scrollWidth - pane.clientWidth }
  })()`, result => result.mode === 'document' && result.maxLeft > 2 && Math.abs(result.left - Math.min(left, result.maxLeft)) < 2,
    { label: 'horizontal offset after Back into document mode' })
  rows.push({ view: 'admin-users', restoredAcrossModes: migrated, errors: [] })
}
