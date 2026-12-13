import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { findChrome, launchChromeForCdp } from './browser-chrome.mjs'
import { Page } from './browser-page.mjs'
import { startFixtureServer } from './browser-fixtures/fixture-server.mjs'
import { startFixtureAssetPack } from './browser-fixtures/fixture-asset-pack.mjs'

const NATION = 'ussr'
const NODE_W = 216
const NODE_H = 96
const ROWS = 10
const COLS = 4

function fixtureTechTree() {
  const nodes = []
  const edges = []
  const tankCache = {}
  let tankId = 9100
  for (let y = 1; y <= ROWS; y++) {
    for (let x = 1; x <= COLS; x++) {
      const stem = `Fixture_${y}_${x}`
      const id = tankId++
      nodes.push({ stem, tankId: id, tier: y, x, y })
      tankCache[id] = {
        id, name: `Fixture ${y}-${x}`, tier: y, nation: NATION, type: 'mediumTank',
        is_premium: x === 2, is_collector: x === 1,
      }
      if (x > 1) edges.push({ from: `Fixture_${y}_${x - 1}`, to: stem, cost: { xp: 1000 * x } })
    }
  }
  tankCache[9200] = { id: 9200, name: 'Fixture China', tier: 8, nation: 'china', type: 'heavyTank', is_premium: false, is_collector: true }
  return {
    tree: { meta: { nation: NATION, premiumRows: 1 }, nodes, pending: [], edges },
    tankCache,
  }
}

const { tree, tankCache } = fixtureTechTree()

const SCENARIOS = [
  { name: 'phone-390x844', width: 390, height: 844, touch: true, portrait: true },
  { name: 'phone-360x640', width: 360, height: 640, touch: true, portrait: true },
  { name: 'phone-landscape-740x360', width: 740, height: 360, touch: true, compact: false, landscape: true },
  { name: 'tablet-768x1024', width: 768, height: 1024, touch: true, compact: false },
  { name: 'mouse-850x760', width: 850, height: 760, touch: false, compact: false },
  { name: 'desktop-1440x900', width: 1440, height: 900, touch: false, compact: false },
]

const CATALOG_SCENARIOS = [
  { name: 'catalog-desktop', width: 1440, height: 900, touch: false, mode: 'inline' },
  { name: 'catalog-tablet-menu', width: 1024, height: 768, touch: false, mode: 'menu', profile: 'winter', locale: 'ru' },
  { name: 'catalog-phone-inline', width: 390, height: 844, touch: true, mode: 'compact', rotate: true },
  { name: 'catalog-short-landscape', width: 844, height: 390, touch: true, mode: 'compact' },
]

async function catalogState(page, category, ids) {
  await page.waitForValue(`new URLSearchParams(location.search).get('category')`, value => value === category, { label: `category URL ${category}` })
  await page.waitForValue(`Array.from(document.querySelectorAll('[data-testid="tank-card"]'), card => card.dataset.tankId)`, value => JSON.stringify(value) === JSON.stringify(ids), { label: `catalog results ${ids}` })
}

async function assertCatalogIcons(page) {
  await page.waitFor(() => [...document.querySelectorAll('.catalog-icon img')].every(image => image.complete && image.naturalWidth > 0), { label: 'catalog icon images loaded' })
  const icons = await page.probe(() => [...document.querySelectorAll('.catalog-icon-crop')].map(crop => {
    const image = crop.querySelector('img')
    const rect = crop.getBoundingClientRect()
    const imageRect = image.getBoundingClientRect()
    return {
      source: image.currentSrc,
      width: rect.width,
      height: rect.height,
      expectedCropAspect: Number(getComputedStyle(crop).getPropertyValue('--catalog-image-aspect')),
      imageAspect: imageRect.width / imageRect.height,
      naturalAspect: image.naturalWidth / image.naturalHeight,
    }
  }))
  assert.ok(icons.some(icon => icon.source.includes('flag_tank-tree_china')), 'CN filter asset is present')
  assert.ok(icons.some(icon => icon.source.includes('flag_tank-tree_ussr')), 'client USSR icon is present')
  for (const icon of icons.filter(icon => icon.width > 0 && icon.height > 0)) {
    assert.ok(Math.abs(icon.width / icon.height - icon.expectedCropAspect) < 0.03, `visible icon crop distorted: ${icon.source}`)
    assert.ok(Math.abs(icon.imageAspect - icon.naturalAspect) < 0.03, `source image distorted: ${icon.source}`)
  }
}

async function saveCatalogScreenshot(page, name) {
  const directory = fileURLToPath(new URL('../../tmp/issue-973-catalog/', import.meta.url))
  await mkdir(directory, { recursive: true })
  const { data } = await page.client.send('Page.captureScreenshot', { format: 'png' }, page.sessionId)
  await writeFile(`${directory}/${name}.png`, Buffer.from(data, 'base64'))
}

