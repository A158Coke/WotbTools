export function armorLayoutProbe() {
  const box = (selector) => {
    const element = document.querySelector(selector)
    if (!element) return null
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return {
      top: Math.round(rect.top), bottom: Math.round(rect.bottom),
      left: Math.round(rect.left), right: Math.round(rect.right),
      width: Math.round(rect.width), height: Math.round(rect.height),
      display: style.display,
      visible: rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden',
    }
  }
  const tools = document.querySelector('[data-testid="armor-loadout-target"]')
  const toolsRect = tools ? tools.getBoundingClientRect() : null
  const toolsCenter = toolsRect
    ? { x: Math.round(toolsRect.left + toolsRect.width / 2), y: Math.round(toolsRect.top + toolsRect.height / 2) }
    : null
  const toolsHit = toolsCenter ? document.elementFromPoint(toolsCenter.x, toolsCenter.y) : null
  const root = document.querySelector('.armor-view')
  const rootStyle = root ? getComputedStyle(root) : null
  const sceneToken = (name) => {
    const value = rootStyle?.getPropertyValue(name).trim() || ''
    return value.endsWith('px') ? Number.parseFloat(value) : null
  }
  const stage = document.querySelector('[data-testid="armor-stage"]')
  const viewToggle = document.querySelector('#view-toggle')
  const turretRows = [...document.querySelectorAll('#turret-controls .ctrl-row')].map((row) => row.getBoundingClientRect())
  return {
    url: location.href,
    viewport: { width: innerWidth, height: innerHeight },
    horizontalOverflow: {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    },
    coarse: matchMedia('(pointer: coarse)').matches,
    sceneTokens: {
      space1: sceneToken('--space-1'),
      space2: sceneToken('--space-2'),
      space5: sceneToken('--space-5'),
      hitComfortable: sceneToken('--hit-min-comfortable'),
    },
    hasStage: !!stage,
    unsupported: !!document.querySelector('[data-testid="scene3d-unsupported"]'),
    root: box('.armor-view'),
    topBar: box('#corner-tl'),
    rightBar: box('#corner-tr'),
    hasSeparateReadouts: !!document.querySelector('#armor-readouts, #armor-distance, .hud-summary'),
    heading: box('.armor-vehicle-heading'),
    // Only the blocking error state moves the normal exit above the overlay.
    unifiedVehicleCard: (document.querySelector('[data-testid="scene3d-error"]')
      ? !!document.querySelector('.armor-view > .armor-standalone-exit, .armor-shot-header .armor-shot-back')
      : !document.querySelector('.armor-back') || !!document.querySelector('#corner-tl .armor-back'))
      && ['#info-panel', '#turret-controls']
        .every(selector => !document.querySelector(selector) || !!document.querySelector('#corner-tl ' + selector)),
    rightControls: [...document.querySelectorAll('#corner-tr :is(.hud-shell, .hud-eq, .armor-rail-control)')]
      .map(control => control.getBoundingClientRect())
      .filter(rect => rect.width > 0 && rect.height > 0)
      .map(rect => ({ x: (rect.left + rect.right) / 2, top: rect.top, bottom: rect.bottom })),
    bottomBar: box('#armor-display-panel'),
    infoPanel: box('#info-panel'),
    selectors: box('#armor-loadout-panel-target'),
    shooterCover: box('[data-testid=armor-loadout-shooter]'),
    targetCover: box('[data-testid=armor-loadout-target]'),
    back: box('.armor-back'),
    viewToggle: box('#view-toggle'),
    viewToggleDisplay: viewToggle ? getComputedStyle(viewToggle).display : null,
    shellSelectClipped: (() => {
      const select = document.querySelector('#shell-select')
      if (!select || select.getClientRects().length === 0) return null
      const widest = [...select.options].reduce((max, option) => Math.max(max, option.textContent.length), 0)
      return { widestOptionChars: widest, scrollWidth: select.scrollWidth, clientWidth: select.clientWidth, clipped: select.scrollWidth > select.clientWidth + 1 }
    })(),
    viewToggleButtons: [...document.querySelectorAll('#view-toggle button')].map((button) => {
      const rect = button.getBoundingClientRect()
      return {
        text: button.getAttribute('aria-label') ?? button.textContent.trim(),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        visible: button.getClientRects().length > 0,
      }
    }),
    turretControls: box('#turret-controls'),
    capsule: (() => {
      const back = box('.armor-back')
      const card = box('#corner-tl')
      if (!back) return card
      if (!card) return back
      const top = Math.min(back.top, card.top)
      const bottom = Math.max(back.bottom, card.bottom)
      const left = Math.min(back.left, card.left)
      const right = Math.max(back.right, card.right)
      return {
        top, bottom, left, right,
        width: right - left, height: bottom - top,
        display: 'union', visible: back.visible && card.visible,
      }
    })(),
    clickInfo: (() => {
      const card = box('#click-info')
      if (!card) return null
      const element = document.querySelector('#click-info')
      const style = getComputedStyle(element)
      const borderLeft = parseFloat(style.borderLeftWidth)
      const borderRight = parseFloat(style.borderRightWidth)
      const contentLeft = Math.round(card.left + borderLeft + parseFloat(style.paddingLeft))
      const contentRight = Math.round(card.right - borderRight - parseFloat(style.paddingRight))
      return {
        ...card,
        maxInlineSize: style.maxInlineSize,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        contentLeft,
        contentRight,
        contentWidth: contentRight - contentLeft,
        clipped: element.scrollWidth > element.clientWidth + 1,
      }
    })(),
    clickRow: (() => {
      const element = document.querySelector('#click-info .row')
      if (!element) return null
      return {
        ...box('#click-info .row'),
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
      }
    })(),
    clickPart: box('#click-part'),
    clickArmor: (() => {
      const card = box('#click-info')
      const value = document.querySelector('#click-armor')
      if (!card || !value) return null
      const rect = value.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(value)
      const textRect = range.getBoundingClientRect()
      return {
        ...box('#click-armor'),
        text: value.textContent,
        textLeft: Math.round(textRect.left),
        textRight: Math.round(textRect.right),
        insideCard: textRect.left >= card.left - 1 && textRect.right <= card.right + 1
          && textRect.top >= card.top - 1 && textRect.bottom <= card.bottom + 1,
        ...(() => {
          const style = getComputedStyle(document.querySelector('#click-info'))
          const contentLeft = card.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
          const contentRight = card.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight)
          return {
            insideContent: textRect.left >= contentLeft - 1 && textRect.right <= contentRight + 1,
            contentLeft: Math.round(contentLeft),
            contentRight: Math.round(contentRight),
          }
        })(),
        selfClipped: value.scrollWidth > value.clientWidth + 1,
      }
    })(),
    closeTools: (() => {
      const element = document.querySelector('[data-testid="armor-loadout-target"]')
      if (!element) return null
      const rect = element.getBoundingClientRect()
      const center = { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }
      const hit = document.elementFromPoint(center.x, center.y)
      return {
        ...box('[data-testid="armor-loadout-target"]'),
        center,
        hitIsClose: hit === element || (!!hit && element.contains(hit)),
        hitDescription: hit ? `${hit.tagName}${typeof hit.className === 'string' && hit.className.trim() ? `.${hit.className.trim().split(/\s+/).join('.')}` : ''}` : null,
      }
    })(),
    trajInfo: box('#traj-info'),
    shellButton: box('[data-testid="hud-shell-0"]'),
    viewToggle: box('#view-toggle'),
    tankName: box('#tank-name'),
    tankMeta: box('.armor-vehicle-meta'),
    vehicleCardWidthLimit: 16 * parseFloat(getComputedStyle(document.documentElement).fontSize),
    requiredNodes: ['#corner-tl', '#info-panel', '#tank-name', '#armor-loadout-panel-target', '#click-info', '#traj-info', '#corner-tr', '#turret-controls', '.armor-back']
      .map(selector => ({ selector, present: !!document.querySelector(selector) })),
    turretRowsInline: turretRows.length === 2 ? Math.abs(Math.round(turretRows[0].top) - Math.round(turretRows[1].top)) <= 2 : null,
    tools: tools && toolsRect
      ? {
          ...box('[data-testid="armor-loadout-target"]'),
          center: toolsCenter,
          ariaExpanded: tools.getAttribute('aria-expanded'),
          hitIsTools: toolsHit === tools || (!!toolsHit && tools.contains(toolsHit)),
          hitDescription: toolsHit
            ? `${toolsHit.tagName}${typeof toolsHit.className === 'string' && toolsHit.className.trim() ? `.${toolsHit.className.trim().split(/\s+/).join('.')}` : ''}`
            : null,
        }
      : null,
    stageClass: stage ? stage.className : null,
    toolsOpen: !!document.querySelector('[data-testid=armor-loadout-target][aria-expanded=true]'),
    picker: box('#tank-picker'),
    pickerOpen: !!document.querySelector('#tank-picker.open'),
    pickerTitle: box('#tp-title'),
    pickerClose: box('#tp-close'),
    pickerSearch: box('#tp-search'),
    pickerFilters: ['#tp-tier', '#tp-nation', '#tp-type'].map((selector) => box(selector)),
    pickerFilterToggle: box('[data-testid="filter-toggle"]'),
    pickerSheet: box('[role="dialog"] [data-testid="tank-filters"]'),
    targetSelect: box('#target-select'),
    configSelect: box('#config-select'),
    eqOpts: [...document.querySelectorAll('#corner-tr label.armor-rail-control')].map((label) => {
      const rect = label.getBoundingClientRect()
      return {
        id: label.id || null,
        visible: rect.width > 0 && rect.height > 0,
        text: label.querySelector('input')?.getAttribute('aria-label'),
        width: Math.round(rect.width), height: Math.round(rect.height),
        left: Math.round(rect.left), right: Math.round(rect.right),
        clipped: label.scrollWidth > label.clientWidth + 1,
      }
    }),
    infoPanelHeight: (() => {
      const el = document.querySelector('#info-panel')
      return el ? Math.round(el.getBoundingClientRect().height) : null
    })(),
    infoPanelOverflowX: (() => {
      const el = document.querySelector('#info-panel')
      return el ? getComputedStyle(el).overflowX : null
    })(),
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    statusOverlays: document.querySelectorAll('[data-testid="scene3d-error"], [data-testid="scene3d-loading"]').length,
    shellChrome: document.documentElement.dataset.shellChrome || null,
    appTopBar: box('[data-testid="app-top-bar"]'),
    appTabBar: box('[data-testid="app-tab-bar"]'),
    interactionHelp: box('.armor-interaction-help'),
    shotHeader: box('[data-testid="armor-shot-header"]'),
  }
}

