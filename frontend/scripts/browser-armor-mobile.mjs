import { findChrome, launchChromeForCdp } from './browser-chrome.mjs'
import { armorLayoutProbe, applyLoadedFixture, check, checkCommonGeometry, checkClearScene, isCompactScene, checkTouchTargets, resultHeightBudget, rectsOverlap, checkInspectorRegions, checkCompactLandscapeHud } from './test-armor-mobile-geometry.mjs'
import { SHOT_SCENARIOS, SHOT_LANDSCAPE_SCENARIOS, runShotActionsScenario, runShotLandscapeScenario } from './test-armor-mobile-shot-scenarios.mjs'
import { Page, delay } from './browser-page.mjs'
import { parseScenarioArgs, selectShard } from './browser-scenario-args.mjs'
import { startFixtureServer } from './browser-fixtures/fixture-server.mjs'
import { FIXTURE_SECOND_TANK_ID, FIXTURE_TANK_CACHE, FIXTURE_TANK_DATA, FIXTURE_TANK_ID, startFixtureAssetPack } from './browser-fixtures/fixture-asset-pack.mjs'



async function dismissStatusOverlays(page) {
  await page.evaluate(`(() => {
    const nodes = document.querySelectorAll('[data-testid="scene3d-error"], [data-testid="scene3d-loading"]')
    nodes.forEach((node) => { node.style.display = 'none' })
    return nodes.length
  })()`)
}

const results = []
let lastPage = null