async function nationKeyboardNavigation(page) {
  const visibleSelection = () => {
    const tabs = document.querySelector('.tt-tabs').getBoundingClientRect()
    const selected = document.querySelector('.tt-tabs [aria-selected="true"]').getBoundingClientRect()
    return selected.left >= tabs.left - 1 && selected.right <= tabs.right + 1
  }
  assert.equal(await page.probe(visibleSelection), true, 'initial URL nation is visible in horizontal navigation')
  await page.callWith(() => document.querySelector('.tt-tabs [aria-selected="true"]').focus())
  const press = async (key, code, virtualCode) => {
    for (const type of ['keyDown', 'keyUp']) {
      await page.client.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: virtualCode, ...(type === 'keyDown' && key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) }, page.sessionId)
    }
  }
  await press('End', 'End', 35)
  await page.waitFor(() => document.activeElement?.dataset.nation === 'european', { label: 'End focuses final nation' })
  assert.equal(await page.evaluate(`new URLSearchParams(location.search).get('nation')`), NATION, 'focus movement alone preserves selected nation')
  assert.equal(await page.evaluate(`document.querySelectorAll('.tt-tabs [tabindex="0"]').length`), 1, 'only focused nation is in the tab order')
  await press('Enter', 'Enter', 13)
  await page.waitForValue(`new URLSearchParams(location.search).get('nation')`, value => value === 'european', { label: 'Enter activates focused nation' })
  assert.equal(await page.probe(visibleSelection), true, 'newly selected nation stays in view')
  assert.equal(await page.evaluate(`document.querySelectorAll('.tt-tabs [tabindex="0"]').length`), 1, 'activation keeps one tab stop')
  await press('Home', 'Home', 36)
  await press('Enter', 'Enter', 13)
  await page.waitForValue(`new URLSearchParams(location.search).get('nation')`, value => value === NATION, { label: 'Home and Enter restore first nation' })
  await page.waitForValue('document.querySelectorAll(".tt-cell").length', count => count >= ROWS * COLS, { label: 'USSR tree restored after keyboard navigation' })
}

async function assertCatalogMenu(page, trigger) {
  const layout = await page.callWith(selector => {
    const panel = document.querySelector('.catalog-select')
    const trigger = document.querySelector(selector)
    return { background: getComputedStyle(panel).backgroundColor, panelWidth: panel.getBoundingClientRect().width, triggerWidth: trigger.getBoundingClientRect().width }
  }, trigger)
  assert.notEqual(layout.background, 'rgba(0, 0, 0, 0)', 'menu surface must be opaque')
  assert.notEqual(layout.background, 'transparent', 'menu surface must be opaque')
  assert.ok(layout.panelWidth >= layout.triggerWidth - 1, 'menu must be at least as wide as its trigger')
}

async function assertCatalogControls(page, label) {
  await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
  await page.animationsSettled()
  await page.waitFor(() => [...document.querySelectorAll('.tank-catalog-menu .segmented-indicator')]
    .every(indicator => getComputedStyle(indicator).transform === 'none'), { label: 'catalog selection projection settled' })
  const clipped = await page.probe(() => [...document.querySelectorAll('.tank-catalog-menu button, .tank-catalog-menu summary, .tank-catalog-menu select')].filter(element => {
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return false
    const field = element.closest('.tp-field')?.getBoundingClientRect()
    return rect.left < -1 || rect.right > innerWidth + 1 || element.scrollWidth > element.clientWidth + 1
      || (field && (rect.left < field.left - 1 || rect.right > field.right + 1))
  }).map(element => ({ text: element.textContent, width: element.clientWidth, scrollWidth: element.scrollWidth,
    indicators: [...element.querySelectorAll('.segmented-indicator')].map(indicator => getComputedStyle(indicator).transform) })))
  assert.deepEqual(clipped, [], `${label}: filter controls fit their fields and remain reachable`)
}