export function applyLoadedFixture() {
  const setText = (selector, text) => {
    const element = document.querySelector(selector)
    if (element) element.textContent = text
  }
  const infoPanel = document.querySelector('#info-panel')
  if (infoPanel) infoPanel.style.display = 'block'
  setText('#tank-name', 'Т-34-85 (обр. 1944 г.)')
  setText('#tank-tier', 'Уровень VIII')
  setText('#tank-type', 'Тяжёлый танк')
  setText('#tank-nation', 'Великобритания')

  const shellSelector = document.querySelector('#shell-selector')
  const shellSelect = document.querySelector('#shell-select')
  if (shellSelector && shellSelect) {
    shellSelect.innerHTML = ''
    for (const text of ['APCR 310mm / 460dmg', 'AP 258mm / 400dmg', 'HE 68mm / 500dmg']) {
      const option = document.createElement('option')
      option.textContent = text
      shellSelect.appendChild(option)
    }
    shellSelector.style.display = 'block'
  }

  const configRow = document.querySelector('#config-row')
  const configSelect = document.querySelector('#config-select')
  if (configRow && configSelect) {
    configSelect.innerHTML = ''
    for (const text of ['Орудие 122 мм Д-25Т', 'Орудие 100 мм Д-10Т']) {
      const option = document.createElement('option')
      option.textContent = text
      configSelect.appendChild(option)
    }
    configRow.style.display = 'flex'
  }

  return true
}