const hudBoundary = { name: 'armor-hud-boundaries', width: 740, height: 360, touch: true }
async function runHudBoundary(env) {
  const failures = []
  const { targetId, sessionId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  lastPage = page
  await page.enable()
  await page.emulate(hudBoundary)
  const url = env.origin + '/?view=agent-armor&ws-auth=1&tank=' + FIXTURE_TANK_ID + '&assets=' + encodeURIComponent(env.assets)
  await page.goto(url)
  await page.waitFor(() => !!document.querySelector('.armor-camera-presets button:enabled'), { label: 'preset controls' })
  for (const [width, height, immersive] of [[740, 600, true], [767, 501, true], [768, 501, false], [768, 500, true], [360, 740, false], [740, 360, true]]) {
    await page.emulate({ width, height, touch: true })
    await page.waitForValue('document.documentElement.dataset.shellChrome === "immersive"', value => value === immersive)
    const state = await page.callWith(() => {
      const root = document.querySelector('.armor-view')
      return { reserve: getComputedStyle(root).getPropertyValue('--immersive-nav-reserve').trim(),
        menu: !!document.querySelector('[data-testid=nav-menu]'), back: !!root.querySelector('.armor-back') }
    })
    check(failures, state.back && (!immersive || (!state.menu && state.reserve === '0px')), width + 'x' + height + JSON.stringify(state))
  }
  await page.installInputTrace()
  for (const expanded of [false, true]) {
    if (expanded) await page.tap({ ...(await page.probe(armorLayoutProbe)).tools.center, touch: true })
    for (const id of ['armor-camera-front', 'armor-camera-hull-down']) {
      const points = await page.callWith((id, expanded) => {
        const button = document.querySelector('[data-testid="' + id + '"]')
        button.scrollIntoView({ block: 'center' })
        const r = button.getBoundingClientRect()
        const x = r.left + r.width / 2
        const center = r.top + r.height / 2
        // Touch adjustment can redirect near misses. Check each CSS pixel directly as well.
        for (let offset = -22; offset < 22; offset++) {
          const hit = document.elementFromPoint(x, center + offset + 0.5)
          if (!button.contains(hit)) throw new Error(id + ' misses offset ' + offset + ' (expanded=' + expanded + ')')
        }
        return [center - 21, center, center + 21].map(y => ({ x, y }))
      }, id, expanded)
      for (const point of points) {
        await page.resetInputTrace()
        await page.tap({ ...point, touch: true })
        const trace = await page.inputTrace()
        check(failures, trace.clickCount === 1 && trace.click?.testId === id, JSON.stringify({ expanded, id, point, click: trace.click }))
      }
    }
  }
  await page.goto(url + '&shot=1&config=0&scfg=0&clean=1')
  await page.waitFor(() => !!document.querySelector('.armor-standalone-exit'), { label: 'clean exit' })
  const exit = await page.callWith(() => {
    const r = document.querySelector('.armor-standalone-exit').getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  await page.tap({ ...exit, touch: true })
  await page.waitFor(() => !document.querySelector('.armor-standalone-exit'), { label: 'leave clean shot' })
  await env.chrome.client.send('Target.closeTarget', { targetId })
  results.push({ name: hudBoundary.name, failures, viewport: 'rotation' })
}

const MOBILE_SCENARIOS = [
  { name: 'armor-390x844-portrait-coarse', width: 390, height: 844, touch: true },
  { name: 'armor-360x640-small-coarse', width: 360, height: 640, touch: true },
  { name: 'armor-767x1024-narrow', width: 767, height: 1024, touch: false },
]

const ASSETLESS_SCENARIO = { name: 'armor-390x844-no-assets-coarse', width: 390, height: 844, touch: true, assetless: true }

const DYNAMIC_SCENARIO = { name: 'armor-dynamic-icon', width: 1024, height: 768, touch: false }

const BACK_SCENARIO = { name: 'armor-390x844-with-back-coarse', width: 390, height: 844, touch: true }

async function runMobileScenario(env, scenario) {
  const failures = []
  const { targetId, sessionId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  lastPage = page
  await page.enable()
  await page.emulate(scenario)

  const label = scenario.name
  const assetQuery = '&assets=' + encodeURIComponent(scenario.assetless ? 'http://127.0.0.1:1/' : env.assets)
  await page.goto(`${env.origin}/?view=agent-armor&ws-auth=1&tank=${FIXTURE_TANK_ID}${assetQuery}`)
  await page.waitFor(() => !!document.querySelector('[data-testid="armor-stage"]'), { label: 'armor stage' })
  if (scenario.assetless) {
    await page.waitFor(() => !!document.querySelector('[data-testid="scene3d-error"]'), { label: 'assetless failure' })
    const exitHit = await page.callWith(() => {
      const back = document.querySelector('[data-testid=armor-back]')
      const r = back.getBoundingClientRect()
      return back.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    })
    check(failures, exitHit, 'error overlay must leave the local exit reachable')
    await dismissStatusOverlays(page)
  } else {
    await page.waitFor(() => !document.querySelector('[data-testid="scene3d-loading"]') && !document.querySelector('[data-testid="scene3d-error"]') && !document.querySelector('#target-select').disabled, { label: 'viewer initialized' })
  }
  await delay(150)

  if (scenario.touch) {
    check(failures, (await page.evaluate('matchMedia("(pointer: coarse)").matches')) === true,
      `${label}: 设备仿真未生效（pointer: coarse 必须为 true）`)
  }

  if (!scenario.assetless) {
    await page.probe(applyLoadedFixture)
    await delay(120)
  }
  const initial = await page.probe(armorLayoutProbe)
  check(failures, initial.hasStage && !initial.unsupported, `${label}: 场景未渲染（hasStage=${initial.hasStage} unsupported=${initial.unsupported}）`)
  checkCommonGeometry(failures, initial, label)
  check(failures, initial.appTopBar?.visible === true && initial.appTabBar === null,
    `${label}: 竖屏外壳顶栏必须保留且没有 Tab 栏（top=${initial.appTopBar?.visible} tab=${!!initial.appTabBar}）`)
  check(failures, initial.shellChrome !== 'immersive', `${label}: 竖屏不应进入沉浸态（dataset=${initial.shellChrome}）`)
  if (scenario.assetless) {
    check(failures, initial.infoPanel?.visible === false, `${label}: 资产不可达时车名面板不应可见（场景前提失效）`)
    check(failures, initial.statusOverlays >= 1, `${label}: 资产不可达时应出现错误态遮罩（环境前提）`)
    check(failures, initial.topBar && initial.topBar.height >= 44,
      `${label}: 车名未加载时顶栏塌陷（height=${initial.topBar?.height}）`)
  } else {
    check(failures, initial.infoPanel?.visible === true && initial.tankName?.visible && initial.tankMeta?.visible,
      `${label}: 紧凑卡片必须显示车名和车型信息`)
    check(failures, initial.infoPanelOverflowX === 'hidden',
      `${label}: 顶栏信息行没有裁剪（overflow-x=${initial.infoPanelOverflowX}；长车名会画到「参数」按钮下面）`)
  }
  check(failures, initial.topBar && initial.root && Math.abs((initial.topBar.top - initial.root.top) - 8) <= 2,
    `${label}: 顶栏没有贴 armor-view 顶边（top=${initial.topBar?.top} root top=${initial.root?.top}，期望间距 8）`)
  checkInspectorRegions(failures, initial, label)
  check(failures, !initial.selectors?.visible,
    `${label}: 参数面板默认应收起（selectors visible=${initial.selectors?.visible}）`)
  check(failures, initial.toolsOpen === false && initial.tools?.ariaExpanded === 'false',
    `${label}: 默认态 aria-expanded 不正确（expanded=${initial.toolsOpen} aria=${initial.tools?.ariaExpanded}）`)
  check(failures, initial.tools?.hitIsTools === true,
    `${label}: 底栏受击方封面中心被 ${initial.tools?.hitDescription} 覆盖`)
  check(failures, initial.viewToggleDisplay === 'grid',
    `${label}: 视图开关不是移动端三档网格（display=${initial.viewToggleDisplay}）`)
  if (initial.shellSelectClipped) {
    check(failures, initial.shellSelectClipped.clipped === false,
      `${label}: 弹种下拉被截断（scrollWidth=${initial.shellSelectClipped.scrollWidth} > clientWidth=${initial.shellSelectClipped.clientWidth}，最长选项 ${initial.shellSelectClipped.widestOptionChars} 字）`)
  }
  checkTouchTargets(failures, initial, label)
  checkClearScene(failures, initial, label)
  if (initial.turretControls?.visible) {
    check(failures, initial.turretRowsInline === true, `${label}: 炮塔 / 炮管角度条不是单行`)
    check(failures, initial.turretControls.top >= initial.heading.bottom - 1 && initial.turretControls.bottom <= initial.topBar.bottom + 1,
      `${label}: 角度条应位于合并卡片的标题行下方`)
    check(failures, initial.turretControls.bottom <= initial.bottomBar.top,
      `${label}: 角度条与底栏重叠（bottom=${initial.turretControls.bottom} > 底栏 top=${initial.bottomBar.top}）`)
  }

  await page.installInputTrace()
  await page.tap({ ...initial.tools.center, touch: scenario.touch })
  const tapInput = await page.inputTrace()
  check(failures, tapInput?.click?.testId === 'armor-loadout-target',
    `${label}: 真实点击落在 ${JSON.stringify(tapInput?.click)}，不是参数开关`)

  const opened = await page.probe(armorLayoutProbe)
  check(failures, opened.selectors?.bottom <= opened.bottomBar?.top, label + ': expanded configuration overlaps the bottom controls')
  check(failures, opened.toolsOpen === true && opened.tools?.ariaExpanded === 'true',
    `${label}: 点击后面板未标记展开（expanded=${opened.toolsOpen} aria=${opened.tools?.ariaExpanded}）`)
  check(failures, opened.selectors?.visible === true, `${label}: 点击后参数面板仍不可见`)
  checkInspectorRegions(failures, opened, label)
  check(failures, opened.targetSelect?.visible === true, `${label}: 参数面板里没有可用的目标 / 选车按钮`)
  if (!scenario.assetless) {
    check(failures, opened.configSelect?.visible === true && opened.configSelect.height >= 43.5,
      `${label}: 配置下拉缺失或命中区不足 44px（${JSON.stringify(opened.configSelect)}）`)
    const visibleEq = opened.eqOpts.filter((option) => option.visible)
    check(failures, visibleEq.length === 2,
      `${label}: 可见装备复选框 label 数量 ${visibleEq.length}，期望 2（校准弹 / 强化装甲）`)
    check(failures, opened.eqOpts.length === 4
      && opened.eqOpts.some((option) => !option.visible && option.id === 'armor-state-opt')
      && opened.eqOpts.some((option) => !option.visible && option.id === 'pitch-device-opt'),
      `${label}: 静态夹具应隐藏动态装甲及没有 122 槽位的俯角设备，`
      + `实测隐藏项 [${opened.eqOpts.filter((option) => !option.visible).map((option) => option.id || option.text).join(',')}]`)
    for (const option of visibleEq) {
      check(failures, option.height >= 43.5,
        `${label}: 装备「${option.text}」label 命中区 ${option.width}x${option.height}，低于 44px`)
      check(failures, option.clipped === false,
        `${label}: 装备「${option.text}」图标溢出盒子（width=${option.width}）`)
    }
    if (visibleEq.length === 2) {
      const [first, second] = visibleEq
      check(failures, first.right === second.right,
        `${label}: 两个装备开关应在同一列（${first.right}/${second.right}）`)
    }
  }
  checkCommonGeometry(failures, opened, `${label} (expanded)`)
  console.log(`[browser-armor-mobile] ${label} metrics: vehicleCard=${initial.topBar?.width}×${initial.topBar?.height}px infoPanel=${initial.infoPanelHeight}px `
    + `shellClipped=${initial.shellSelectClipped ? initial.shellSelectClipped.clipped : 'n/a'} `
    + `configSelect=${opened.configSelect ? opened.configSelect.height + 'px' : 'n/a'} `
    + `eqOpts=[${opened.eqOpts.map((option) => option.width + 'x' + option.height).join(',')}]`)

  await page.tap({ ...opened.tools.center, touch: scenario.touch })
  const collapsed = await page.probe(armorLayoutProbe)
  check(failures, collapsed.toolsOpen === false && collapsed.selectors?.visible === false,
    `${label}: 再次点击未收起（expanded=${collapsed.toolsOpen} selectors visible=${collapsed.selectors?.visible}）`)

  await page.tap({ ...opened.tools.center, touch: scenario.touch })
  const expanded = await page.probe(armorLayoutProbe)
  check(failures, expanded.targetSelect?.visible === true, `${label}: 展开后目标按钮不可见，无法打开选车弹窗`)
  await page.tap({ x: expanded.targetSelect.left + Math.round(expanded.targetSelect.width / 2), y: expanded.targetSelect.top + Math.round(expanded.targetSelect.height / 2), touch: scenario.touch })
  if (scenario.assetless) {
    check(failures, await page.evaluate(`document.querySelector('#target-select').disabled && !document.querySelector('#tank-picker.open')`),
      `${label}: 初始化失败时选车入口应保持禁用且不能打开弹窗`)
    await env.chrome.client.send('Target.closeTarget', { targetId })
    results.push({ name: scenario.name, failures, viewport: `${scenario.width}x${scenario.height}` })
    return
  }
  const picker = await page.waitForValue(`!!document.querySelector('#tank-picker.open')`, (value) => value === true, { timeout: 5000, label: 'tank picker opened' })
    .then(() => page.probe(armorLayoutProbe))
    .catch(() => null)
  if (!picker) {
    check(failures, false, `${label}: 点击目标按钮未打开选车弹窗`)
  } else {
    check(failures, Math.abs(picker.picker.width - picker.root.width) <= 1 && Math.abs(picker.picker.height - picker.root.height) <= 1,
      `${label}: 选车弹窗不是全屏（picker ${picker.picker.width}x${picker.picker.height} vs root ${picker.root.width}x${picker.root.height}）`)
    check(failures, Math.min(picker.pickerClose.width, picker.pickerClose.height) >= 43.5,
      `${label}: 弹窗关闭键 ${picker.pickerClose.width}x${picker.pickerClose.height}，低于 44px`)
    check(failures, picker.pickerTitle.top >= picker.pickerClose.top - 1 && picker.pickerTitle.bottom <= picker.pickerClose.bottom + 1,
      `${label}: 关闭键被挤到与标题不同的行（close ${picker.pickerClose.top}..${picker.pickerClose.bottom} title ${picker.pickerTitle.top}..${picker.pickerTitle.bottom}）`)
    check(failures, picker.pickerClose.right <= picker.root.right - 4 + 1,
      `${label}: 关闭键超出 armor-view 右缘（right=${picker.pickerClose.right} root right=${picker.root.right}）`)
    check(failures, picker.pickerSearch.top >= picker.pickerTitle.bottom - 1,
      `${label}: 搜索框没有独占一行（search top=${picker.pickerSearch.top} title bottom=${picker.pickerTitle.bottom}）`)
    check(failures, picker.pickerSearch.height >= 43.5,
      `${label}: 选车搜索框高度 ${picker.pickerSearch.height}px，低于 44px`)
    check(failures, picker.pickerFilterToggle && Math.min(picker.pickerFilterToggle.width, picker.pickerFilterToggle.height) >= 43.5,
      `${label}: 筛选入口 ${JSON.stringify(picker.pickerFilterToggle)}，低于 44px`)
    if (picker.pickerFilterToggle) {
      const initialFilters = await page.probe(pickerInlineFiltersProbe)
      check(failures, !initialFilters.sheet && initialFilters.primaryBoxes.every(box => box?.visible && box.height >= 43.5 && box.width >= 43.5),
        `${label}: 选车常驻高频筛选缺失、弹出 Sheet 或低于 44px（${JSON.stringify(initialFilters)}）`)
      await page.tap({
        x: picker.pickerFilterToggle.left + Math.round(picker.pickerFilterToggle.width / 2),
        y: picker.pickerFilterToggle.top + Math.round(picker.pickerFilterToggle.height / 2),
        touch: scenario.touch,
      })
      const expandedFilters = await page.waitForValue(`(${pickerInlineFiltersProbe.toString()})()`, value => value?.moreOpen === true && value.moreBoxes.every(box => box?.visible),
        { timeout: 5000, label: 'picker inline more filters' }).catch(() => null)
      check(failures, !!expandedFilters && !expandedFilters.sheet && expandedFilters.resultsVisible
        && expandedFilters.moreBoxes.every(box => box && box.height >= 43.5 && box.width >= 43.5),
        `${label}: 选车原地展开次要筛选缺失、弹出 Sheet、遮挡列表或低于 44px（${JSON.stringify(expandedFilters)}）`)
      await page.tap({
        x: picker.pickerFilterToggle.left + Math.round(picker.pickerFilterToggle.width / 2),
        y: picker.pickerFilterToggle.top + Math.round(picker.pickerFilterToggle.height / 2),
        touch: scenario.touch,
      })
      const collapsedFilters = await page.waitForValue(`!document.querySelector('[data-testid="tank-filters"]')`, value => value === true,
        { timeout: 5000, label: 'picker inline more filters collapsed' }).then(() => true).catch(() => false)
      check(failures, collapsedFilters, `${label}: 再次点击更多筛选未能原地收起`)
      const released = await page.waitForValue(`getComputedStyle(document.body).pointerEvents !== 'none'`, value => value === true,
        { timeout: 3000, label: 'body pointer-events released' }).then(() => true).catch(() => false)
      check(failures, released, `${label}: 筛选操作后 body 仍是 pointer-events: none`)
    }
    await page.tap({ x: picker.pickerClose.left + Math.round(picker.pickerClose.width / 2), y: picker.pickerClose.top + Math.round(picker.pickerClose.height / 2), touch: scenario.touch })
    const closed = await page.waitForValue(`document.querySelector('#tank-picker').classList.contains('open')`, (value) => value === false, { timeout: 5000, label: 'tank picker closed' })
      .then(() => true)
      .catch(() => false)
    check(failures, closed, `${label}: 点击关闭键后选车弹窗未关闭`)
  }

  await env.chrome.client.send('Target.closeTarget', { targetId })
  results.push({ name: scenario.name, failures, viewport: `${scenario.width}x${scenario.height}` })
}

async function runMobileBackScenario(env, scenario) {
  const failures = []
  const { targetId, sessionId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  lastPage = page
  await page.enable()
  await page.emulate(scenario)

  const url = `${env.origin}/?view=agent-armor&ws-auth=1&tank=${FIXTURE_TANK_ID}&assets=${encodeURIComponent(env.assets)}`
  await page.goto(url)
  await page.evaluate(`history.replaceState({ back: '/', current: location.href, forward: null }, '', location.href)`)
  await env.chrome.client.send('Page.reload', {}, sessionId)
  await page.waitFor(() => !!document.querySelector('[data-testid="armor-stage"]'), { label: 'armor stage after reload' })
  await page.waitFor(() => !!document.querySelector('[data-testid="armor-back"]'), { label: 'armor back button' })
  await page.waitFor(() => !document.querySelector('[data-testid="scene3d-loading"]') && !document.querySelector('[data-testid="scene3d-error"]') && !document.querySelector('#target-select').disabled, { label: 'viewer initialized after reload' })
  await delay(150)

  const layout = await page.probe(armorLayoutProbe)
  const label = scenario.name
  check(failures, layout.back?.visible === true, `${label}: 返回键未显示`)
  checkTouchTargets(failures, layout, label)
  check(failures, layout.unifiedVehicleCard && layout.back.left >= layout.topBar.left
    && layout.back.right <= layout.topBar.right, `${label}: return button must be inside the vehicle card`)
  check(failures, Math.abs(layout.topBar.top - layout.root.top - 8) <= 2, `${label}: card must start at the scene inset`)
  checkClearScene(failures, layout, label)
  checkCommonGeometry(failures, layout, label)

  await env.chrome.client.send('Target.closeTarget', { targetId })
  results.push({ name: scenario.name, failures, viewport: `${scenario.width}x${scenario.height} (with back)` })
}

const DESKTOP_SCENARIOS = [
  { name: 'armor-740x360-landscape-coarse', width: 740, height: 360, touch: true, phoneLandscape: true },
  { name: 'armor-1024x768-landscape-tablet-coarse', width: 1024, height: 768, touch: true, tabletLandscape: true },
  { name: 'armor-768x1024-tablet-boundary', width: 768, height: 1024, touch: false },
  { name: 'armor-1024x768-tablet', width: 1024, height: 768, touch: false },
  { name: 'armor-1280x800-desktop', width: 1280, height: 800, touch: false },
]

async function runDesktopScenario(env, scenario) {
  const failures = []
  const { targetId, sessionId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  lastPage = page
  await page.enable()
  await page.emulate(scenario)

  await page.goto(`${env.origin}/?view=agent-armor&ws-auth=1&tank=${FIXTURE_TANK_ID}&assets=${encodeURIComponent(env.assets)}`)
  await page.waitFor(() => !!document.querySelector('[data-testid="armor-stage"]'), { label: 'armor stage' })
  await page.waitFor(() => !document.querySelector('[data-testid="scene3d-loading"]') && !document.querySelector('[data-testid="scene3d-error"]') && !document.querySelector('#target-select').disabled, { label: 'viewer initialized' })
  await delay(150)

  const label = scenario.name
  const layout = await page.probe(armorLayoutProbe)
  check(failures, layout.hasStage && !layout.unsupported, `${label}: 场景未渲染（hasStage=${layout.hasStage} unsupported=${layout.unsupported}）`)
  checkCommonGeometry(failures, layout, label)
  if (scenario.width >= 1200 && scenario.height > 500) {
    const hint = await page.evaluate(`(() => {
      const text = document.querySelector('#controls-hint')
      const bar = document.querySelector('#armor-display-panel')
      return {
        visible: text?.getClientRects().length > 0,
        bottom: text?.getBoundingClientRect().bottom,
        barBottom: bar?.getBoundingClientRect().bottom,
      }
    })()`)
    check(failures, hint.visible && Math.abs(hint.bottom - hint.barBottom) <= 1,
      `${label}: the right-side hint must align to the bottom of the controls (${JSON.stringify(hint)})`)
  }
  if (scenario.phoneLandscape) {
    check(failures, layout.shellChrome === 'immersive',
      `${label}: 手机横屏未申请沉浸态（dataset=${layout.shellChrome}）`)
    check(failures, layout.appTopBar === null && layout.appTabBar === null,
      `${label}: 沉浸态下外壳顶栏仍渲染或出现 Tab 栏（top=${!!layout.appTopBar} tab=${!!layout.appTabBar}）`)
    check(failures, layout.root && layout.root.top === 0 && Math.abs(layout.root.height - layout.viewport.height) <= 1,
      `${label}: armor-view 没有占满整屏（root=${JSON.stringify(layout.root)} viewport=${JSON.stringify(layout.viewport)}）`)
    check(failures, layout.back?.visible === true,
      `${label}: 沉浸态缺少返回/退出入口（返回键未显示）`)
  }
  if (scenario.tabletLandscape) {
    check(failures, layout.shellChrome !== 'immersive', `${label}: 平板横屏不应申请沉浸态（dataset=${layout.shellChrome}）`)
  }
  if (scenario.touch) checkTouchTargets(failures, layout, label)
  check(failures, layout.tools?.visible === true,
    `${label}: 桌面档参数开关必须可见（display=${layout.tools?.display}）`)
  check(failures, layout.selectors?.visible === false,
    `${label}: 桌面档设置面板默认应收起（visible=${layout.selectors?.visible}）`)
  check(failures, layout.toolsOpen === false && layout.tools?.ariaExpanded === 'false',
    `${label}: 桌面档默认收起状态不正确（expanded=${layout.toolsOpen} aria=${layout.tools?.ariaExpanded}）`)
  const barRel = { top: layout.topBar.top - layout.root.top, left: layout.topBar.left - layout.root.left }
  const compactScene = isCompactScene(layout)
  const expectedSpace2 = compactScene ? 6 : 8
  const expectedSpace5 = compactScene ? 15 : 20
  const sceneSpace2 = layout.sceneTokens?.space2 ?? 8
  const sceneSpace5 = layout.sceneTokens?.space5 ?? 20
  check(failures, sceneSpace2 === expectedSpace2 && sceneSpace5 === expectedSpace5,
    `${label}: 场景间距 token space-2/space-5 为 ${sceneSpace2}/${sceneSpace5}，期望 ${expectedSpace2}/${expectedSpace5}`)
  const cardInset = sceneSpace5
  check(failures, Math.abs(barRel.top - sceneSpace5) <= 2 && Math.abs(barRel.left - cardInset) <= 2,
    `${label}: combined card must begin at the safe-area inset`)
  if (scenario.phoneLandscape) {
    const menu = await page.evaluate(`document.querySelector('[data-testid="nav-menu"]') !== null`)
    check(failures, menu === false && layout.back?.visible === true,
      `${label}: 沉浸态不应再渲染左上全局菜单按钮，且返回键必须可见（menu=${menu} back=${JSON.stringify(layout.back)}）`)
  }
  checkInspectorRegions(failures, layout, label)
  const panelWidth = layout.rightBar?.width
  const modeState = () => page.evaluate(`[...document.querySelectorAll('#view-toggle > button[aria-pressed="true"]')].map(button => button.id)`)
  for (const mode of ['collision-btn', 'collision-btn', 'armor-model-btn', 'penetration-btn']) {
    const point = await page.callWith(id => {
      const button = document.getElementById(id)
      const { left, top, width, height } = button.getBoundingClientRect()
      const x = left + width / 2, y = top + height / 2
      return { x, y, hit: button.contains(document.elementFromPoint(x, y)) }
    }, mode)
    check(failures, point.hit, `${label}: ${mode} is covered by another control`)
    await page.tap({ x: point.x, y: point.y, touch: scenario.touch })
    check(failures, JSON.stringify(await modeState()) === JSON.stringify([mode]), `${label}: expected only ${mode} to be active`)
    const thickness = await page.evaluate(`!document.querySelector('#armor-filters').hidden`)
    check(failures, thickness === (mode === 'collision-btn'), `${label}: thickness filters are out of sync`)
  }
  check(failures, (await page.probe(armorLayoutProbe)).rightBar?.width === panelWidth, `${label}: switching modes resized the ammo panel`)

  await page.installInputTrace()
  await page.tap({ ...(await page.probe(armorLayoutProbe)).tools.center, touch: scenario.touch })
  const tapInput = await page.inputTrace()
  check(failures, tapInput?.click?.testId === 'armor-loadout-target',
    `${label}: 真实点击落在 ${JSON.stringify(tapInput?.click)}，不是参数开关`)
  const opened = await page.probe(armorLayoutProbe)
  check(failures, opened.toolsOpen === true && opened.tools?.ariaExpanded === 'true',
    `${label}: 点击后设置面板未展开（expanded=${opened.toolsOpen} aria=${opened.tools?.ariaExpanded}）`)
  check(failures, opened.selectors?.visible === true, `${label}: 点击后设置面板仍不可见`)
  checkInspectorRegions(failures, opened, label)
  check(failures, opened.targetSelect?.visible === true, `${label}: 展开后目标按钮不可见`)
  check(failures, opened.configSelect?.visible === true, `${label}: 展开后配置下拉不可见`)
  checkCommonGeometry(failures, opened, `${label} (expanded)`)

  const setConfig = async (index) => {
    await page.evaluate(`(() => {
      const sel = document.getElementById('config-select')
      sel.value = '${index}'
      sel.dispatchEvent(new Event('change', { bubbles: true }))
      return sel.value
    })()`)
    await delay(120)
  }
  const scanArmorHit = () => page.evaluate(`(() => {
    const H = window.__armorRicochet, c = document.querySelector('canvas'), r = c.getBoundingClientRect()
    const out = {}
    for (const step of [12, 6]) {
      for (let cy = 16; cy < c.height - 16; cy += step) {
        for (let cx = 16; cx < c.width - 16; cx += step) {
          const px = r.left + cx, py = r.top + cy
          if (document.elementFromPoint(px, py) !== c) continue
          for (const hit of (H.__raytrace(px, py) || [])) {
            if (!out.turret && hit.sec === 'turret' && /armor_(\\d+)/.test(hit.name)) {
              out.turret = { x: px, y: py, name: hit.name, th: hit.th }
            }
            if (!out.gun && hit.sec === 'gunBarrel') {
              out.gun = { x: px, y: py, name: hit.name, th: hit.th }
            }
          }
          if (out.turret && out.gun) return out
        }
      }
      if (out.turret && out.gun) return out
    }
    return out
  })()`)
  const readHitAt = (spot, section) => page.evaluate(`(() => {
    const hits = window.__armorRicochet.__raytrace(${spot.x}, ${spot.y}) || []
    return hits.find(hit => ${JSON.stringify(section)} === 'turret'
      ? hit.sec === 'turret' && hit.name === ${JSON.stringify(spot.name)}
      : hit.sec === 'gunBarrel') || null
  })()`)
  await setConfig(0)
  await page.tap({ ...(await page.probe(armorLayoutProbe)).tools.center, touch: scenario.touch })
  await page.waitFor(() => !document.querySelector('[data-testid=armor-loadout-target][aria-expanded=true]'), { label: 'left rail collapsed for unobstructed canvas sampling' })
  const stock = await scanArmorHit()
  check(failures, !!stock.turret && !!stock.gun,
    `${label}: 夹具未找到炮塔/炮管装甲像素（${JSON.stringify(stock)}）`)
  if (stock.turret && stock.gun) {
    const plateId = stock.turret.name.match(/armor_(\d+)/)[1]
    const stockCfg = FIXTURE_TANK_DATA.configs[0]
    check(failures, stock.turret.th === stockCfg.turret_plates[plateId],
      `${label}: stock 炮塔板 ${plateId} 厚度 ${stock.turret.th} != ${stockCfg.turret_plates[plateId]}`)
    check(failures, stock.gun.th === stockCfg.gun_thickness,
      `${label}: stock 炮管厚度 ${stock.gun.th} != ${stockCfg.gun_thickness}`)
    await setConfig(1)
    const topTurret = await readHitAt(stock.turret, 'turret')
    const topGun = await readHitAt(stock.gun, 'gun')
    const topCfg = FIXTURE_TANK_DATA.configs[1]
    check(failures, topTurret?.th === topCfg.turret_plates[plateId],
      `${label}: top 炮塔板 ${plateId} 厚度 ${topTurret?.th} != ${topCfg.turret_plates[plateId]}（配置缓存未刷新？）`)
    check(failures, topGun?.th === topCfg.gun_thickness,
      `${label}: top 炮管厚度 ${topGun?.th} != ${topCfg.gun_thickness}（gunBarrel 缓存未刷新？）`)
  }

  await env.chrome.client.send('Target.closeTarget', { targetId })
  results.push({ name: scenario.name, failures, viewport: `${scenario.width}x${scenario.height}` })
}


function applyCompactHeaderFixture() {
  const title = document.getElementById('tank-name')
  if (title) title.textContent = '116-F3 X · 重型坦克 · 实验型'
  const tier = document.getElementById('tank-tier')
  if (tier) tier.textContent = 'VIII'
  const type = document.getElementById('tank-type')
  if (type) type.textContent = '重型坦克'
  const info = document.getElementById('info-panel')
  if (info) info.style.display = 'block'
  return true
}

function applyCompactResultBadge() {
  const click = document.getElementById('click-info')
  if (click) click.style.display = 'none'
  const traj = document.getElementById('traj-info')
  if (!traj) return false
  traj.style.display = 'block'
  traj.classList.add('is-expanded')
  traj.setAttribute('aria-expanded', 'true')
  traj.innerHTML = '<div style="background:var(--tooltip-bg);border:1px solid var(--border);border-radius:var(--radius-md);box-shadow:var(--elevation-2);padding:4px 8px;box-sizing:border-box;max-width:360px;">'
    + '<div data-card-title="final" style="display:flex;flex-wrap:wrap;align-items:baseline;gap:3px;font:700 14px/16px var(--font-family-sans);color:var(--color-success);">'
    + '击穿<span style="font:400 var(--font-size-caption-xs)/var(--line-height-caption-xs) var(--font-family-sans);color:var(--color-text-secondary);">· 420</span></div>'
    + '<div data-card-title="segment" style="font:400 var(--font-size-caption-xs)/var(--line-height-caption-xs) var(--font-family-sans);color:var(--color-text-secondary);">击穿概率 72% · 车体装甲板</div>'
    + '</div>'
  return true
}

async function compactTarget(page, selector) {
  await page.callWith((sel) => document.querySelector(sel)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), selector)
  await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  return page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return null
    const r = el.getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    const hit = document.elementFromPoint(x, y)
    return {
      x, y,
      center: { x, y },
      width: Math.round(r.width), height: Math.round(r.height),
      left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom),
      visible: r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden',
      hit: hit === el || (!!hit && el.contains(hit)),
      hitDescription: hit ? \`\${hit.tagName}\${typeof hit.className === 'string' && hit.className.trim() ? \`.\${hit.className.trim().split(/\\s+/).join('.')}\` : ''}\` : null,
      inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
    }
  })()`)
}

function armorVisibilityProbe() {
  const counts = { primary: 0, spaced: 0, external: 0 }
  const dbg = window.__DBG__
  if (!dbg) return counts
  dbg.armorModel?.traverse((node) => {
    if (!node.isMesh) return
    const section = node.userData.armorSection
    if (!node.visible) return
    if (section === 'hull' || section === 'turret' || section === 'gun') counts.primary += 1
    if (section === 'spaced') counts.spaced += 1
  })
  dbg.scene?.traverse((node) => {
    if (node.isMesh && node.visible && (node.userData.armorSection === 'chassis' || node.userData.armorSection === 'gunBarrel')) counts.external += 1
  })
  return counts
}

const COMPACT_LANDSCAPE_SCENARIOS = [
  { name: 'armor-compact-landscape-844x390', width: 844, height: 390, touch: true, safeAreaInsets: { left: 47, right: 47 } },
  { name: 'armor-compact-landscape-780x360', width: 780, height: 360, touch: true, safeAreaInsets: { left: 47, right: 47 } },
  { name: 'armor-compact-landscape-768x360', width: 768, height: 360, touch: true, safeAreaInsets: { left: 47, right: 47 } },
  { name: 'armor-compact-landscape-740x360', width: 740, height: 360, touch: true },
  { name: 'armor-compact-landscape-600x320', width: 600, height: 320, touch: true },
]

async function runCompactLandscapeScenario(env, scenario) {
  const failures = []
  const label = scenario.name
  const { targetId, sessionId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  lastPage = page
  await page.enable()
  await page.emulate(scenario)
  if (scenario.safeAreaInsets) {
    await env.chrome.client.send('Emulation.setSafeAreaInsetsOverride', { insets: scenario.safeAreaInsets }, sessionId)
  }
  await page.goto(`${env.origin}/?view=agent-armor&ws-auth=1&tank=${FIXTURE_TANK_ID}&shooter=${FIXTURE_TANK_ID}&assets=${encodeURIComponent(env.compactAssets)}`)
  await page.waitFor(() => !!document.querySelector('[data-testid="armor-stage"]'), { label: 'armor stage' })
  await page.waitFor(() => !document.querySelector('[data-testid="scene3d-loading"]') && !document.querySelector('[data-testid="scene3d-error"]') && !document.querySelector('#target-select').disabled,
    { timeout: 30000, label: 'viewer initialized' })
  await delay(150)

  const hudAppeared = await page.waitFor(() => !!document.querySelector('[data-testid="armor-shot-hud"]'), { timeout: 6000, label: 'shot hud ready' })
    .then(() => true).catch(() => false)
  const nativeShellHidden = await page.waitFor(() => getComputedStyle(document.querySelector('#shell-selector')).display === 'none', { timeout: 3000, label: 'native shell selector hidden' })
    .then(() => true).catch(() => false)
  const hudDebug = await page.evaluate(`(() => ({
    hud: !!document.querySelector('[data-testid="armor-shot-hud"]'),
    shellSelector: getComputedStyle(document.querySelector('#shell-selector')).display,
    shellOptions: [...document.querySelectorAll('#shell-select option')].map(option => option.textContent),
    targetValue: document.querySelector('#target-select')?.value,
    shooterValue: document.querySelector('#shooter-select')?.value,
    shellValue: document.querySelector('#shell-select')?.value,
  }))()`)
  console.log(`[browser-armor-mobile] ${label} HUD ready=${hudAppeared} ${JSON.stringify(hudDebug)}`)
  check(failures, hudAppeared, `${label}: 射击快捷 HUD 未渲染（debug=${JSON.stringify(hudDebug)}）`)
  check(failures, nativeShellHidden && hudDebug.shellSelector === 'none',
    `${label}: 原生弹种下拉仍可见（display=${hudDebug.shellSelector}）`)
  const shellTitle = await page.evaluate('document.querySelector(`.hud-shell[aria-pressed="true"]`)?.title ?? null')
  const shellPen = /(\d+)mm/.exec(shellTitle ?? '')?.[1] ?? null
  const shellDamage = /^\d+$/.test(shellTitle?.split(' · ').at(-1) ?? '') ? shellTitle.split(' · ').at(-1) : null
  const shellDetailProbe = `(() => {
    const el = document.querySelector('[data-testid="armor-shell-detail"]')
    if (!el) return null
    const rect = el.getBoundingClientRect()
    return {
      text: el.textContent.replace(/\\s+/g, ' ').trim(),
      width: rect.width, height: rect.height,
      inside: rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1,
    }
  })()`
  let shellDetail = null
  try {
    await page.tapSelector('.hud-shell[aria-pressed="true"]', true)
    shellDetail = await page.waitForValue(shellDetailProbe, detail => detail?.width > 0 && detail?.height > 0,
      { timeout: 5000, label: '点按选中弹种后参数面板出现' })
  } catch {
    shellDetail = null
  }
  check(failures, shellDetail != null, `${label}: 点按选中弹种后参数面板未出现或不可见`)
  check(failures, shellDetail?.inside === true, `${label}: 弹种参数面板超出视口（${JSON.stringify(shellDetail)}）`)
  check(failures, shellPen != null && shellDetail?.text?.includes(shellPen) === true,
    `${label}: 参数面板未展示穿深 ${shellPen}（${shellDetail?.text}）`)
  check(failures, shellDamage != null && shellDetail?.text?.includes(shellDamage) === true,
    `${label}: 参数面板未展示伤害 ${shellDamage}（${shellDetail?.text}）`)
  await page.tapSelector('.hud-shell[aria-pressed="true"]', true)
  const shellDetailClosed = await page.waitForValue(`!document.querySelector('[data-testid="armor-shell-detail"]')`, Boolean,
    { timeout: 5000, label: '再次点按收起参数面板' }).then(() => true).catch(() => false)
  check(failures, shellDetailClosed, `${label}: 再次点按未收起弹种参数面板`)
  await page.probe(applyCompactHeaderFixture)
  await page.probe(applyCompactResultBadge)
  await page.animationsSettled()
  await delay(100)
  const layout = await page.probe(armorLayoutProbe)
  checkCompactLandscapeHud(failures, layout, label, scenario.height)
  const compactFloor = layout.sceneTokens?.hitComfortable ?? 44

  await page.installInputTrace()
  await page.tap({ ...layout.tools.center, touch: true })
  const tapInput = await page.inputTrace()
  check(failures, tapInput?.click?.testId === 'armor-loadout-target',
    `${label}: 真实点击落在 ${JSON.stringify(tapInput?.click)}，不是参数开关`)
  const opened = await page.probe(armorLayoutProbe)
  check(failures, opened.toolsOpen === true && opened.tools?.ariaExpanded === 'true',
    `${label}: 点击后设置面板未展开（expanded=${opened.toolsOpen} aria=${opened.tools?.ariaExpanded}）`)
  check(failures, opened.selectors?.visible === true, `${label}: 点击后设置面板仍不可见`)
  await page.animationsSettled()
  if (scenario.width >= 768) {
    check(failures, opened.tools?.hitIsTools === true,
      `${label}: 展开后参数开关中心被 ${opened.tools?.hitDescription} 覆盖`)
  }
  const closeTarget = await compactTarget(page, '[data-testid="armor-loadout-target"]')
  check(failures, closeTarget?.visible === true && closeTarget?.hit === true && closeTarget?.inside === true,
    `${label}: 设置抽屉关闭按钮不可触达（${JSON.stringify(closeTarget)}）`)
  check(failures, closeTarget && Math.min(closeTarget.width, closeTarget.height) >= compactFloor - 0.5,
    `${label}: 设置抽屉关闭按钮 ${closeTarget?.width}x${closeTarget?.height}，低于 ${compactFloor}px`)
  const targetButton = await compactTarget(page, '#target-select')
  check(failures, targetButton?.hit === true && targetButton?.inside === true,
    `${label}: 抽屉内目标选择器不可触达（${JSON.stringify(targetButton)}）`)
  await page.tap({ x: targetButton.x, y: targetButton.y, touch: true })
  await page.waitFor(() => !!document.querySelector('#tank-picker.open'), { label: 'target picker opened from drawer' })
  await page.tapSelector('#tp-close', true)
  await page.waitFor(() => !document.querySelector('#tank-picker.open'), { label: 'target picker closed' })
  check(failures, await page.evaluate(`!!document.querySelector('[data-testid=armor-loadout-target][aria-expanded=true]')`),
    `${label}: 关闭目标选择器后设置抽屉丢失打开状态`)
  await page.resetInputTrace()
  await page.tap({ x: closeTarget.center.x, y: closeTarget.center.y, touch: true })
  const closeInput = await page.inputTrace()
  check(failures, closeInput?.click?.testId === 'armor-loadout-target',
    `${label}: 关闭按钮真实点击落在 ${JSON.stringify(closeInput?.click)}`)
  const collapsed = await page.probe(armorLayoutProbe)
  check(failures, collapsed.toolsOpen === false && collapsed.selectors?.visible === false,
    `${label}: 关闭按钮未收起设置面板（expanded=${collapsed.toolsOpen} selectors visible=${collapsed.selectors?.visible}）`)
  await page.tap({ ...layout.tools.center, touch: true })
  const reopened = await page.probe(armorLayoutProbe)
  check(failures, reopened.toolsOpen === true && reopened.selectors?.visible === true,
    `${label}: 收起后无法再次打开设置面板`)
  const closeAgain = await compactTarget(page, '[data-testid="armor-loadout-target"]')
  check(failures, closeAgain?.hit === true, `${label}: 第二次打开后关闭按钮不可触达`)
  await page.tap({ x: closeAgain.center.x, y: closeAgain.center.y, touch: true })
  const collapsedAgain = await page.probe(armorLayoutProbe)
  check(failures, collapsedAgain.toolsOpen === false && collapsedAgain.selectors?.visible === false,
    `${label}: 第二次打开后无法关闭设置面板`)

  await page.evaluate(`(() => {
    const traj = document.querySelector('#traj-info')
    if (traj) traj.style.display = 'none'
    const click = document.querySelector('#click-info')
    if (click) click.style.display = 'none'
  })()`)
  const collision = await compactTarget(page, '#collision-btn')
  check(failures, collision?.hit === true && collision?.inside === true,
    `${label}: 厚度模式开关不可触达（${JSON.stringify(collision)}）`)
  await page.tap({ x: collision.x, y: collision.y, touch: true })
  await page.waitForValue(`document.querySelector('#collision-btn').getAttribute('aria-pressed')`,
    (value) => value === 'true', { label: 'thickness mode active' })
  await page.waitForValue(`!document.querySelector('#armor-filters').hidden`, Boolean,
    { label: 'armor filters visible' })
  await page.tap({ ...layout.tools.center, touch: true })
  const thicknessWithSetup = await page.probe(armorLayoutProbe)
  check(failures, thicknessWithSetup.selectors?.visible && !rectsOverlap(thicknessWithSetup.topBar, thicknessWithSetup.bottomBar),
    `${label}: expanded vehicle card must leave the thickness filters and display modes clear`)
  const thicknessTarget = await compactTarget(page, '#target-select')
  check(failures, thicknessTarget?.hit === true, `${label}: target picker must remain reachable with the thickness filters open`)
  await page.tap({ ...layout.tools.center, touch: true })
  const filterMetrics = await page.evaluate(`(() => {
    const filters = document.querySelector('#armor-filters')
    const buttons = [...filters.querySelectorAll('button')]
    return {
      filterHeight: Math.round(filters.getBoundingClientRect().height),
      count: buttons.length,
      buttons: buttons.map(button => ({
        label: button.getAttribute('aria-label'),
        title: button.title,
        image: button.querySelector('img')?.currentSrc,
        loaded: button.querySelector('img')?.naturalWidth > 0,
        height: Math.round(button.getBoundingClientRect().height),
      })),
    }
  })()`)
  check(failures, filterMetrics.buttons.every(button => button.loaded && button.label && button.title === button.label)
    && new Set(filterMetrics.buttons.map(button => button.image)).size === 3,
    `${label}: armor categories must have distinct loaded illustrations and accessible labels (${JSON.stringify(filterMetrics)})`)
  check(failures, filterMetrics.count === 3, `${label}: 装甲分类过滤按钮不是 3 个（${JSON.stringify(filterMetrics)}）`)
  check(failures, filterMetrics.filterHeight >= compactFloor,
    `${label}: 厚度模式过滤行被压扁（筛选栏高 ${filterMetrics.filterHeight}px，${JSON.stringify(filterMetrics)}）`)
  await page.callWith((sel) => document.querySelector(sel)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), '#filter-primary')
  await page.animationsSettled()
  const filterCategories = [
    { name: 'primary', id: '#filter-primary' },
    { name: 'spaced', id: '#filter-spaced' },
    { name: 'external', id: '#filter-external' },
  ]
  for (const category of filterCategories) {
    const target = await compactTarget(page, category.id)
    check(failures, target?.hit === true && target?.inside === true,
      `${label}: ${category.id} 不可触达（${JSON.stringify(target)}）`)
    check(failures, target && Math.min(target.width, target.height) >= compactFloor - 0.5,
      `${label}: ${category.id} 触控目标 ${target?.width}x${target?.height}，低于 ${compactFloor}px`)
    const pressed = await page.evaluate(`document.querySelector('${category.id}').getAttribute('aria-pressed')`)
    check(failures, pressed === 'true', `${label}: ${category.id} 初始 aria-pressed=${pressed}`)
    const countsBefore = await page.probe(armorVisibilityProbe)
    await page.tap({ x: target.x, y: target.y, touch: true })
    const off = await page.waitForValue(`(() => ({
      pressed: document.querySelector('${category.id}').getAttribute('aria-pressed'),
      counts: (${armorVisibilityProbe.toString()})(),
    }))()`, (value) => value.pressed === 'false', { label: `${category.id} pressed off` })
    if (countsBefore[category.name] > 0) {
      check(failures, off.counts[category.name] === 0,
        `${label}: 关闭 ${category.id} 后仍有 ${off.counts[category.name]} 个网格可见（before=${JSON.stringify(countsBefore)}）`)
    }
    const targetAgain = await compactTarget(page, category.id)
    await page.tap({ x: targetAgain.x, y: targetAgain.y, touch: true })
    const on = await page.waitForValue(`(() => ({
      pressed: document.querySelector('${category.id}').getAttribute('aria-pressed'),
      counts: (${armorVisibilityProbe.toString()})(),
    }))()`, (value) => value.pressed === 'true', { label: `${category.id} pressed on` })
    if (countsBefore[category.name] > 0) {
      check(failures, on.counts[category.name] === countsBefore[category.name],
        `${label}: 恢复 ${category.id} 后网格可见数 ${on.counts[category.name]} 与初始 ${countsBefore[category.name]} 不一致`)
    }
    console.log(`[browser-armor-mobile] ${label} filter ${category.name}: before=${JSON.stringify(countsBefore)} off=${JSON.stringify(off.counts)} on=${JSON.stringify(on.counts)}`)
  }

  let realThickness = null
  const canvasPoints = [[0.4, 0.4], [0.5, 0.35], [0.35, 0.55], [0.45, 0.55], [0.3, 0.45], [0.55, 0.3]]
  for (const [fx, fy] of canvasPoints) {
    const point = await page.evaluate(`(() => {
      const canvas = document.querySelector('#canvas-container canvas')
      const stage = document.querySelector('[data-testid="armor-stage"]')
      if (!canvas || !stage) return null
      const r = stage.getBoundingClientRect()
      const x = r.left + r.width * ${fx}
      const y = r.top + r.height * ${fy}
      const hit = document.elementFromPoint(x, y)
      if (!(hit === canvas || canvas.contains(hit))) return null
      return { x, y }
    })()`)
    if (!point) continue
    await page.tap({ x: point.x, y: point.y, touch: true })
    await delay(250)
    const state = await page.evaluate(`(() => {
      const card = document.querySelector('#click-info')
      const part = document.querySelector('#click-part')
      const armor = document.querySelector('#click-armor')
      return { display: getComputedStyle(card).display, part: part?.textContent, armor: armor?.textContent }
    })()`)
    if (state.display !== 'none' && state.armor?.trim()) { realThickness = state; break }
  }
  check(failures, realThickness?.armor && /\d+\s*mm/.test(realThickness.armor),
    `${label}: 真实厚度点选没有产生厚度数值（${JSON.stringify(realThickness)}）`)
  console.log(`[browser-armor-mobile] ${label} real thickness result: ${JSON.stringify(realThickness)}`)

  const checkThicknessValue = async (part, armor, expected, labelText = '基础装甲') => {
    await page.evaluate(`(() => {
      document.querySelector('#click-part').textContent = ${JSON.stringify(part)}
      document.querySelector('#click-info .row > span').textContent = ${JSON.stringify(labelText)}
      document.querySelector('#click-armor').textContent = ${JSON.stringify(armor)}
      document.querySelector('#click-info').style.display = 'flex'
    })()`)
    await page.animationsSettled()
    const valueLayout = await page.probe(armorLayoutProbe)
    check(failures, valueLayout.clickInfo?.visible === true,
      `${label}: 厚度结果卡不可见（${JSON.stringify(valueLayout.clickInfo)}）`)
    check(failures, valueLayout.clickArmor?.visible === true && valueLayout.clickArmor.text === expected,
      `${label}: 厚度数值节点文本异常（${JSON.stringify(valueLayout.clickArmor)}）`)
    check(failures, valueLayout.clickArmor?.insideCard === true && valueLayout.clickArmor?.selfClipped === false,
      `${label}: 厚度数值节点被裁切（${JSON.stringify(valueLayout.clickArmor)}）`)
    check(failures, valueLayout.clickArmor?.insideContent === true,
      `${label}: 厚度数值超出结果卡可见内容区（card=${JSON.stringify(valueLayout.clickInfo)} value=${JSON.stringify(valueLayout.clickArmor)}）`)
    check(failures, valueLayout.clickInfo?.clipped === false
      && valueLayout.clickRow?.scrollWidth <= (valueLayout.clickInfo?.contentWidth ?? 0) + 1,
      `${label}: 厚度数值行横向溢出结果卡（row=${JSON.stringify(valueLayout.clickRow)} card=${JSON.stringify(valueLayout.clickInfo)}）`)
    check(failures, valueLayout.clickInfo.height <= resultHeightBudget(scenario.height),
      `${label}: 厚度结果卡高 ${valueLayout.clickInfo.height}px，超过预算 ${resultHeightBudget(scenario.height)}px`)
    console.log(`[browser-armor-mobile] ${label} thickness "${part} / ${armor}": card=${JSON.stringify(valueLayout.clickInfo)} value=${JSON.stringify(valueLayout.clickArmor)}`)
  }
  await checkThicknessValue('Hull', '200 mm', '200 mm', 'Base armor')
  await checkThicknessValue('炮塔正面附加装甲模块', '1280 mm', '1280 mm')

  const penetrationButton = await compactTarget(page, '#penetration-btn')
  check(failures, penetrationButton?.hit === true && penetrationButton?.inside === true,
    `${label}: 击穿模式开关不可触达（${JSON.stringify(penetrationButton)}）`)
  await page.tap({ x: penetrationButton.x, y: penetrationButton.y, touch: true })
  const penetrationState = await page.waitForValue(`(() => ({
    collision: document.querySelector('#collision-btn').getAttribute('aria-pressed'),
    penetration: document.querySelector('#penetration-btn').getAttribute('aria-pressed'),
    filtersHidden: document.querySelector('#armor-filters').hidden,
    clickDisplay: getComputedStyle(document.querySelector('#click-info')).display,
  }))()`, (value) => value.collision === 'false' && value.filtersHidden === true,
  { label: 'penetration mode restored' })
  check(failures, penetrationState.penetration === 'true' && penetrationState.clickDisplay === 'none',
    `${label}: 击穿模式恢复不完整（${JSON.stringify(penetrationState)}）`)
  const restoredLayout = await page.probe(armorLayoutProbe)
  check(failures, restoredLayout.viewToggle?.height <= compactFloor + 2 * (restoredLayout.sceneTokens.space1 ?? 3) + 2,
    `${label}: 恢复击穿模式后分段开关高度 ${restoredLayout.viewToggle?.height}px`)

  await page.probe(applyCompactResultBadge)
  await page.animationsSettled()
  const finalLayout = await page.probe(armorLayoutProbe)
  checkCompactLandscapeHud(failures, finalLayout, label, scenario.height)


  const badge = await compactTarget(page, '#traj-info')
  check(failures, badge?.hit === true && badge?.inside === true,
    `${label}: 默认展开态结果卡不可触达（${JSON.stringify(badge)}）`)
  const defaultExpanded = await page.evaluate(`(() => {
    const el = document.querySelector('#traj-info')
    const segment = el.querySelector('[data-card-title="segment"]')
    const r = el.getBoundingClientRect()
    const sr = segment?.getBoundingClientRect()
    return {
      expanded: el.classList.contains('is-expanded'),
      aria: el.getAttribute('aria-expanded'),
      height: Math.round(r.height),
      segmentVisible: !!segment && getComputedStyle(segment).display !== 'none' && sr.width > 0 && sr.height > 0,
      segmentText: segment?.textContent,
    }
  })()`)
  check(failures, defaultExpanded.expanded === true && defaultExpanded.aria === 'true'
    && defaultExpanded.segmentVisible && /击穿概率/.test(defaultExpanded.segmentText || ''),
    `${label}: 默认展开态明细行不可见（${JSON.stringify(defaultExpanded)}）`)
  check(failures, defaultExpanded.height <= 72,
    `${label}: 默认展开结果卡高 ${defaultExpanded.height}px，超过 72px`)
  const expandedLayout = await page.probe(armorLayoutProbe)
  check(failures, expandedLayout.trajInfo?.visible === true,
    `${label}: 默认展开结果卡不可见（${JSON.stringify(expandedLayout.trajInfo)}）`)
  for (const [name, rect] of [
    ['左上胶囊', expandedLayout.capsule],
    ['右侧射击面板', expandedLayout.rightBar],
    ['底部显示模式', expandedLayout.bottomBar],
    ['左下姿态面板', expandedLayout.turretControls],
  ]) {
    check(failures, !rectsOverlap(expandedLayout.trajInfo, rect),
      `${label}: 默认展开结果卡与${name}相交（result=${JSON.stringify(expandedLayout.trajInfo)} other=${JSON.stringify(rect)}）`)
  }

  await page.tap({ x: badge.x, y: badge.y, touch: true })
  const collapsedState = await page.waitForValue(`(() => {
    const el = document.querySelector('#traj-info')
    const r = el.getBoundingClientRect()
    return { expanded: el.classList.contains('is-expanded'), aria: el.getAttribute('aria-expanded'), height: Math.round(r.height) }
  })()`, (value) => value.expanded === false, { label: 'result details collapsed' })
  check(failures, collapsedState.aria === 'false' && collapsedState.height <= 40,
    `${label}: 结果卡收起异常（${JSON.stringify(collapsedState)}）`)

  const collapsedBadge = await compactTarget(page, '#traj-info')
  check(failures, collapsedBadge?.hit === true && collapsedBadge?.inside === true,
    `${label}: 收起态结果卡不可触达（${JSON.stringify(collapsedBadge)}）`)
  await page.tap({ x: collapsedBadge.x, y: collapsedBadge.y, touch: true })
  const reopenedCard = await page.waitForValue(`(() => {
    const el = document.querySelector('#traj-info')
    const segment = el.querySelector('[data-card-title="segment"]')
    const r = el.getBoundingClientRect()
    const sr = segment?.getBoundingClientRect()
    return {
      expanded: el.classList.contains('is-expanded'),
      aria: el.getAttribute('aria-expanded'),
      height: Math.round(r.height),
      segmentVisible: !!segment && getComputedStyle(segment).display !== 'none' && sr.width > 0 && sr.height > 0,
      segmentText: segment?.textContent,
    }
  })()`, (value) => value.expanded === true, { label: 'result details expanded again' })
  check(failures, reopenedCard.aria === 'true' && reopenedCard.segmentVisible && /击穿概率/.test(reopenedCard.segmentText || ''),
    `${label}: 结果卡重新展开后明细行不可见（${JSON.stringify(reopenedCard)}）`)
  check(failures, reopenedCard.height <= 72,
    `${label}: 重新展开结果卡高 ${reopenedCard.height}px，超过 72px`)

  check(failures, page.consoleErrors.length === 0, `${label}: JS errors: ${page.consoleErrors.join(' | ')}`)
  await env.chrome.client.send('Target.closeTarget', { targetId })
  results.push({ name: scenario.name, failures, viewport: `${scenario.width}x${scenario.height}` })
}

const PICKER_TANK_CACHE = {
  ...FIXTURE_TANK_CACHE,
  ...Object.fromEntries(Array.from({ length: 120 }, (_, index) => {
    const id = 10000 + index
    return [id, { ...FIXTURE_TANK_CACHE[FIXTURE_TANK_ID], id, name: `Picker Medium ${String(index).padStart(3, '0')}` }]
  })),
}
const PICKER_PAGE_SIZE = 48
// picker 断言只读裁切/命中/滚动几何；profile 仅用于确认 `data-ui-profile` 生效，
// 由 summer 全视口矩阵代表即可，主题值断言在其他专用场景（docs 桌面 / 3D roster）承担。
const PICKER_SCENARIOS = ['summer'].flatMap(profile => [
  { name: `armor-picker-390x844-${profile}`, width: 390, height: 844, touch: true, profile },
  { name: `armor-picker-1024x768-${profile}`, width: 1024, height: 768, touch: false, profile },
  { name: `armor-picker-1440x900-${profile}`, width: 1440, height: 900, touch: false, profile },
  { name: `armor-picker-3840x2160-${profile}`, width: 3840, height: 2160, deviceScaleFactor: 1, touch: false, profile, fillViewport: true },
  { name: `armor-picker-resize-${profile}`, width: 1440, height: 900, deviceScaleFactor: 1, touch: false, profile, resize: true },
])
function pickerCardsProbe() {
  const grid = document.querySelector('#tp-grid')
  const cards = [...grid.querySelectorAll('.tank-card')]
  const clipped = cards.filter(card => {
    const outer = card.getBoundingClientRect()
    const children = [...card.querySelectorAll('.tp-media, .tp-card-name, .tp-badges')]
    return children.length !== 3 || children.some(child => {
      const inner = child.getBoundingClientRect(), style = getComputedStyle(child)
      return inner.width <= 0 || inner.height <= 0 || style.visibility === 'hidden'
        || inner.top < outer.top - 1 || inner.bottom > outer.bottom + 1
    })
  })
  const first = cards[0], outer = first?.getBoundingClientRect(), name = first?.querySelector('.tp-card-name')?.getBoundingClientRect()
  const hit = name ? document.elementFromPoint(name.left + name.width / 2, name.top + name.height / 2) : null
  const last = cards.at(-1), lastName = last?.querySelector('.tp-card-name')?.getBoundingClientRect()
  const lastHit = lastName ? document.elementFromPoint(lastName.left + lastName.width / 2, lastName.top + lastName.height / 2) : null
  const rect = grid.getBoundingClientRect()
  return {
    count: cards.length, clipped: clipped.length, clippedNames: clipped.slice(0, 3).map(card => card.textContent.trim()),
    firstHeight: outer?.height, firstNameHit: !!first && !!hit && first.contains(hit),
    lastNameHit: !!last && !!lastHit && last.contains(lastHit),
    scrollTop: grid.scrollTop, scrollHeight: grid.scrollHeight, clientHeight: grid.clientHeight,
    pageScroll: { x: scrollX, y: scrollY },
    overflowX: grid.scrollWidth > grid.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1,
    wheel: { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) },
  }
}
function pickerInlineFiltersProbe() {
  const measure = selector => {
    const el = document.querySelector(selector)
    if (!el) return null
    const rect = el.getBoundingClientRect()
    return { width: Math.round(rect.width), height: Math.round(rect.height), visible: rect.width > 0 && rect.height > 0 }
  }
  const results = document.querySelector('#tp-grid')
  const resultsRect = results ? results.getBoundingClientRect() : null
  return {
    sheet: !!document.querySelector('.sheet'),
    moreOpen: document.querySelector('[data-testid="filter-toggle"]')?.getAttribute('aria-expanded') === 'true'
      && !!document.querySelector('[data-testid="tank-filters"]'),
    primaryBoxes: ['#tp-tier', '#tp-nation', '#tp-type'].map(measure),
    moreBoxes: ['#tp-category', '#tp-sort'].map(measure),
    resultsVisible: !!resultsRect && resultsRect.width > 0 && resultsRect.height > 0,
  }
}
async function runPickerCardsScenario(env, scenario) {
  const failures = []
  const { targetId, sessionId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  lastPage = page
  const PICKER_TOTAL = Object.keys(PICKER_TANK_CACHE).length
  const exhaustPicker = async (total) => {
    for (let attempt = 0; attempt < 10; attempt++) {
      const count = await page.evaluate(`document.querySelectorAll('#tp-grid .tank-card').length`)
      if (count >= total) return count
      const probe = await page.probe(pickerCardsProbe)
      await env.chrome.client.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...probe.wheel, deltaX: 0, deltaY: probe.scrollHeight }, sessionId)
      await page.waitForValue(`document.querySelectorAll('#tp-grid .tank-card').length`, next => next > count,
        { timeout: 3000, label: 'roster growth after wheel' }).catch(() => {})
    }
    return page.evaluate(`document.querySelectorAll('#tp-grid .tank-card').length`)
  }
  await page.enable(); await page.emulate(scenario)
  await page.goto(`${env.origin}/?view=home&ws-auth=1`)
  await page.evaluate(`localStorage.setItem('wotb-ui-profile', ${JSON.stringify(scenario.profile)})`)
  await page.goto(`${env.origin}/?view=agent-armor&ws-auth=1&tank=${FIXTURE_TANK_ID}&assets=${encodeURIComponent(env.pickerAssets)}`)
  await page.waitFor(() => !document.querySelector('[data-testid="scene3d-loading"]') && !document.querySelector('[data-testid="scene3d-error"]') && document.querySelector('#target-select')?.disabled === false,
    { timeout: 30000, label: 'picker fixture initialized' })
  const initialChrome = await page.probe(armorLayoutProbe)
  if (!initialChrome.selectors?.visible) {
    await page.tap({ ...initialChrome.tools.center, touch: scenario.touch })
  }
  await page.evaluate(`document.getElementById('target-select').scrollIntoView({ block: 'nearest' })`)
  await delay(80)
  const controls = await page.probe(armorLayoutProbe)
  await page.tap({ x: controls.targetSelect.left + controls.targetSelect.width / 2, y: controls.targetSelect.top + controls.targetSelect.height / 2, touch: scenario.touch })
  await page.waitFor(() => !!document.querySelector('#tank-picker.open') && document.querySelectorAll('#tp-grid .tank-card').length >= 48,
    { timeout: 5000, label: 'first roster page' })
  if (scenario.fillViewport) {
    await page.waitForValue(`document.querySelectorAll('#tp-grid .tank-card').length`, count => count > PICKER_PAGE_SIZE,
      { timeout: 5000, label: 'large viewport auto-fills' }).catch(() => {})
  }
  const initial = await page.probe(pickerCardsProbe)
  check(failures, await page.evaluate('document.documentElement.dataset.uiProfile') === scenario.profile,
    `${scenario.name}: requested presentation profile must be active`)
  check(failures, initial.clipped === 0 && initial.firstNameHit,
    `${scenario.name}: picker clips image/name/metadata or hides the name hit target: ${JSON.stringify(initial)}`)
  check(failures, initial.scrollHeight > initial.clientHeight && !initial.overflowX,
    `${scenario.name}: roster must scroll vertically without horizontal overflow: ${JSON.stringify(initial)}`)
  check(failures, scenario.fillViewport ? initial.count > PICKER_PAGE_SIZE : initial.count === PICKER_PAGE_SIZE,
    `${scenario.name}: first page fills/chunks the viewport as expected: ${JSON.stringify(initial)}`)
  if (failures.length === 0) {
    if (scenario.resize) {
      await page.emulate({ ...scenario, width: 3840, height: 2160, deviceScaleFactor: 1 })
      await page.waitForValue(`document.querySelectorAll('#tp-grid .tank-card').length`, count => count > initial.count,
        { timeout: 5000, label: 'resize appends a page without input' }).catch(() => {})
      const resized = await page.evaluate(`document.querySelectorAll('#tp-grid .tank-card').length`)
      check(failures, resized > initial.count,
        `${scenario.name}: resize must append a page before scrolling (${resized}/${PICKER_TOTAL}, initial ${initial.count})`)
    }
    const loadedCount = await exhaustPicker(PICKER_TOTAL)
    check(failures, loadedCount === PICKER_TOTAL,
      `${scenario.name}: scroll loads the remaining roster pages (${loadedCount}/${PICKER_TOTAL})`)
    if (scenario.fillViewport) {
      await page.evaluate(`document.getElementById('tp-search')?.focus()`)
      await env.chrome.client.send('Input.insertText', { text: 'Picker' }, sessionId)
      const filteredCount = await exhaustPicker(120)
      check(failures, filteredCount === 120,
        `${scenario.name}: filter refills the large visible picker (${filteredCount}/120)`)
    }
    const loaded = await page.probe(pickerCardsProbe)
    await env.chrome.client.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...loaded.wheel, deltaX: 0, deltaY: loaded.scrollHeight }, sessionId)
    await page.waitForValue(`(${pickerCardsProbe.toString()})().lastNameHit`, hit => hit === true,
      { timeout: 5000, label: 'last roster card can be reached' })
    const scrolled = await page.probe(pickerCardsProbe)
    check(failures, scrolled.scrollTop > 0 && scrolled.clipped === 0 && scrolled.lastNameHit && !scrolled.overflowX,
      `${scenario.name}: appended roster cards must remain whole after real scrolling: ${JSON.stringify(scrolled)}`)
    const close = (await page.probe(armorLayoutProbe)).pickerClose
    await page.installInputTrace()
    await page.evaluate(`(() => {
      window.__pickerCloseClick = null
      document.addEventListener('click', event => {
        window.__pickerCloseClick = { trusted: event.isTrusted, button: event.target.closest('button')?.id || null }
      }, { once: true, capture: true })
    })()`)
    await page.tap({ x: close.left + close.width / 2, y: close.top + close.height / 2, touch: scenario.touch })
    const closed = await page.waitFor(() => !document.querySelector('#tank-picker.open'), { timeout: 5000, label: 'picker closed after raw input' }).then(() => true).catch(() => false)
    const trace = await page.inputTrace()
    const closeClick = await page.evaluate('window.__pickerCloseClick')
    const pageScroll = await page.evaluate('({ x: scrollX, y: scrollY })')
    check(failures, scrolled.pageScroll.x === initial.pageScroll.x && scrolled.pageScroll.y === initial.pageScroll.y
      && pageScroll.x === initial.pageScroll.x && pageScroll.y === initial.pageScroll.y,
      `${scenario.name}: scrolling at the roster boundary must not move the outer page: ${JSON.stringify({ initial: initial.pageScroll, beforeClose: scrolled.pageScroll, afterClose: pageScroll })}`)
    check(failures, closed && trace.clickCount === 1 && closeClick?.trusted && closeClick.button === 'tp-close',
      `${scenario.name}: picker close requires a trusted click on the close button and closed state: ${JSON.stringify({ trace, closeClick })}`)
  }
  await env.chrome.client.send('Target.closeTarget', { targetId })
  results.push({ name: scenario.name, failures, viewport: `${scenario.width}x${scenario.height}` })
}