async function catalogScenario(page, scenario) {
  await page.waitForValue('document.querySelectorAll("[data-testid=tank-card]").length', count => count === 1, { label: `${scenario.name}: catalog ready` })
  await catalogState(page, 'collector', ['9128'])
  await page.animationsSettled()
  await assertCatalogControls(page, `${scenario.name} initial collector`)

  if (scenario.mode === 'inline') {
    assert.equal(await page.evaluate('document.querySelector("#tp-category [data-value=collector]")?.getAttribute("aria-checked")'), 'true')
    await assertCatalogIcons(page)
    await saveCatalogScreenshot(page, scenario.name)
    await page.tapSelector('#tp-category [data-value=premium]', false)
    await catalogState(page, 'premium', ['9129'])
    await page.tapSelector('#tp-category [data-value=collector]', false)
    await page.tapSelector('#tp-nation [data-value=china]', false)
    await catalogState(page, 'collector', ['9200'])
    assert.equal(await page.evaluate(`new URLSearchParams(location.search).get('nation')`), 'china')
  } else if (scenario.mode === 'menu') {
    await page.tapSelector('#tp-nation', false)
    await page.waitFor(() => !!document.querySelector('[role="option"][data-state="checked"]'), { label: 'nation menu open' })
    await assertCatalogMenu(page, '#tp-nation')
    await assertCatalogIcons(page)
    await saveCatalogScreenshot(page, scenario.name)
    await page.client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, page.sessionId)
    await page.client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, page.sessionId)
    await page.waitFor(() => !document.querySelector('[role="option"]'), { label: 'nation menu closes on Escape' })
    assert.equal(await page.evaluate('document.activeElement?.id'), 'tp-nation', 'Escape returns focus to nation trigger')
    await page.tapSelector('#tp-category', false)
    await page.waitFor(() => !!document.querySelector('.catalog-select [role="option"]'), { label: 'category menu open' })
    await assertCatalogMenu(page, '#tp-category')
    await page.tapSelector('[role="option"][data-value=premium]', false)
    await catalogState(page, 'premium', ['9129'])
  } else {
    assert.equal(await page.evaluate('!!document.querySelector("[data-testid=tank-filters-primary] #tp-nation")'), true, `${scenario.name}: primary inline nation trigger visible without opening a sheet`)
    assert.equal(await page.evaluate('!!document.querySelector("[role=dialog]")'), false, `${scenario.name}: no modal filter sheet`)
    await page.tapSelector('#tp-nation')
    await page.waitFor(() => !!document.querySelector('.catalog-select [role="option"]'), { label: 'compact primary nation menu open' })
    await assertCatalogMenu(page, '#tp-nation')
    await assertCatalogIcons(page)
    await page.client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, page.sessionId)
    await page.client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, page.sessionId)
    await page.waitFor(() => !document.querySelector('[role="option"]'), { label: 'compact nation menu closes on Escape' })
    await page.tapSelector('[data-testid=tank-search]')
    await page.client.send('Input.insertText', { text: 'Fixture' }, page.sessionId)
    await page.waitForValue(`new URLSearchParams(location.search).get('q')`, value => value === 'Fixture', { label: 'search committed' })
    await page.tapSelector('[data-testid=filter-toggle]')
    await page.waitFor(() => !!document.querySelector('[data-testid="tank-filters"] #tp-category'), { label: 'inline secondary filters expanded' })
    assert.equal(await page.evaluate('!!document.querySelector("[role=dialog]")'), false, `${scenario.name}: expanding secondary filters keeps inline layout without dialog`)
    assert.equal(await page.evaluate('document.querySelectorAll("[data-testid=tank-card]").length > 0'), true, `${scenario.name}: results stay visible while secondary filters are open`)
    await page.tapSelector('#tp-category')
    await page.waitFor(() => !!document.querySelector('.catalog-select [role="option"]'), { label: 'compact category menu open' })
    await assertCatalogMenu(page, '#tp-category')
    await page.tapSelector('[role="option"][data-value=premium]')
    await catalogState(page, 'premium', ['9129'])
    await saveCatalogScreenshot(page, scenario.name)
    if (scenario.rotate) {
      await page.emulate({ width: 844, height: 390, touch: true })
      await page.animationsSettled()
      assert.equal(await page.evaluate('document.querySelector("[data-testid=tank-search]").value'), 'Fixture')
      await catalogState(page, 'premium', ['9129'])
    }
    await page.tapSelector('[data-testid=filter-toggle]')
    await page.waitFor(() => !document.querySelector('[data-testid="tank-filters"]'), { label: 'inline secondary filters collapsed' })
    await catalogState(page, 'premium', ['9129'])
    assert.equal(await page.evaluate('document.querySelector("[data-testid=tank-search]").value'), 'Fixture')
    if (scenario.rotate) {
      await page.tapSelector('[data-testid=filter-toggle]')
      await page.waitFor(() => !!document.querySelector('[data-testid="tank-filters"]'), { label: 'secondary filters re-expanded before rotation' })
      await page.emulate({ width: 1440, height: 900, touch: false })
      await page.waitFor(() => !!document.querySelector('#tp-category [data-value=premium]'), { label: 'rotates cleanly into wide inline bar' })
      await catalogState(page, 'premium', ['9129'])
      assert.equal(await page.evaluate('document.querySelector("[data-testid=tank-search]").value'), 'Fixture')
    }
  }
  assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, `${scenario.name}: no horizontal overflow`)
  await assertCatalogControls(page, scenario.name)
  if (scenario.profile) {
    assert.equal(await page.evaluate('document.documentElement.dataset.uiProfile'), scenario.profile, 'requested UI profile is active')
    assert.equal(await page.evaluate('document.documentElement.dataset.theme'), 'light', 'winter renders the light theme')
    assert.equal(await page.evaluate('document.documentElement.lang'), scenario.locale, 'requested language is active')
  }
}