export function check(failures, ok, message) {
  if (!ok) failures.push(message)
}

const MIN_CLEAR_SCENE_SHARE = 0.6

export function checkCommonGeometry(failures, layout, label) {
  check(failures, layout.scrollWidth <= layout.clientWidth + 1,
    `${label}: page-level horizontal overflow: scrollWidth=${layout.scrollWidth} > clientWidth=${layout.clientWidth}`)
  check(failures, layout.root && layout.root.height > 200, `${label}: armor-view has no measurable height (${JSON.stringify(layout.root)})`)
}

export function checkClearScene(failures, layout, label) {
  const { root, topBar, bottomBar } = layout
  const aboveModes = (bottomBar.top - root.top) * root.width
  const leftCard = topBar.width * Math.max(0, Math.min(topBar.bottom, bottomBar.top) - topBar.top)
  const clearShare = (aboveModes - leftCard) / (root.width * root.height)
  check(failures, clearShare >= MIN_CLEAR_SCENE_SHARE,
    `${label}: 底栏上方扣除车辆卡片后，3D 场景可用面积为 ${Math.round(clearShare * 100)}%，低于 ${MIN_CLEAR_SCENE_SHARE * 100}%`)
}

export function isCompactScene(layout) {
  return layout.coarse && layout.viewport.height <= 520 && layout.viewport.width > layout.viewport.height
}

