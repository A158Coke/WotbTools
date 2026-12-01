import assert from 'node:assert/strict'

// 桌面固定外壳下 window 不滚动，真正的滚动容器是 #app > .app-main；手机 / 矮窗口仍是 document。
// Measure at the scroll root origin before either sticky box has moved.
export async function assertStickyPositions(page, selectors) {
  await page.evaluate(`(() => {
    const shell = matchMedia('(min-width: 768px) and (min-height: 700px)').matches
    const main = document.querySelector('#app > .app-main')
    window.__stickyRoot = shell ? main : document.scrollingElement
    return true
  })()`)
  await page.evaluate("window.__stickyRoot.scrollTo({ top: 0, behavior: 'instant' })")
  await page.waitForValue('window.__stickyRoot.scrollTop', y => y === 0)
  const { boxes, x, y, overflow, maxScroll } = await page.callWith(names => {
    const root = window.__stickyRoot
    const rect = root.getBoundingClientRect()
    const origin = root === document.scrollingElement ? 0 : rect.top + root.clientTop
    // Aim inside the page gutter so the review pane's own scrollable content does not consume the gesture.
    const x = (root === document.scrollingElement ? document.querySelector('main').getBoundingClientRect().left : rect.left) + 4
    const y = origin + root.clientHeight / 2
    const boxes = names.map(selector => {
      const el = document.querySelector(selector)
      const style = getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      return { selector, position: style.position, naturalTop: rect.top, top: origin + parseFloat(style.top),
        height: rect.height, parentBottom: el.parentElement.getBoundingClientRect().bottom }
    })
    return { boxes, x, y, overflow: getComputedStyle(root).overflowY, maxScroll: root.scrollHeight - root.clientHeight }
  }, selectors)
  assert.ok(!['hidden', 'clip'].includes(overflow), 'sticky scrollport must allow user input')
  for (const box of boxes) {
    assert.equal(box.position, 'sticky', box.selector)
    assert.ok(box.naturalTop > box.top, box.selector + ' must start below its sticky inset')
  }
  const thresholds = boxes.map(box => box.naturalTop - box.top)
  // Scrolling past the natural tops also keeps the target identical when replaying the old inset.
  const target = Math.ceil(Math.max(...boxes.map(box => box.naturalTop), ...thresholds)) + 32
  const limit = Math.min(maxScroll, ...boxes.map(box => box.parentBottom - box.height - box.top))
  assert.ok(target + 1 < limit, 'insufficient room to pin before the parent ends: ' + JSON.stringify({ boxes, target, limit, maxScroll }))
  await page.client.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel', x, y, deltaX: 0, deltaY: target,
  }, page.sessionId)
  const scrollTop = await page.waitForValue('window.__stickyRoot.scrollTop', y => Math.abs(y - target) <= 1)
  const actual = await page.callWith(names => names.map(selector => {
    const el = document.querySelector(selector)
    const rect = el.getBoundingClientRect()
    return { top: rect.top, parentClearance: el.parentElement.getBoundingClientRect().bottom - rect.bottom }
  }), selectors)
  for (const [i, box] of boxes.entries()) {
    assert.ok(scrollTop > thresholds[i] && actual[i].parentClearance > 1, box.selector + ' must be pinned before its parent ends')
    assert.ok(Math.abs(actual[i].top - box.top) <= 1, box.selector + ' expected top ' + box.top + ', got ' + actual[i].top)
  }
  return { boxes, thresholds, maxScroll, target, scrollTop, actual }
}