function layoutProbe() {
  const rect = (element) => {
    if (!element) return null
    const r = element.getBoundingClientRect()
    return {
      top: Math.round(r.top * 10) / 10,
      bottom: Math.round(r.bottom * 10) / 10,
      left: Math.round(r.left * 10) / 10,
      right: Math.round(r.right * 10) / 10,
      width: Math.round(r.width * 10) / 10,
      height: Math.round(r.height * 10) / 10,
    }
  }
  const q = selector => document.querySelector(selector)
  const scroll = q('.tt-scroll')
  const ruler = q('.tt-ruler')
  const header = q('.tt-header')
  const tabs = q('.tt-tabs')
  const body = q('.tt-body')
  const bodyRect = rect(body)
  const rawW = Number(q('.tt-edges')?.getAttribute('width') || 0)
  const scale = bodyRect && rawW > 0 ? Math.round((bodyRect.width / rawW) * 1000) / 1000 : null
  const icon = q('.tt-cell[data-testid="techtree-cell-Fixture_10_1"] .tt-card-icon')
  const coverImg = icon?.querySelector('.tank-cover-flag img')
  const zoomButtons = ['techtree-zoom-out', 'techtree-zoom-reset', 'techtree-zoom-in', 'techtree-zoom-fit'].map(id => {
    const el = q(`[data-testid="${id}"]`)
    const r = rect(el)
    return {
      id,
      rect: r,
      visible: !!r && r.width > 0 && r.height > 0 && r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1,
    }
  })
  return {
    viewport: { width: innerWidth, height: innerHeight },
    document: {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    },
    header: rect(header),
    banner: !!q('.techtree .showcase-hero'),
    title: rect(header?.querySelector('h1')),
    tankopedia: rect(header?.querySelector('[data-testid="techtree-tankopedia"]')),
    tabs: rect(tabs),
    tabRows: tabs ? new Set([...tabs.children].map((element) => Math.round(element.getBoundingClientRect().top))).size : null,
    grid: !!q('[data-testid="techtree-grid"]'),
    scroll: scroll ? {
      ...rect(scroll),
      clientTop: scroll.clientTop,
      clientLeft: scroll.clientLeft,
      clientWidth: scroll.clientWidth,
      clientHeight: scroll.clientHeight,
      scrollWidth: scroll.scrollWidth,
      scrollHeight: scroll.scrollHeight,
    } : null,
    sizer: rect(q('.tt-stage-sizer')),
    body: bodyRect,
    scale,
    fitMode: q('[data-testid="techtree-zoom-fit"]')?.dataset.fitMode ?? null,
    ruler: rect(ruler),
    tabBar: !!q('[data-testid="app-tab-bar"]'),
    cells: document.querySelectorAll('.tt-cell').length,
    edges: document.querySelectorAll('path.tt-edge').length,
    tierRows: document.querySelectorAll('.tt-tier-row').length,
    iconFrame: rect(icon),
    // 坦克图是 .tt-card-icon 的直接子元素；:scope 避免命中 TankCoverNation 的布旗 img。
    iconImage: rect(icon?.querySelector(':scope > img')),
    iconCoverLoaded: !!coverImg && coverImg.complete && coverImg.naturalWidth > 0,
    typeFilter: rect(q('[data-testid="techtree-type-filter"]')),
    zoomControls: rect(q('[data-testid="techtree-zoom-controls"]')),
    zoomButtons,
    smallestCell: [...document.querySelectorAll('.tt-cell')].reduce((min, el) => { const r = el.getBoundingClientRect(); return Math.min(min, r.height, r.width) }, Infinity),
  }
}