export function checkTouchTargets(failures, layout, label) {
  const expected = isCompactScene(layout) ? 40 : 44
  const floor = layout.sceneTokens?.hitComfortable ?? 44
  check(failures, floor === expected, `${label}: 场景命中 token 为 ${floor}px，期望 ${expected}px`)
  const compactBar = layout.coarse && layout.topBar && layout.topBar.height <= 40
  const minTarget = compactBar ? 34.5 : floor - 0.5
  for (const button of layout.viewToggleButtons) {
    if (!button.visible) continue
    check(failures, Math.min(button.width, button.height) >= minTarget,
      `${label}: 视图开关「${button.text}」触控目标 ${button.width}x${button.height}，低于 ${compactBar ? '36px 紧凑分段下限' : `${floor}px`}`)
  }
  if (layout.tools) {
    check(failures, Math.min(layout.tools.width, layout.tools.height) >= minTarget,
      `${label}: 参数开关触控目标 ${layout.tools.width}x${layout.tools.height}，低于 ${compactBar ? '36px 胶囊下限' : `${floor}px`}`)
  }
  if (layout.back) {
    const minBackHeight = compactBar ? 36 : floor - 0.5
    check(failures, layout.back.height >= minBackHeight,
      `${label}: 返回键高度 ${layout.back.height}px，低于 ${compactBar ? '38px 胶囊下限' : `${floor}px`}`)
  }
}

export function resultHeightBudget(viewportHeight) {
  return Math.max(40, Math.round((viewportHeight || 0) * 0.45))
}

export function rectsOverlap(a, b) {
  if (!a?.visible || !b?.visible) return false
  return Math.min(a.right, b.right) > Math.max(a.left, b.left) + 0.5
    && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 0.5
}