const CONTEXT_LOSS_SCENARIO = { name: 'armor-context-lost-init', width: 1024, height: 768, touch: false }
const CONTEXT_LOSS_SELECTION_SCENARIO = { name: 'armor-context-lost-selection', width: 1024, height: 768, touch: false }
const CONTEXT_LOSS_SELECTION_TANK_CACHE = {
  ...FIXTURE_TANK_CACHE,
  [FIXTURE_SECOND_TANK_ID]: { id: FIXTURE_SECOND_TANK_ID, name: 'Fixture Heavy', tier: 8, nation: 'ussr', type: 'heavyTank' },
}

async function selectSecondFixtureTarget(page) {
  await page.waitFor(() => {
    const button = document.querySelector('#target-select')
    return !!button && !button.disabled
  }, { timeout: 30000, label: 'viewer ready for target selection' })
  await page.probe(() => {
    const cover = document.querySelector('[data-testid=armor-loadout-target]')
    if (cover.ariaExpanded !== 'true') cover.click()
    document.querySelector('#target-select').click()
  })
  await page.waitFor(() => !!document.querySelector('#tank-picker.open')
    && document.querySelectorAll('[data-testid="tank-card"]').length >= 2,
  { timeout: 5000, label: 'target picker with second fixture tank' })
  const selected = await page.evaluate(`(() => {
    const card = document.querySelector('[data-testid="tank-card"][data-tank-id="${FIXTURE_SECOND_TANK_ID}"]')
    if (!card) return null
    card.click()
    return card.querySelector('.tp-card-name')?.textContent || null
  })()`)
  if (!selected) throw new Error('second fixture tank card missing')
  await page.waitFor(() => {
    const picker = document.querySelector('#tank-picker.open')
    const target = document.querySelector('#target-select')
    return !picker && !!target && !target.disabled
  }, { timeout: 30000, label: 'second fixture target loaded' })
  const text = await page.evaluate(`document.querySelector('#target-select')?.textContent || ''`)
  if (!text.includes(selected)) throw new Error(`target label did not switch to ${selected}: ${text}`)
  return selected
}