function assertScenario(scenario, layout) {
  const label = scenario.name
  assert.equal(layout.grid, true, `${label}: 必须渲染统一拓扑画布 techtree-grid`)
  assert.equal(layout.tierRows, 0, `${label}: 不得渲染已废除的竖屏无连线列表（tierRows=${layout.tierRows}）`)
  assert.equal(layout.typeFilter, null, `${label}: 不得渲染已废除的车种筛选条`)
  assert.ok(layout.cells >= ROWS * COLS, `${label}: 科技树未完整渲染（cells=${layout.cells}）`)
  assert.ok(layout.edges > 0, `${label}: 缺少 SVG 研发连线 path.tt-edge（edges=${layout.edges}）`)
  assert.equal(layout.banner, false, `${label}: 科技树不渲染装饰横幅`)
  assert.ok(layout.header.height <= 60, `${label}: 标题栏应为单行（height=${layout.header.height}）`)
  assert.ok(layout.title && layout.tankopedia && layout.title.right <= layout.tankopedia.left,
    `${label}: 标题与百科入口应并排且互不重叠`)
  assert.ok(layout.scroll, `${label}: 缺少树滚动区`)
  const visibleHeight = Math.min(layout.scroll.bottom, layout.viewport.height) - layout.scroll.top
  assert.ok(visibleHeight >= layout.viewport.height * .52,
    `${label}: 首屏树图可见高度不足（height=${visibleHeight}）`)
  if (!scenario.landscape) {
    const minimum = layout.viewport.height * (scenario.portrait ? 0.5 : 0.65)
    assert.ok(layout.scroll.height >= minimum,
      `${label}: 树滚动区只有 ${layout.scroll.height}px（应至少 ${minimum}px）`)
  }
  assert.equal(layout.tabBar, false, `${label}: 外壳不得渲染底部 Tab 栏（L1）`)
  assert.ok(
    layout.document.scrollWidth <= layout.viewport.width,
    `${label}: 页面横向溢出（scrollWidth=${layout.document.scrollWidth} > ${layout.viewport.width}）`,
  )
  assert.ok(layout.smallestCell >= 44, `${label}: 节点触控尺寸不足 44×44（${layout.smallestCell}px）`)
  assert.ok(layout.zoomControls, `${label}: 缺少缩放控制栏 techtree-zoom-controls`)
  for (const button of layout.zoomButtons) {
    assert.equal(button.visible, true, `${label}: 缩放按钮 ${button.id} 不可见或超出视口`)
    assert.ok(
      button.rect.width >= 44 && button.rect.height >= 44,
      `${label}: 缩放按钮 ${button.id} 触控尺寸不足 44×44（${button.rect.width}×${button.rect.height}）`,
    )
  }
  assert.ok(layout.ruler, `${label}: 缺少等级条`)
  assert.ok(
    layout.ruler.bottom <= layout.scroll.bottom + 1,
    `${label}: 等级条超出滚动视口（ruler.bottom=${layout.ruler.bottom}, scroll.bottom=${layout.scroll.bottom}）`,
  )
  assert.ok(
    layout.ruler.top >= layout.scroll.top - 1,
    `${label}: 等级条跑到滚动视口上方（ruler.top=${layout.ruler.top}, scroll.top=${layout.scroll.top}）`,
  )
  const visibleBottom = layout.scroll.top + layout.scroll.clientTop + layout.scroll.clientHeight
  assert.ok(Math.abs(layout.ruler.bottom - visibleBottom) <= 1,
    `${label}: 等级条应贴合树视口底部（${layout.ruler.bottom} ≠ ${visibleBottom}）`)
  if (scenario.portrait) {
    assert.equal(layout.tabRows, 1, `${label}: 国别页签必须单行横滑（rows=${layout.tabRows}）`)
    assert.ok(
      layout.scale != null && layout.scale < 1 && layout.scale >= 0.6,
      `${label}: 竖屏初始缩放应为适度缩放（scale=${layout.scale}）`,
    )
    assert.equal(layout.iconCoverLoaded, true, `${label}: 节点封面布旗未加载`)
    assert.ok(layout.iconImage && layout.iconFrame, `${label}: 缺少节点图标盒或图标`)
    for (const key of ['top', 'bottom', 'left', 'right', 'width', 'height']) {
      assert.ok(
        Math.abs(layout.iconImage[key] - layout.iconFrame[key]) <= 1,
        `${label}: 缩放态无裁剪封面图 ${key} 偏差超 1px（${layout.iconImage[key]} vs ${layout.iconFrame[key]}）`,
      )
    }
  } else {
    assert.ok(
      layout.scale != null && Math.abs(layout.scale - 1) <= 0.01,
      `${label}: 非竖屏初始缩放应为 100%（scale=${layout.scale}）`,
    )
  }
  if (scenario.landscape) {
    assert.ok(
      layout.scroll.height >= NODE_H * 2,
      `${label}: 矮横屏树视口只有 ${layout.scroll.height}px（应至少 ${NODE_H * 2}px）`,
    )
  }
}