export function checkInspectorRegions(failures, layout, label) {
  check(failures, layout.rightBar?.visible && layout.bottomBar?.visible, `${label}: right bar or mode bar is missing`)
  if (!layout.rightBar?.visible || !layout.bottomBar?.visible) return
  const hitSize = layout.sceneTokens?.hitComfortable ?? 44
  check(failures, layout.rightBar.width <= hitSize + 14, `${label}: right rail exceeds one control width`)
  const controls = layout.rightControls.toSorted((a, b) => a.top - b.top)
  for (let index = 1; index < controls.length; index++) {
    check(failures, Math.abs(controls[index].x - controls[0].x) <= 1 && controls[index].top >= controls[index - 1].bottom - 1,
      `${label}: right rail controls are not stacked in one column`)
  }
  check(failures, Math.abs(layout.root.right - layout.rightBar.right) >= (layout.sceneTokens?.space2 ?? 8) - 2
    && layout.rightBar.left >= (layout.root.left + layout.root.right) / 2 - 1,
  `${label}: ammo and equipment must stay on the right`)
  check(failures, layout.root.bottom - layout.bottomBar.bottom >= 0 && layout.root.bottom - layout.bottomBar.bottom <= 32,
    `${label}: display modes must stay at the bottom`)
  const modes = layout.viewToggleButtons.filter(button => button.visible)
  check(failures, layout.viewToggleDisplay === 'grid' && modes.length === 3 && modes.every(button => button.top === modes[0].top),
    `${label}: expected three visible display modes`)
  check(failures, !rectsOverlap(layout.rightBar, layout.bottomBar), `${label}: right and bottom controls overlap`)
  check(failures, layout.unifiedVehicleCard && !layout.hasSeparateReadouts, `${label}: expected one vehicle card and no separate distance panel`)
  check(failures, layout.topBar.width <= layout.vehicleCardWidthLimit + 1, `${label}: vehicle card exceeds its compact width`)
  if (layout.infoPanel?.visible && layout.tankName?.visible && layout.tankMeta?.visible) {
    check(failures, layout.tankName.top >= layout.heading.top - 1 && layout.tankMeta.top >= layout.tankName.bottom - 1
      && layout.tankMeta.bottom <= layout.heading.bottom + 1 && layout.infoPanel.right <= layout.topBar.right + 1,
    `${label}: vehicle name and metadata must fit alongside the setup button`)
  }
  check(failures, !rectsOverlap(layout.topBar, layout.rightBar), `${label}: left card overlaps the right rail`)
  if (layout.selectors?.visible) {
    check(failures, layout.selectors.bottom <= layout.bottomBar.top + 1 && layout.selectors.top >= layout.root.top,
      label + ': configuration card must stay above the bottom bar and within the scene')
    check(failures, layout.targetSelect.visible, label + ': expanded vehicle picker must be visible')
  }
  if (layout.targetCover?.visible && layout.shooterCover?.visible) {
    const shooterGap = layout.viewToggle.left - layout.shooterCover.right
    const targetGap = layout.targetCover.left - layout.viewToggle.right
    check(failures, shooterGap >= -1 && targetGap >= -1 && Math.max(shooterGap, targetGap) <= layout.sceneTokens.space2 + 1,
      label + ': vehicle covers must sit next to the central display modes')
    check(failures, layout.tools.hitIsTools, label + ': target cover must remain reachable')
  }
}

export function checkCompactLandscapeHud(failures, layout, label, viewportHeight) {
  checkCommonGeometry(failures, layout, label)
  checkInspectorRegions(failures, layout, label)
  const missing = layout.requiredNodes.filter(node => !node.present).map(node => node.selector)
  check(failures, missing.length === 0, `${label}: missing scene DOM nodes ${missing.join(', ')}`)
  check(failures, layout.coarse === true, `${label}: coarse pointer emulation missing`)
  const result = layout.trajInfo?.visible ? layout.trajInfo : layout.clickInfo
  check(failures, result?.visible && result.height <= resultHeightBudget(viewportHeight), `${label}: compact result card exceeds its bounds`)
  for (const box of [layout.rightBar, layout.bottomBar, layout.capsule]) {
    check(failures, !rectsOverlap(result, box), `${label}: compact result overlaps a scene control`)
  }
  const hitSize = layout.sceneTokens.hitComfortable ?? 40
  check(failures, layout.shellButton && layout.shellButton.width >= hitSize && layout.shellButton.height >= hitSize,
    `${label}: the shell icon must fill the rail hit target`)
  const modeBarHeight = hitSize + 2 * (layout.sceneTokens.space1 ?? 3) + 2
  check(failures, layout.viewToggle?.visible && layout.viewToggle.height <= modeBarHeight,
    `${label}: 厚度/击穿分段开关高度 ${layout.viewToggle?.height}px，超过 ${modeBarHeight}px`)
}