async function runContextLossScenario(env, scenario, { prepare = null, verify = null, assets = null } = {}) {
  const failures = []
  const { targetId, sessionId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  lastPage = page
  await page.enable()
  await page.emulate(scenario)
  await page.goto(`${env.origin}/?view=agent-armor&ws-auth=1&tank=${FIXTURE_TANK_ID}&assets=${encodeURIComponent(assets || env.assets)}`)
  await page.waitFor(() => !!document.querySelector('#canvas-container canvas'), { label: 'canvas before context loss' })
  const prepared = prepare ? await prepare(page) : null
  const lost = await page.evaluate(`(() => {
    const canvas = document.querySelector('#canvas-container canvas')
    const gl = canvas && canvas.getContext('webgl2')
    const ext = gl && gl.getExtension('WEBGL_lose_context')
    if (!ext) return false
    ext.loseContext()
    return true
  })()`)
  check(failures, lost === true, `${scenario.name}: WEBGL_lose_context 不可用，无法模拟 context lost`)
  const errorSeen = await page.waitFor(
    () => !!document.querySelector('[data-testid="scene3d-error"]'),
    { timeout: 5000, label: 'context-lost error card' },
  ).then(() => true).catch(() => false)
  check(failures, errorSeen, `${scenario.name}: context lost 后没有显示错误卡`)
  const errorText = await page.evaluate(`document.querySelector('[data-testid="scene3d-error"]')?.textContent || ''`)
  check(failures, /3D|WebGL|context/i.test(errorText),
    `${scenario.name}: context-lost 错误卡文案异常：${JSON.stringify(errorText.slice(0, 160))}`)
  await delay(1500)
  const afterLoad = await page.evaluate(`(() => ({
    error: !!document.querySelector('[data-testid="scene3d-error"]'),
    loading: !!document.querySelector('[data-testid="scene3d-loading"]'),
    retry: !!document.querySelector('[data-testid="scene3d-retry"]'),
  }))()`)
  check(failures, afterLoad.error && afterLoad.retry && !afterLoad.loading,
    `${scenario.name}: context-lost 错误态被后续加载覆盖（${JSON.stringify(afterLoad)}）`)
  const retry = await page.evaluate(`(() => {
    const button = document.querySelector('[data-testid="scene3d-retry"]')
    if (!button) return null
    const rect = button.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })()`)
  check(failures, !!retry, `${scenario.name}: 错误卡没有可点击的重试按钮`)
  if (retry) await page.tap({ ...retry, touch: scenario.touch })
  const recovered = await page.waitFor(() => {
    const error = document.querySelector('[data-testid="scene3d-error"]')
    const loading = document.querySelector('[data-testid="scene3d-loading"]')
    const target = document.querySelector('#target-select')
    return !error && !loading && !!target && !target.disabled
  }, { timeout: 30000, label: 'context-lost retry recreates the renderer' }).then(() => true).catch(() => false)
  check(failures, recovered, `${scenario.name}: 重试没有重建 renderer/恢复场景`)
  if (recovered && verify) await verify(page, prepared, failures)
  await env.chrome.client.send('Target.closeTarget', { targetId })
  results.push({ name: scenario.name, failures, viewport: `${scenario.width}x${scenario.height}` })
}

const CONTEXT_LOSS_ROUTE_REBUILD_SCENARIO = { name: 'armor-context-lost-route-rebuild', width: 1024, height: 768, touch: false }
async function runContextLossRouteRebuildScenario(env, scenario) {
  const failures = []
  const { targetId, sessionId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  lastPage = page
  await page.enable()
  await page.emulate(scenario)
  await page.goto(`${env.origin}/?view=agent-armor&ws-auth=1&tank=${FIXTURE_TANK_ID}&shooter=${FIXTURE_TANK_ID}&assets=${encodeURIComponent(env.contextLossRouteRebuildAssets)}`)
  await selectSecondFixtureTarget(page)
  await page.evaluate(`window.__OLD_ARMOR_CANVAS__ = document.querySelector('#canvas-container canvas')`)
  const navigated = await page.evaluate(`(() => {
    const router = document.querySelector('#app').__vue_app__.config.globalProperties.$router
    const query = Object.fromEntries(new URLSearchParams(location.search))
    query.shooter = '${FIXTURE_SECOND_TANK_ID}'
    return router.push({ query }).then(() => true).catch(() => false)
  })()`)
  check(failures, navigated === true, `${scenario.name}: same-view 导航失败`)
  const replaced = await page.waitFor(() => {
    const canvas = document.querySelector('#canvas-container canvas')
    return !!canvas && canvas !== window.__OLD_ARMOR_CANVAS__
  }, { timeout: 10000, label: 'route rebuild creates the replacement canvas' }).then(() => true).catch(() => false)
  check(failures, replaced, `${scenario.name}: 路由重建没有生成新 canvas`)
  const lost = await page.evaluate(`(() => {
    const canvas = document.querySelector('#canvas-container canvas')
    const gl = canvas && canvas.getContext('webgl2')
    const ext = gl && gl.getExtension('WEBGL_lose_context')
    if (!ext) return false
    ext.loseContext()
    return true
  })()`)
  check(failures, lost === true, `${scenario.name}: WEBGL_lose_context 不可用`)
  const errorSeen = await page.waitFor(() => !!document.querySelector('[data-testid="scene3d-error"]'),
    { timeout: 5000, label: 'route-rebuild context-lost error card' }).then(() => true).catch(() => false)
  check(failures, errorSeen, `${scenario.name}: 重建期间 context lost 没有显示错误卡`)
  const retry = await page.evaluate(`(() => {
    const button = document.querySelector('[data-testid="scene3d-retry"]')
    if (!button) return null
    const rect = button.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })()`)
  if (retry) await page.tap({ ...retry, touch: scenario.touch })
  const recovered = await page.waitFor(() => {
    const error = document.querySelector('[data-testid="scene3d-error"]')
    const loading = document.querySelector('[data-testid="scene3d-loading"]')
    const target = document.querySelector('#target-select')
    return !error && !loading && !!target && !target.disabled
  }, { timeout: 30000, label: 'route-rebuild retry recreates the renderer' }).then(() => true).catch(() => false)
  check(failures, recovered, `${scenario.name}: 重试没有重建 renderer/恢复场景`)
  const labels = await page.evaluate(`(() => ({
    target: document.querySelector('#target-select')?.textContent || '',
    shooter: document.querySelector('#shooter-select')?.textContent || '',
  }))()`)
  // 目标选择已立即同步到 URL；随后路由把 shooter 改为第二辆，重试应恢复最新的
  // target/shooter（都是 Fixture Heavy），而不是旧路由里的 Fixture Medium。
  check(failures, labels.target.includes('Fixture Heavy') && labels.shooter.includes('Fixture Heavy'),
    `${scenario.name}: retry 恢复了上一条路由的选择（${JSON.stringify(labels)}）`)
  check(failures, page.consoleErrors.length === 0, `${scenario.name}: JS errors: ${page.consoleErrors.join(' | ')}`)
  await env.chrome.client.send('Target.closeTarget', { targetId })
  results.push({ name: scenario.name, failures, viewport: `${scenario.width}x${scenario.height}` })
}

const STAGGERED_LOAD_SCENARIO = { name: 'armor-staggered-visual-first', width: 1024, height: 768, touch: false }
async function runStaggeredLoadScenario(env, scenario) {
  const failures = []
  const { targetId, sessionId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  lastPage = page
  await page.enable()
  await page.emulate(scenario)
  await page.goto(`${env.origin}/?view=agent-armor&ws-auth=1&tank=${FIXTURE_TANK_ID}&assets=${encodeURIComponent(env.staggeredAssets)}`)
  await page.waitFor(() => !!document.querySelector('[data-testid="armor-stage"]'), { label: 'armor stage' })
  await page.waitFor(() => { const button = document.getElementById('collision-btn'); return !!button && !button.disabled },
    { timeout: 10000, label: 'viewer controls ready' })
  const beforeLoad = await page.evaluate('window.__LOAD__')
  check(failures, beforeLoad !== 'ok:' + FIXTURE_TANK_ID,
    `${scenario.name}: visual 在开启碰撞前已完成，竞态未被复现（__LOAD__=${beforeLoad}）`)
  const clicked = await page.evaluate(`(() => {
    const button = document.getElementById('collision-btn')
    if (!button) return null
    button.click()
    return button.getAttribute('aria-pressed')
  })()`)
  check(failures, clicked === 'true', `${scenario.name}: 碰撞模式未在 armor 加载前开启（aria-pressed=${clicked}）`)
  await page.waitFor(() => !document.querySelector('[data-testid="scene3d-loading"]') && !document.querySelector('[data-testid="scene3d-error"]') && !document.querySelector('#target-select').disabled,
    { timeout: 30000, label: 'staggered visual/armor load ready' })
  const state = await page.evaluate(`(() => {
    const debug = window.__DBG__
    let primarySample = null
    let spacedSample = null
    if (debug && debug.scene) {
      debug.scene.traverse(node => {
        if (!node.isMesh || !node.visible || node.userData.armorSection === 'deco') return
        if (node.userData.armorSection === 'spaced') {
          if (!spacedSample) spacedSample = node
        } else if (!primarySample && /_armor_/.test(node.name || '')) {
          primarySample = node
        }
      })
    }
    let moduleSample = null
    let visibleBodyMeshes = 0
    let visibleModuleMeshes = 0
    if (debug && debug.tankModel) {
      debug.tankModel.traverse(node => {
        if (!node.isMesh || !node.visible) return
        const section = node.userData.armorSection
        if (section === 'chassis' || section === 'gunBarrel') {
          visibleModuleMeshes++
          if (!moduleSample) moduleSample = node
        } else visibleBodyMeshes++
      })
    }
    const sample = node => node && node.material ? {
      opacity: node.material.opacity,
      depthWrite: node.material.depthWrite,
      outlines: node.children.filter(child => child.isLineSegments).length,
    } : null
    return {
      load: window.__LOAD__,
      collision: document.getElementById('collision-btn').getAttribute('aria-pressed'),
      tankVisible: debug && debug.tankModel ? debug.tankModel.visible : null,
      visibleBodyMeshes,
      visibleModuleMeshes,
      primary: sample(primarySample),
      spaced: sample(spacedSample),
      module: sample(moduleSample),
    }
  })()`)
  check(failures, state.load === 'ok:' + FIXTURE_TANK_ID,
    `${scenario.name}: visual 先完成时加载未收敛（__LOAD__=${state.load}）`)
  check(failures, state.collision === 'true',
    `${scenario.name}: armor 就绪后碰撞模式丢失（aria-pressed=${state.collision}）`)
  check(failures, state.tankVisible === true && state.visibleBodyMeshes === 0,
    `${scenario.name}: armor 就绪后视觉车体仍可见（tankVisible=${state.tankVisible}, body=${state.visibleBodyMeshes}）`)
  check(failures, state.visibleModuleMeshes > 0,
    `${scenario.name}: 厚度视图未保留炮管/履带碰撞体（modules=${state.visibleModuleMeshes}）`)
  check(failures, !!state.primary && state.primary.opacity === 1
    && state.primary.depthWrite === true && state.primary.outlines > 0,
    `${scenario.name}: primary 厚度材质不是不透明平涂+勾线（${JSON.stringify(state.primary)}）`)
  check(failures, !!state.spaced && state.spaced.opacity >= 0.5 && state.spaced.opacity <= 1
    && state.spaced.depthWrite === true && state.spaced.outlines > 0,
    `${scenario.name}: spaced 厚度材质透明度/勾线异常（${JSON.stringify(state.spaced)}）`)
  check(failures, !!state.module && Math.abs(state.module.opacity - 0.125) < 1e-6
    && state.module.depthWrite === false && state.module.outlines > 0,
    `${scenario.name}: external 厚度材质不是 1/8 透明+不写深度+勾线（${JSON.stringify(state.module)}）`)

  const leftTrackSpot = await page.evaluate(`(() => {
    const H = window.__armorRicochet
    const canvas = document.querySelector('#canvas-container canvas')
    if (!H || !canvas) return null
    const rect = canvas.getBoundingClientRect()
    for (let y = 20; y < canvas.height - 20; y += 8) {
      for (let x = 20; x < canvas.width - 20; x += 8) {
        const px = rect.left + x, py = rect.top + y
        if (document.elementFromPoint(px, py) !== canvas) continue
        const hits = H.__raytrace(px, py) || []
        // 必须选“首个命中就是履带”的像素：履带后面的 chassis 命中不能代表可见表面，
        // 点击链会先选到前面的车体装甲板。
        const hit = hits[0]
        if (hit && hit.sec === 'chassis' && /trackL|_L_/.test(hit.name || '')) return { x: px, y: py }
      }
    }
    return null
  })()`)
  check(failures, !!leftTrackSpot, `${scenario.name}: 夹具未找到左侧履带像素`)
  if (leftTrackSpot) {
    // 该场景是桌面鼠标模拟（touch:false）；用 touch 事件不会产生 pointer 点击。
    await page.tap({ x: leftTrackSpot.x, y: leftTrackSpot.y, touch: false })
    await delay(150)
    const group = await page.evaluate(`(() => {
      const tank = window.__DBG__ && window.__DBG__.tankModel
      if (!tank) return null
      let left = 0, leftOpaque = 0, right = 0, rightOpaque = 0
      const parts = []
      tank.traverse(node => {
        if (!node.isMesh || node.userData.armorSection !== 'chassis') return
        const opacity = node.material ? node.material.opacity : null
        const opaque = opacity === 1
        const plate = node.userData.armorPlateId
        parts.push({ name: node.name, plate, opacity })
        if (plate === 'leftTrack') {
          left++
          if (opaque) leftOpaque++
        } else if (plate === 'rightTrack') {
          right++
          if (opaque) rightOpaque++
        }
      })
      const card = document.querySelector('#click-part')
      return { left, leftOpaque, right, rightOpaque, part: card ? card.textContent : null, parts }
    })()`)
    console.log(`[browser-armor-mobile] ${scenario.name} left track click: spot=${JSON.stringify(leftTrackSpot)} group=${JSON.stringify(group)}`)
    check(failures, !!group && group.left > 0 && group.leftOpaque === group.left && group.rightOpaque === 0,
      `${scenario.name}: 点击左侧履带未整侧高亮（${JSON.stringify(group)}）`)
  }
  check(failures, page.consoleErrors.length === 0, `${scenario.name}: JS errors: ${page.consoleErrors.join(' | ')}`)
  await env.chrome.client.send('Target.closeTarget', { targetId })
  results.push({ name: scenario.name, failures, viewport: `${scenario.width}x${scenario.height}` })
}


async function runDynamicArmorScenario(env, scenario) {
  const failures = []
  const { targetId, sessionId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  lastPage = page
  await page.enable()
  await page.emulate(scenario)
  await page.goto(`${env.origin}/?view=agent-armor&tank=17777&heatmap=0&assets=${encodeURIComponent(env.compactAssets)}`)
  await page.waitFor(() => document.querySelector('#armor-state-opt img')?.naturalWidth > 0
    && !document.querySelector('[data-testid="scene3d-loading"]')
    && document.querySelector('#armor-state-toggle')?.getClientRects().length > 0, { label: 'dynamic armor icon and scene ready' })
  const state = `(() => ({
    checked: document.querySelector('#armor-state-toggle').checked,
    inRightBar: !!document.querySelector('#corner-tr #armor-state-opt img'),
    model: document.querySelector('#armor-model-btn').ariaPressed,
    toolsClosed: document.querySelector('[data-testid="armor-loadout-target"]').ariaExpanded === 'false',
  }))()`
  const initial = await page.evaluate(state)
  check(failures, !initial.checked && initial.inRightBar && initial.model === 'true' && initial.toolsClosed,
    `dynamic vehicle should show its inactive icon in the right bar and respect heatmap=0: ${JSON.stringify(initial)}`)
  await page.tapSelector('#armor-state-toggle', scenario.touch)
  await page.waitForValue(state, value => value.checked, { label: 'activate dynamic armor' })
  await page.tapSelector('#armor-state-toggle', scenario.touch)
  await page.waitForValue(state, value => !value.checked, { label: 'return to default armor state' })
  check(failures, page.consoleErrors.length === 0, page.consoleErrors.join(' | '))
  await env.chrome.client.send('Target.closeTarget', { targetId })
  results.push({ name: scenario.name, failures, viewport: `${scenario.width}x${scenario.height}` })
}

const scenarioArgs = parseScenarioArgs(process.argv.slice(2))
const chrome = findChrome()
const { server, origin } = await startFixtureServer()
const assets = await startFixtureAssetPack()
const compactAssets = await startFixtureAssetPack({ tankCache: { ...FIXTURE_TANK_CACHE, 17777: { ...FIXTURE_TANK_CACHE[FIXTURE_TANK_ID], id: 17777, name: 'Fixture dynamic armor' } }, extraRoutes: {
  '/research/devices.json': { type: 'application/json', body: JSON.stringify({ meta: { gameVersion: 'fixture' }, devices: [], presets: [] }) },
} })
const staggeredAssets = await startFixtureAssetPack({ delays: { armor: 6000, visual: 4000 } })
const pickerAssets = await startFixtureAssetPack({ tankCache: PICKER_TANK_CACHE })
const contextLossSelectionAssets = await startFixtureAssetPack({ tankCache: CONTEXT_LOSS_SELECTION_TANK_CACHE })
const contextLossRouteRebuildAssets = await startFixtureAssetPack({
  tankCache: CONTEXT_LOSS_SELECTION_TANK_CACHE,
  delays: { tankCache: 1500 },
})
let chromeCdp = null

try {
  chromeCdp = await launchChromeForCdp(chrome, {
    extraArgs: [
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--enable-unsafe-swiftshader',
    ],
  })
  const env = { origin, chrome: chromeCdp, assets: assets.origin, compactAssets: compactAssets.origin, pickerAssets: pickerAssets.origin, staggeredAssets: staggeredAssets.origin, contextLossSelectionAssets: contextLossSelectionAssets.origin, contextLossRouteRebuildAssets: contextLossRouteRebuildAssets.origin }
  const shotContext = { results, trackPage: page => { lastPage = page } }
  const runs = [
    { scenario: hudBoundary, run: () => runHudBoundary(env) },
    ...SHOT_SCENARIOS.map(scenario => ({ scenario, run: () => runShotActionsScenario(env, scenario, shotContext) })),
    ...SHOT_LANDSCAPE_SCENARIOS.map(scenario => ({ scenario, run: () => runShotLandscapeScenario(env, scenario, shotContext) })),
    ...COMPACT_LANDSCAPE_SCENARIOS.map(scenario => ({ scenario, run: () => runCompactLandscapeScenario(env, scenario) })),
    ...MOBILE_SCENARIOS.map((scenario) => ({ scenario, run: () => runMobileScenario(env, scenario) })),
    { scenario: DYNAMIC_SCENARIO, run: () => runDynamicArmorScenario(env, DYNAMIC_SCENARIO) },
    { scenario: BACK_SCENARIO, run: () => runMobileBackScenario(env, BACK_SCENARIO) },
    ...DESKTOP_SCENARIOS.map((scenario) => ({ scenario, run: () => runDesktopScenario(env, scenario) })),
    { scenario: STAGGERED_LOAD_SCENARIO, run: () => runStaggeredLoadScenario(env, STAGGERED_LOAD_SCENARIO) },
    { scenario: CONTEXT_LOSS_SCENARIO, run: () => runContextLossScenario(env, CONTEXT_LOSS_SCENARIO) },
    {
      scenario: CONTEXT_LOSS_SELECTION_SCENARIO,
      run: () => runContextLossScenario(env, CONTEXT_LOSS_SELECTION_SCENARIO, {
        assets: env.contextLossSelectionAssets,
        prepare: selectSecondFixtureTarget,
        verify: async (page, expected, failures) => {
          const text = await page.evaluate(`document.querySelector('#target-select')?.textContent || ''`)
          check(failures, !!expected && text.includes(expected),
            `${CONTEXT_LOSS_SELECTION_SCENARIO.name}: context-loss retry 丢失了 picker 选择（期望 ${expected}，实际 ${JSON.stringify(text)}）`)
        },
      }),
    },
    { scenario: CONTEXT_LOSS_ROUTE_REBUILD_SCENARIO, run: () => runContextLossRouteRebuildScenario(env, CONTEXT_LOSS_ROUTE_REBUILD_SCENARIO) },
    { scenario: ASSETLESS_SCENARIO, run: () => runMobileScenario(env, ASSETLESS_SCENARIO) },
    ...PICKER_SCENARIOS.map(scenario => ({ scenario, run: () => runPickerCardsScenario(env, scenario) })),
  ]
  const { nameFilter, shard } = scenarioArgs
  const named = nameFilter ? runs.filter(({ scenario }) => scenario.name.includes(nameFilter)) : runs
  const selected = selectShard(named, scenarioArgs)
  const shardLabel = shard?.label ?? 'full'
  console.log(`[browser-armor-mobile] shard=${shardLabel} selected=${selected.length}`)
  const suiteStartedAt = performance.now()
  let failed = 0
  for (const { scenario, run } of selected) {
    const startedAt = performance.now()
    try {
      await run()
    } catch (error) {
      results.push({
        name: scenario.name,
        failures: [error.message, ...(lastPage ? await lastPage.diagnose(armorLayoutProbe).catch(() => []) : [])],
        viewport: `${scenario.width}x${scenario.height}`,
      })
    }
    const elapsed = Math.round(performance.now() - startedAt)
    const result = results.at(-1)
    if (result.failures.length === 0) {
      console.log(`[browser-armor-mobile] ${result.name} OK (${result.viewport}) elapsed=${elapsed}ms`)
      continue
    }
    failed += 1
    console.error(`[browser-armor-mobile] ${result.name} FAILED (${result.viewport}) elapsed=${elapsed}ms`)
    for (const failure of result.failures) console.error(`  - ${failure}`)
  }
  if (failed > 0) process.exitCode = 1
  console.log(`[browser-armor-mobile] summary shard=${shardLabel} selected=${selected.length} passed=${results.length - failed} failed=${failed} elapsed=${Math.round(performance.now() - suiteStartedAt)}ms`)
} finally {
  if (chromeCdp) await chromeCdp.close()
  await server.close()
  await assets.close()
  await compactAssets.close()
  await staggeredAssets.close()
  await pickerAssets.close()
  await contextLossSelectionAssets.close()
  await contextLossRouteRebuildAssets.close()
}