async function assertScrollMatchesScaledTree(page, label) {
  const bounds = await page.probe(() => {
    const scroll = document.querySelector('.tt-scroll')
    const sizer = document.querySelector('.tt-stage-sizer')
    const body = document.querySelector('.tt-body')
    const ruler = document.querySelector('.tt-ruler')
    const bodyRect = body.getBoundingClientRect()
    const rulerRect = ruler.getBoundingClientRect()
    const prevLeft = scroll.scrollLeft
    const prevTop = scroll.scrollTop

    scroll.scrollLeft = scroll.scrollWidth
    scroll.scrollTop = scroll.scrollHeight
    const endScrollRect = scroll.getBoundingClientRect()
    const endBodyRect = body.getBoundingClientRect()
    const endRulerRect = ruler.getBoundingClientRect()
    const maxScrollLeft = scroll.scrollWidth - scroll.clientWidth
    const maxScrollTop = scroll.scrollHeight - scroll.clientHeight

    // 校验边缘卡片（连同 4px 焦点环余量）与边缘连线箭头完整落在 sizer 裁切边界内
    const sizerRect = sizer.getBoundingClientRect()
    const firstCard = document.querySelector('[data-testid="techtree-cell-Fixture_1_1"] .tt-card')?.getBoundingClientRect()
    const lastCard = document.querySelector('[data-testid="techtree-cell-Fixture_10_4"] .tt-card')?.getBoundingClientRect()
    const edges = [...document.querySelectorAll('path.tt-edge')].map(el => el.getBoundingClientRect())
    const edgeOutOfSizer = edges.some(r =>
      r.left < sizerRect.left - 1 || r.right > sizerRect.right + 1
      || r.top < sizerRect.top - 1 || r.bottom > sizerRect.bottom + 1,
    )

    scroll.scrollLeft = prevLeft
    scroll.scrollTop = prevTop
    const scrollRight = endScrollRect.left + scroll.clientLeft + scroll.clientWidth
    return {
      clientWidth: scroll.clientWidth,
      clientHeight: scroll.clientHeight,
      scrollWidth: scroll.scrollWidth,
      scrollHeight: scroll.scrollHeight,
      bodyWidth: bodyRect.width,
      bodyHeight: bodyRect.height,
      rulerHeight: rulerRect.height,
      maxScrollLeft,
      maxScrollTop,
      endRightGap: Math.round((scrollRight - endBodyRect.right) * 10) / 10,
      endBottomGap: Math.round((endRulerRect.top - endBodyRect.bottom) * 10) / 10,
      firstCardMarginOk: !!firstCard && firstCard.left - sizerRect.left >= 4 && firstCard.top - sizerRect.top >= 4,
      lastCardMarginOk: !!lastCard && sizerRect.right - lastCard.right >= 4 && sizerRect.bottom - lastCard.bottom >= 4,
      edgeOutOfSizer,
      smallestCell: [...document.querySelectorAll('.tt-cell')].reduce((min, el) => {
        const r = el.getBoundingClientRect()
        return Math.min(min, r.height, r.width)
      }, Infinity),
    }
  })

  const expectedMaxW = Math.max(bounds.clientWidth, Math.ceil(bounds.bodyWidth)) + 2
  const expectedMaxH = Math.max(bounds.clientHeight, Math.ceil(bounds.bodyHeight + bounds.rulerHeight)) + 2
  assert.ok(
    bounds.scrollWidth <= expectedMaxW,
    `${label}: 缩小后横向滚动范围仍被未缩放画布撑大（scrollWidth=${bounds.scrollWidth} > expectedMaxW=${expectedMaxW}）`,
  )
  assert.ok(
    bounds.scrollHeight <= expectedMaxH,
    `${label}: 缩小后纵向滚动范围仍被未缩放画布撑大（scrollHeight=${bounds.scrollHeight} > expectedMaxH=${expectedMaxH}）`,
  )
  if (bounds.maxScrollLeft > 2) {
    assert.ok(Math.abs(bounds.endRightGap) <= 2, `${label}: 滚到最右侧时画布右缘留白过大（gap=${bounds.endRightGap}px）`)
  }
  if (bounds.maxScrollTop > 2) {
    assert.ok(Math.abs(bounds.endBottomGap) <= 2, `${label}: 滚到最底部时画布与等级标尺间留白过大（gap=${bounds.endBottomGap}px）`)
  }
  assert.equal(bounds.firstCardMarginOk && bounds.lastCardMarginOk, true, `${label}: 边缘卡片焦点环安全留白被 sizer 裁切`)
  assert.equal(bounds.edgeOutOfSizer, false, `${label}: SVG 研发连线箭头超出 sizer 裁剪边界`)
  assert.ok(bounds.smallestCell >= 44, `${label}: 当前缩放态节点触控尺寸跌破 44×44（${bounds.smallestCell}px）`)
  return bounds
}

async function assertZoomControls(page, scenario) {
  const label = scenario.name
  const bodyWidth = () => page.evaluate("Math.round(document.querySelector('.tt-body').getBoundingClientRect().width * 10) / 10")
  const assertNoOverflow = async (step) => {
    const overflow = await page.evaluate('document.documentElement.scrollWidth > innerWidth')
    assert.equal(overflow, false, `${label} (${step}): 缩放后出现页面横向溢出`)
  }
  const initialWidth = await bodyWidth()

  // 初始缩放态即验证滚动范围跟随实际树尺寸
  await assertScrollMatchesScaledTree(page, `${label} initial-zoom`)

  const expectedFitMode = scenario.portrait ? 'min' : 'fit'
  assert.equal(
    await page.evaluate("document.querySelector('[data-testid=\"techtree-zoom-fit\"]')?.dataset.fitMode"),
    expectedFitMode,
    `${label}: fit 按钮语义应为 ${expectedFitMode}`,
  )

  await page.tapSelector('[data-testid="techtree-zoom-fit"]', scenario.touch)
  await page.waitForValue(
    "document.querySelector('.tt-body').getBoundingClientRect().width",
    width => width < initialWidth - 10,
    { label: `${label}: zoom-fit reduces canvas width` },
  )
  await assertNoOverflow('zoom-fit')
  const fitBounds = await assertScrollMatchesScaledTree(page, `${label} zoom-fit`)
  if (expectedFitMode === 'min') {
    assert.equal(
      await page.evaluate("document.querySelector('[data-testid=\"techtree-zoom-out\"]')?.disabled"),
      true,
      `${label}: 缩到可交互最小时缩小按钮应禁用`,
    )
    assert.ok(fitBounds.maxScrollLeft > 0 || fitBounds.maxScrollTop > 0, `${label}: 缩到最小时保留平移浏览能力`)
  } else {
    assert.ok(
      fitBounds.scrollWidth <= fitBounds.clientWidth + 2 && fitBounds.scrollHeight <= fitBounds.clientHeight + 2,
      `${label}: fit 模式点击适应全树后应真实完整放入视口（${JSON.stringify(fitBounds)}）`,
    )
  }

  await page.tapSelector('[data-testid="techtree-zoom-reset"]', scenario.touch)
  await page.waitForValue(
    "document.querySelector('.tt-body').getBoundingClientRect().width",
    width => Math.abs(width - COLS * NODE_W) <= 1.5,
    { label: `${label}: zoom-reset restores 100% width` },
  )
  await assertNoOverflow('zoom-reset')

  await page.tapSelector('[data-testid="techtree-zoom-in"]', scenario.touch)
  await page.waitForValue(
    "document.querySelector('.tt-body').getBoundingClientRect().width",
    width => width > COLS * NODE_W + 10,
    { label: `${label}: zoom-in enlarges canvas width` },
  )
  await assertNoOverflow('zoom-in')

  await page.tapSelector('[data-testid="techtree-zoom-out"]', scenario.touch)
  await page.waitForValue(
    "document.querySelector('.tt-body').getBoundingClientRect().width",
    width => Math.abs(width - COLS * NODE_W) <= 1.5,
    { label: `${label}: zoom-out restores 100% width` },
  )
  await assertNoOverflow('zoom-out')
}

async function assertMousePan(page) {
  const point = await page.probe(() => {
    const grid = document.querySelector('.tt-scroll')
    grid.scrollIntoView({ block: 'start' })
    const cell = grid.querySelector('button.tt-cell').getBoundingClientRect()
    return { x: cell.x + cell.width / 2, y: cell.y + cell.height / 2 }
  })
  const send = (type, x, y, buttons) => page.client.send('Input.dispatchMouseEvent',
    { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons, clickCount: 1 }, page.sessionId)
  await send('mousePressed', point.x, point.y, 1)
  await send('mouseMoved', point.x - 80, point.y - 40, 1)
  await page.waitFor(() => document.querySelector('.tt-scroll.is-panning')?.scrollLeft > 0
    && document.querySelector('.tt-scroll').scrollTop > 0)
  await send('mouseReleased', point.x - 80, point.y - 40, 0)
  assert.equal(await page.evaluate("new URLSearchParams(location.search).get('view')"), 'agent-techtree')
  await page.tapSelector('[data-testid="techtree-cell-Fixture_1_1"]', false)
  await page.waitFor(() => new URLSearchParams(location.search).get('view') === 'agent-tankopedia')
}

async function assertShortTreeCentered(page, origin, assets) {
  await page.goto(`${origin}/?view=agent-techtree&nation=china&assets=${encodeURIComponent(assets)}`)
  await page.waitFor(() => document.querySelectorAll('.tt-body .tt-cell').length === 1)
  const layout = await page.probe(() => {
    const viewport = document.querySelector('.tt-scroll').getBoundingClientRect()
    const body = document.querySelector('.tt-body').getBoundingClientRect()
    const ruler = document.querySelector('.tt-ruler').getBoundingClientRect()
    const level = document.querySelector('.tt-ruler-cell').getBoundingClientRect()
    return {
      horizontal: (body.left + body.right - viewport.left - viewport.right) / 2,
      vertical: (body.top + body.bottom - viewport.top - ruler.top) / 2,
      aligned: Math.abs((body.left + body.right - level.left - level.right) / 2),
      footer: viewport.bottom - ruler.bottom,
    }
  })
  assert.ok(Object.values(layout).every(value => Math.abs(value) <= 1), JSON.stringify(layout))
}

const { server, origin } = await startFixtureServer()
const topVehicle = tree.nodes.find(node => node.stem === 'Fixture_10_1')
const catalogSources = JSON.parse(readFileSync(
  fileURLToPath(new URL('../src/assets/tank-catalog/sources.json', import.meta.url)), 'utf8'))
const catalogRoutes = {}
for (const asset of Object.values(catalogSources.assets)) {
  if (!asset.remote) continue
  const [width, height] = asset.canvas
  catalogRoutes[asset.remote] = {
    type: 'image/svg+xml',
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#789"/></svg>`,
  }
}
const assets = await startFixtureAssetPack({
  tankCache,
  extraRoutes: {
    ...catalogRoutes,
    [`/research/tech_tree/${NATION}.json`]: { type: 'application/json', body: JSON.stringify(tree) },
    '/research/tech_tree/china.json': { type: 'application/json', body: JSON.stringify({
      meta: { nation: 'china' }, nodes: [{ stem: 'Fixture_China', tankId: 9200, tier: 1, x: 1, y: 1 }], pending: [], edges: [],
    }) },
    '/tank_images/crops.json': { type: 'application/json', body: '{}' },
    [`/tank_images/${topVehicle.tankId}.webp`]: {
      type: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="128"><rect width="256" height="128"/></svg>',
    },
  },
})
const chrome = findChrome()
const cdp = await launchChromeForCdp(chrome, { extraArgs: ['--disable-background-timer-throttling'] })
const failures = []
try {
  for (const scenario of SCENARIOS) {
    const { targetId, sessionId } = await cdp.openPage()
    const page = new Page(cdp.client, sessionId)
    try {
      await page.enable()
      await page.emulate(scenario)
      if (scenario.name === 'desktop-1440x900') {
        let paused
        cdp.client.on('Fetch.requestPaused', (req, owner) => { if (owner === sessionId) paused = req.requestId })
        await cdp.client.send('Fetch.enable', { patterns: [{ urlPattern: `*/research/tech_tree/${NATION}.json` }] }, sessionId)
        await cdp.client.send('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('wotb-lang', 'en')" }, sessionId)
        await cdp.client.send('Page.navigate', { url: `${origin}/?view=agent-techtree&nation=${NATION}&assets=${encodeURIComponent(assets.origin)}` }, sessionId)
        await page.waitForValue("document.querySelector('.tt-status')?.textContent", value => value === 'Loading the tech tree…')
        assert.ok(paused, 'real tree request held while translated status is visible')
        await cdp.client.send('Fetch.continueRequest', { requestId: paused }, sessionId)
        await cdp.client.send('Fetch.disable', {}, sessionId)
      } else {
        await page.goto(`${origin}/?view=agent-techtree&nation=${NATION}&assets=${encodeURIComponent(assets.origin)}`)
      }
      await page.waitForValue(
        'document.querySelectorAll(".tt-cell").length',
        count => count >= ROWS * COLS,
        { timeout: 30_000, label: `${scenario.name}: tech tree rendered` },
      )
      await page.animationsSettled()
      // 封面布旗（TankCoverNation）是 .tt-card-icon 里第一个 img；坦克图取直接子 img，
      // fixture 坦克贴图 256×128、布旗画布 1024×512，两者都要等到加载完成再探针。
      await page.waitFor(() => {
        const img = document.querySelector('[data-testid="techtree-cell-Fixture_10_1"] .tank-cover-flag img')
        return !!img && img.complete && img.naturalWidth > 0
      }, { label: `${scenario.name}: cover flag loaded` })
      if (scenario.portrait) {
        await page.waitFor(() => document.querySelector('[data-testid="techtree-cell-Fixture_10_1"] .tt-card-icon > img')?.naturalWidth === 256,
          { label: `${scenario.name}: fixture cover loaded` })
      }
      const layout = await page.probe(layoutProbe)
      assertScenario(scenario, layout)
      if (scenario.portrait || scenario.name === 'tablet-768x1024') await assertZoomControls(page, scenario)
      if (scenario.name === 'phone-390x844') await nationKeyboardNavigation(page)
      if (scenario.name === 'mouse-850x760') await assertMousePan(page)
      if (scenario.name === 'desktop-1440x900') await assertShortTreeCentered(page, origin, assets.origin)
      console.log(`[browser-techtree-layout] ${scenario.name} PASS ${JSON.stringify({
        header: layout.header.height,
        tabs: layout.tabRows,
        scroll: layout.scroll.height,
        rulerBottom: layout.ruler?.bottom ?? null,
        scale: layout.scale,
        edges: layout.edges,
      })}`)


    } catch (error) {
      failures.push(`${scenario.name}: ${error.message}; ${(await page.diagnose()).join('; ')}`)
    } finally {
      try { await cdp.client.send('Target.closeTarget', { targetId }) } catch { /* page already gone */ }
    }
  }
  for (const scenario of CATALOG_SCENARIOS) {
    const { targetId, sessionId } = await cdp.openPage()
    const page = new Page(cdp.client, sessionId)
    try {
      await page.enable()
      await page.emulate(scenario)
      await cdp.client.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('wotb-ui-profile',${JSON.stringify(scenario.profile ?? 'summer')});localStorage.setItem('wotb-lang',${JSON.stringify(scenario.locale ?? 'zh')});` }, sessionId)
      await page.goto(`${origin}/?view=agent-tankopedia&nation=${NATION}&tier=8&category=collector&assets=${encodeURIComponent(assets.origin)}`)
      await catalogScenario(page, scenario)
      console.log(`[browser-techtree-layout] ${scenario.name} PASS`)
    } catch (error) {
      failures.push(`${scenario.name}: ${error.message}; ${(await page.diagnose()).join('; ')}`)
    } finally {
      try { await cdp.client.send('Target.closeTarget', { targetId }) } catch { /* page already gone */ }
    }
  }
} finally {
  await cdp.close()
  await assets.close()
  await server.close()
}

if (failures.length) {
  console.error('[browser-techtree-layout] FAIL')
  for (const failure of failures) console.error(`- ${failure}`)
  process.exitCode = 1
} else {
  console.log(`[browser-techtree-layout] PASS ${SCENARIOS.length + CATALOG_SCENARIOS.length} scenarios`)
}
