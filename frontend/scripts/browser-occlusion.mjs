import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

export const OCCLUSION_LIMITS = {
  maxPrimaryCoveragePct: 5,
  centralBoxFraction: 0.6,
  minTouchTargetPx: 44,
  clipTolerancePx: 2,
  maxEdgeDockedCentralPct: 15,
  gridSpacingPx: 20,
}

const INTERACTIVE_SELECTOR = 'a[href],button,input:not([type=hidden]):not([type=file]),select,textarea,summary,[role=button],[role=tab],[role=menuitem]'

export function assertDocumentedLimits() {
  const docPath = resolve(here, '../../docs/frontend/design-language.md')
  const doc = readFileSync(docPath, 'utf8')
  const start = doc.indexOf('### 遮挡与可达')
  if (start < 0) throw new Error('design-language.md 缺少「遮挡与可达」小节：规则 owner 不存在')
  const section = doc.slice(start)
  const failures = []
  const pct = `${OCCLUSION_LIMITS.maxPrimaryCoveragePct}%`
  const central = `${Math.round(OCCLUSION_LIMITS.centralBoxFraction * 100)}%`
  if (!section.includes(`≤ 主内容面积的 ${pct}`)) {
    failures.push(`design-language §5 必须写明主内容遮挡上限为 ${pct}`)
  }
  if (!section.includes(`中心 ${central} 盒`)) {
    failures.push(`design-language §5 必须写明中心保护区为 ${central}`)
  }
  if (!section.includes(`${OCCLUSION_LIMITS.minTouchTargetPx}×${OCCLUSION_LIMITS.minTouchTargetPx}`)) {
    failures.push(`design-language §5 必须写明触控最小命中区为 ${OCCLUSION_LIMITS.minTouchTargetPx}×${OCCLUSION_LIMITS.minTouchTargetPx}`)
  }
  if (!section.includes(`容差 ${OCCLUSION_LIMITS.clipTolerancePx}px`)) {
    failures.push(`design-language §5 必须写明部分裁剪 / 覆盖的容差为 ${OCCLUSION_LIMITS.clipTolerancePx}px`)
  }
  if (!section.includes(`≤ 中心盒的 ${OCCLUSION_LIMITS.maxEdgeDockedCentralPct}%`)) {
    failures.push(`design-language §5 必须写明贴边名册车道占中心盒上限为 ${OCCLUSION_LIMITS.maxEdgeDockedCentralPct}%`)
  }
  if (failures.length) {
    throw new Error(`occlusion 规则与文档不一致（文档是规则 owner）:\n- ${failures.join('\n- ')}`)
  }
}

const occlusionProbe = () => {
  const input = window.__occlusionInput
  const limits = input.limits
  const box = (el) => {
    const r = el.getBoundingClientRect()
    return {
      left: r.left, top: r.top, right: r.right, bottom: r.bottom,
      w: +r.width.toFixed(1), h: +r.height.toFixed(1),
    }
  }
  const area = (b) => Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top)
  const intersect = (a, b) => ({
    left: Math.max(a.left, b.left), right: Math.min(a.right, b.right),
    top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom),
  })
  const visible = (el) => {
    const s = getComputedStyle(el)
    if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0) return false
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0
  }
  const label = (el) => {
    const t = el.getAttribute?.('data-test') || el.getAttribute?.('data-testid')
    return t ? `[${t}]` : `${el.tagName.toLowerCase()}.${(el.className || '').toString().trim().split(/\s+/)[0] || '?'}`
  }

  const primaryEl = document.querySelector(input.primary)
  if (!primaryEl) return { failures: [`primary content not found: ${input.primary}`], items: [] }
  let primary = box(primaryEl)
  if (input.projectedContent) {
    const image = primaryEl.querySelector(input.projectedContent)
    if (!image) return { failures: ['projected content missing'], items: [] }
    const view = window.visualViewport
    const left = view?.offsetLeft ?? 0, top = view?.offsetTop ?? 0
    primary = intersect(intersect(primary, box(image)), {
      left, top, right: left + (view?.width ?? innerWidth), bottom: top + (view?.height ?? innerHeight),
    })
  }
  const primaryArea = area(primary)
  if (primaryArea <= 0) return { failures: [`primary content has no area: ${input.primary}`], items: [] }

  const cx = (primary.left + primary.right) / 2
  const cy = (primary.top + primary.bottom) / 2
  const halfW = ((primary.right - primary.left) * limits.centralBoxFraction) / 2
  const halfH = ((primary.bottom - primary.top) * limits.centralBoxFraction) / 2
  const central = { left: cx - halfW, right: cx + halfW, top: cy - halfH, bottom: cy + halfH }

  const ignored = (el) => input.ignore.some((selector) => el.closest(selector))
  const ownerOf = (hit) => {
    let owner = hit
    for (let a = hit; a && !a.contains(primaryEl); a = a.parentElement) {
      const s = getComputedStyle(a)
      if (s.pointerEvents === 'none') break
      if (s.position !== 'static' && s.display !== 'contents') owner = a
    }
    return owner
  }
  const surfaces = new Set()
  for (const selector of input.persistent) {
    for (const el of document.querySelectorAll(selector)) if (visible(el)) surfaces.add(el)
  }
  let gridSampled = 0
  let gridTotal = 0
  const spacing = limits.gridSpacingPx
  for (let x = primary.left + spacing / 2; x < primary.right; x += spacing) {
    for (let y = primary.top + spacing / 2; y < primary.bottom; y += spacing) {
      gridTotal += 1
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue
      gridSampled += 1
      const hit = document.elementFromPoint(x, y)
      if (!hit || hit === primaryEl || hit.contains(primaryEl) || ignored(hit)) continue
      if (primaryEl.contains(hit) && !hit.closest(input.interactive)) continue
      surfaces.add(ownerOf(hit))
    }
  }

  const failures = []
  const items = []
  const clipped = []
  if (gridSampled < gridTotal / 2) {
    failures.push(`主内容 ${input.primary} 只有 ${gridSampled}/${gridTotal} 个网格点在视口内：先把它滚进视口再测`)
  }
  const centralArea = area(central)
  for (const el of surfaces) {
    const b = box(el)
    const over = area(intersect(primary, b))
    if (over <= 0) continue
    const centralOver = area(intersect(central, b))
    const edgeDocked = input.edgeDocked.some((selector) => el.closest(selector))
    clipped.push(intersect(primary, b))
    const pct = +((over / primaryArea) * 100).toFixed(2)
    const centralPct = +((centralOver / centralArea) * 100).toFixed(2)
    items.push({ label: label(el), rect: b, overPx: +over.toFixed(1), pct, centralPct, edgeDocked })
    if (edgeDocked) {
      if (centralPct > limits.maxEdgeDockedCentralPct) failures.push(`贴边车道 ${label(el)} 占中心保护区 ${centralPct}%（上限 ${limits.maxEdgeDockedCentralPct}%）`)
    } else if (centralOver > 0) {
      failures.push(`常驻控件 ${label(el)} 压入主内容中心 ${Math.round(limits.centralBoxFraction * 100)}% 保护区 ${centralPct}%（交集 ${Math.round(centralOver)} px²）`)
    }
  }
  const xs = [...new Set(clipped.flatMap((r) => [r.left, r.right]))].sort((a, b) => a - b)
  let coveredArea = 0
  for (let i = 0; i < xs.length - 1; i += 1) {
    const x0 = xs[i]
    const x1 = xs[i + 1]
    if (x1 <= x0) continue
    const spans = clipped
      .filter((r) => r.left <= x0 && r.right >= x1)
      .map((r) => [r.top, r.bottom])
      .sort((a, b) => a[0] - b[0])
    let covered = 0
    let cursor = -Infinity
    for (const [top, bottom] of spans) {
      const start = Math.max(top, cursor)
      if (bottom > start) {
        covered += bottom - start
        cursor = bottom
      }
    }
    coveredArea += covered * (x1 - x0)
  }
  const totalPct = +((coveredArea / primaryArea) * 100).toFixed(2)
  if (!input.overlayHud && totalPct > limits.maxPrimaryCoveragePct) {
    failures.push(`常驻控件共遮挡主内容 ${totalPct}%（上限 ${limits.maxPrimaryCoveragePct}%）：${items.map((i) => `${i.label} ${i.pct}%`).join(' + ')}`)
  }
  return { primary, primaryArea: +primaryArea.toFixed(1), usableArea: +(primaryArea - coveredArea).toFixed(1), totalPct, items, gridSampled, failures }
}

const reachabilityProbe = () => {
  const input = window.__reachInput
  const limits = input.limits
  const results = []
  const failures = []
  let sampled = 0
  const label = (el) => {
    const t = el.getAttribute?.('data-test') || el.getAttribute?.('data-testid')
    return t ? `[${t}]` : `${el.tagName.toLowerCase()}.${(el.className || '').toString().trim().split(/\s+/)[0] || '?'}`
  }
  const describe = (el) => {
    if (!el) return null
    const t = el.closest?.('[data-test]')
    const tid = el.closest?.('[data-testid]')
    return (t && `[${t.getAttribute('data-test')}]`) || (tid && `[${tid.getAttribute('data-testid')}]`)
      || `${el.tagName.toLowerCase()}.${(el.className || '').toString().trim().split(/\s+/)[0] || '?'}`
  }
  const visible = (el) => {
    const s = getComputedStyle(el)
    if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0) return false
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0
  }

  for (const selector of input.options) {
    const nodes = [...document.querySelectorAll(selector)]
    if (!nodes.length && input.requirePresent !== false) {
      failures.push(`可达性探针找不到选项：${selector}`)
      continue
    }
    for (const el of nodes) {
      if (!visible(el)) continue
      const r = el.getBoundingClientRect()
      const name = label(el)
      const tol = limits.clipTolerancePx
      const tag = (node) => `${node.tagName.toLowerCase()}.${(node.className || '').toString().trim().split(/\s+/)[0] || '?'}`
      const overhang = (rect, box) => Math.max(0, box.left - rect.left, rect.right - box.right, box.top - rect.top, rect.bottom - box.bottom)

      const createsContainingBlock = (s) => s.transform !== 'none' || s.filter !== 'none' || s.perspective !== 'none'
        || (s.backdropFilter && s.backdropFilter !== 'none')
        || /(paint|layout|strict|content)/.test(s.contain || '')
        || /(transform|filter|perspective)/.test(s.willChange || '')
      let fixedToViewport = false
      const containingBlockOf = (node) => {
        const position = getComputedStyle(node).position
        if (position === 'fixed' || position === 'absolute') {
          for (let a = node.parentElement; a && a !== document.documentElement; a = a.parentElement) {
            const s = getComputedStyle(a)
            if (createsContainingBlock(s) || (position === 'absolute' && s.position !== 'static')) return a
          }
          if (position === 'fixed') fixedToViewport = true
          return null
        }
        return node.parentElement === document.documentElement ? null : node.parentElement
      }
      const bodyOverflowPropagated = getComputedStyle(document.documentElement).overflow === 'visible'

      let probe = { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
      let clippedBy = null
      let clippedPx = 0
      let scrolledOutOf = null
      for (let cb = containingBlockOf(el); cb; cb = containingBlockOf(cb)) {
        if (cb === document.body && bodyOverflowPropagated) continue
        const s = getComputedStyle(cb)
        const overflow = `${s.overflowX} ${s.overflowY}`
        if (!/(auto|scroll|hidden|clip)/.test(overflow)) continue
        const cr = cb.getBoundingClientRect()
        const box = {
          left: cr.left + cb.clientLeft, top: cr.top + cb.clientTop,
          right: cr.left + cb.clientLeft + cb.clientWidth, bottom: cr.top + cb.clientTop + cb.clientHeight,
        }
        const outside = overhang(probe, box)
        if (outside <= tol) continue
        const scrollable = /(auto|scroll)/.test(overflow)
          && (cb.scrollHeight > cb.clientHeight + 1 || cb.scrollWidth > cb.clientWidth + 1)
        if (scrollable) {
          scrolledOutOf = scrolledOutOf || tag(cb)
          probe = box
          continue
        }
        clippedBy = tag(cb)
        clippedPx = Math.round(outside)
        break
      }

      const inFullscreen = !!document.fullscreenElement && document.fullscreenElement.contains(el)
      const docScrolls = !fixedToViewport && !inFullscreen && document.documentElement.scrollHeight > innerHeight + 1
      const viewportBox = { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
      const outsideViewport = overhang(probe, viewportBox) > tol
      const reachableByScroll = !!scrolledOutOf || docScrolls

      const occludedAt = []
      const pointerEvents = getComputedStyle(el).pointerEvents
      if (!clippedBy && !scrolledOutOf && pointerEvents !== 'none') {
        sampled += 1
        const w = r.width
        const h = r.height
        const inset = Math.min(tol, w / 4, h / 4)
        const points = []
        for (const fx of [0.25, 0.5, 0.75]) for (const fy of [0.25, 0.5, 0.75]) points.push([r.left + w * fx, r.top + h * fy])
        points.push([r.left + w / 2, r.top + inset], [r.left + w / 2, r.bottom - inset], [r.left + inset, r.top + h / 2], [r.right - inset, r.top + h / 2])
        for (const [px, py] of points) {
          if (px < 0 || py < 0 || px >= innerWidth || py >= innerHeight) continue
          const hit = document.elementFromPoint(px, py)
          if (hit && (hit === el || el.contains(hit))) continue
          occludedAt.push({ x: Math.round(px - r.left), y: Math.round(py - r.top), hit: describe(hit), ancestor: !!hit && hit.contains(el) })
        }
      }
      const tooSmall = input.touch === true && (r.width < limits.minTouchTargetPx - 0.5 || r.height < limits.minTouchTargetPx - 0.5)
      results.push({
        label: name, rect: { left: +r.left.toFixed(1), top: +r.top.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) },
        pointerEvents, clippedBy, clippedPx, scrolledOutOf, outsideViewport, reachableByScroll, occludedAt, tooSmall,
      })
      if (pointerEvents === 'none') failures.push(`可见选项 ${name} 的 pointer-events 是 none：看得见但指针到不了`)
      if (clippedBy) failures.push(`可见选项 ${name} 被 containing block ${clippedBy} 的 overflow 裁掉 ${clippedPx}px（容差 ${tol}px）`)
      if (occludedAt.length) {
        const first = occludedAt[0]
        const why = first.ancestor ? `命中落到了祖先 ${first.hit}（自身不可命中）` : `被 ${first.hit} 盖住`
        failures.push(`可见选项 ${name} 有 ${occludedAt.length} 个采样点点不到自身：${why}，首个位置 (${first.x},${first.y})`)
      }
      if (outsideViewport && !reachableByScroll) failures.push(`可见选项 ${name} 落在可用视口外且无法滚动触达（${JSON.stringify({ left: +probe.left.toFixed(1), top: +probe.top.toFixed(1), right: +probe.right.toFixed(1), bottom: +probe.bottom.toFixed(1) })} vs ${innerWidth}x${innerHeight}）`)
      if (tooSmall) failures.push(`可见选项 ${name} 的命中区 ${Math.round(r.width)}×${Math.round(r.height)} 小于触控档 ${limits.minTouchTargetPx}×${limits.minTouchTargetPx}`)
    }
  }
  return { results, failures, sampled }
}

/**
 * 测量常驻控件对主内容的遮挡。常驻面由网格命中自动发现，调用方不必（也不该）枚举控件。
 * @param page browser-page.mjs 的 Page
 * @param primary 主内容选择器（地图 / 表格 / 图表 / 正文容器）
 * @param persistent 只放 `pointer-events: none` 的装饰层：它们不参与命中，网格发现不了
 * @param ignore 属于主内容的元素（如地图上的车辆命中区），网格命中时跳过
 * @param overlayHud game-style overlay HUD（§5 例外）：不适用面积上限，仍判中心保护区
 * @param edgeDocked overlayHud 下享受中心侵入上限的贴边面。只有紧凑形态才该传，其余形态留空即严格判定
 */
export async function measureOcclusion(page, { primary, persistent = [], ignore = [], overlayHud = false, edgeDocked = [], projectedContent }) {
  const input = { primary, persistent, ignore, overlayHud, edgeDocked, projectedContent, interactive: INTERACTIVE_SELECTOR, limits: OCCLUSION_LIMITS }
  await page.evaluate(`window.__occlusionInput = ${JSON.stringify(input)}`)
  return page.probe(occlusionProbe)
}

/**
 * 判定可见选项是否真的可达。
 * @param options 选项选择器列表
 * @param touch 触控档（true 时追加命中区判定）
 * @param requirePresent 选择器必须有命中元素（默认 true）
 * @param minTouchTargetPx 场景紧凑档可传 40；默认仍为 44
 */
export async function measureReachability(page, { options, touch = false, requirePresent = true, minTouchTargetPx = OCCLUSION_LIMITS.minTouchTargetPx }) {
  await page.evaluate(`window.__reachInput = ${JSON.stringify({ options, touch, requirePresent, limits: { ...OCCLUSION_LIMITS, minTouchTargetPx } })}`)
  return page.probe(reachabilityProbe)
}

/**
 * 触控目标扫描：范围内所有可见交互元素都必须 ≥ 触控档最小命中区。
 * 不枚举控件，新控件自动入网。复选框 / 单选框的命中区是包着它的 label；
 * 正文里的行内链接按 WCAG 2.5.8 的 inline 例外放行。
 * @param root 扫描根选择器
 * @param exclude 明确放行的选择器（须在调用处说明理由）
 */
export async function measureTouchTargets(page, { root = 'body', exclude = [] } = {}) {
  await page.evaluate(`window.__touchInput = ${JSON.stringify({ root, exclude, interactive: INTERACTIVE_SELECTOR, limits: OCCLUSION_LIMITS })}`)
  return page.probe(() => {
    const input = window.__touchInput
    const min = input.limits.minTouchTargetPx - 0.5
    const failures = []
    let scanned = 0
    for (const scope of document.querySelectorAll(input.root)) {
      for (const node of scope.querySelectorAll(input.interactive)) {
        const el = node.matches('input[type=checkbox],input[type=radio]') ? node.closest('label') || node : node
        if (input.exclude.some((selector) => el.closest(selector))) continue
        const s = getComputedStyle(el)
        if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0) continue
        if (s.display === 'inline' && el.tagName === 'A') continue
        const r = el.getBoundingClientRect()
        if (r.width <= 0 || r.height <= 0) continue
        scanned += 1
        if (r.width < min || r.height < min) {
          const name = el.getAttribute('data-test') || el.getAttribute('data-testid')
            || `${el.tagName.toLowerCase()}.${(el.className || '').toString().trim().split(/\s+/)[0] || '?'}`
          failures.push(`交互控件 ${name}「${el.textContent.trim().slice(0, 16)}」命中区 ${Math.round(r.width)}×${Math.round(r.height)} 小于 ${input.limits.minTouchTargetPx}×${input.limits.minTouchTargetPx}`)
        }
      }
    }
    return { scanned, failures: [...new Set(failures)] }
  })
}

export async function measurePaintOrder(page, { above, below }) {
  await page.evaluate(`window.__paintInput = ${JSON.stringify({ above, below })}`)
  return page.probe(() => {
    const input = window.__paintInput
    const a = document.querySelector(input.above)
    const b = document.querySelector(input.below)
    if (!a || !b) return { failures: [`paint order probe 找不到元素：${!a ? input.above : input.below}`] }
    const ra = a.getBoundingClientRect()
    const rb = b.getBoundingClientRect()
    const left = Math.max(ra.left, rb.left)
    const right = Math.min(ra.right, rb.right)
    const top = Math.max(ra.top, rb.top)
    const bottom = Math.min(ra.bottom, rb.bottom)
    if (right <= left || bottom <= top) {
      return { overlapPx: 0, overlaps: false, failures: [] }
    }
    const x = (left + right) / 2
    const y = (top + bottom) / 2
    const hit = document.elementFromPoint(x, y)
    const aboveWins = !!hit && (a === hit || a.contains(hit))
    const name = (el) => {
      if (!el) return 'null'
      const t = el.closest?.('[data-test]')
      const tid = el.closest?.('[data-testid]')
      return (t && `[${t.getAttribute('data-test')}]`) || (tid && `[${tid.getAttribute('data-testid')}]`)
        || `${el.tagName.toLowerCase()}.${(el.className || '').toString().trim().split(/\s+/)[0] || '?'}`
    }
    return {
      overlaps: true,
      overlapPx: +((right - left) * (bottom - top)).toFixed(1),
      point: { x: +x.toFixed(1), y: +y.toFixed(1) },
      hit: name(hit),
      aboveWins,
      failures: aboveWins ? [] : [`瞬态面 ${input.above} 与 ${input.below} 的重叠区命中 ${name(hit)}：常驻控件盖住了瞬态面`],
    }
  })
}

/**
 * 小屏页面扫查（design-language §9 L4 / L6）：当前视口里每个**完整可见**的交互控件，
 * 5 个采样点都必须命中它自己（没有被常驻面盖住），且不落进设备安全区。
 *
 * 「完整可见」以视口减去固定顶栏、减去安全区为准：随页面滚动经过顶栏下面的普通内容不算遮挡
 * （用户继续滚动即可点到）；但 fixed / sticky 面里的控件不会滚走，它们无条件参与判定。
 * @param insets 本场景模拟的安全区 { top, right, bottom, left }（px）
 * @param chrome 固定外壳的选择器（其底边是普通内容的可见上沿）
 */
export async function measureViewportSafety(page, { insets, chrome = [] }) {
  await page.evaluate(`window.__safetyInput = ${JSON.stringify({ insets, chrome, interactive: INTERACTIVE_SELECTOR, tolerance: OCCLUSION_LIMITS.clipTolerancePx })}`)
  return page.probe(() => {
    const input = window.__safetyInput
    const tol = input.tolerance
    const safe = { top: 0, right: 0, bottom: 0, left: 0, ...input.insets }
    const vw = innerWidth
    const vh = innerHeight
    let chromeBottom = safe.top
    const chromeEls = input.chrome.flatMap((selector) => [...document.querySelectorAll(selector)])
    for (const el of chromeEls) {
      const r = el.getBoundingClientRect()
      if (r.height > 0 && r.bottom > chromeBottom && r.top <= safe.top + 1) chromeBottom = r.bottom
    }
    const pinnedOwner = (el) => {
      for (let n = el; n && n !== document.body; n = n.parentElement) {
        const p = getComputedStyle(n).position
        if (p === 'fixed' || p === 'sticky') return n
      }
      return null
    }
    // 普通流里的控件只有完整滚进每层滚动容器，才参与本轮五点命中。
    // hidden/clip 造成的不可达，以及定位元素或吸顶层的遮挡，仍交给原探针报告。
    function outsideScrollport(el, rect) {
      for (let child = el; child.parentElement && child.parentElement !== document.body; child = child.parentElement) {
        // 吸顶/吸底的控件自己不会滚走，但它仍会被外层滚动容器裁掉（例如表格里的 sticky
        // 操作列滚出 .tablewrap 后落到页脚上），所以继续按普通元素检查每一层滚动容器。
        if (getComputedStyle(child).position === 'absolute') return false
        const port = child.parentElement
        const style = getComputedStyle(port)
        const scrollsX = /^(auto|scroll)$/.test(style.overflowX) && port.scrollWidth > port.clientWidth + tol
        const scrollsY = /^(auto|scroll)$/.test(style.overflowY) && port.scrollHeight > port.clientHeight + tol
        if (!scrollsX && !scrollsY) continue
        const bounds = port.getBoundingClientRect()
        const left = bounds.left + port.clientLeft, top = bounds.top + port.clientTop
        if (scrollsX && (rect.left < left - tol || rect.right > left + port.clientWidth + tol)) return true
        if (scrollsY && (rect.top < top - tol || rect.bottom > top + port.clientHeight + tol)) return true
      }
      return false
    }
    const name = (el) => el.getAttribute('data-test') || el.getAttribute('data-testid')
      || `${el.tagName.toLowerCase()}.${(el.className || '').toString().trim().split(/\s+/)[0] || '?'}「${(el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 20)}」`
    const describe = (el) => el ? `${el.tagName.toLowerCase()}${el.dataset?.testid ? `[${el.dataset.testid}]` : ''}.${(el.className || '').toString().trim().split(/\s+/)[0] || '?'}` : 'null'
    const failures = []
    const reached = [], deferred = []
    // Row actions may share a label. Keep their identity across samples in this document.
    const ids = window.__safetyNodeIds ??= new WeakMap()
    const idOf = el => {
      if (!ids.has(el)) ids.set(el, window.__safetySequence = (window.__safetySequence ?? 0) + 1)
      return ids.get(el)
    }
    let checked = 0, mainChecked = 0
    for (const node of document.querySelectorAll(input.interactive)) {
      const el = node.matches('input[type=checkbox],input[type=radio]') ? node.closest('label') || node : node
      const s = getComputedStyle(el)
      if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0) continue
      if (el.checkVisibility && !el.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })) continue
      const r = el.getBoundingClientRect()
      if (r.width < 2 || r.height < 2) continue
      const owner = pinnedOwner(el)
      const isChrome = chromeEls.some((c) => c.contains(el))
      const style = owner && getComputedStyle(owner)
      // A sticky action column follows the row vertically; only its inline position is pinned.
      const pinnedY = style && (style.position === 'fixed' || style.top !== 'auto' || style.bottom !== 'auto')
      const pinnedX = style && (style.position === 'fixed' || style.left !== 'auto' || style.right !== 'auto')
      if (!pinnedY && (r.top < chromeBottom - tol || r.bottom > vh - safe.bottom + tol)) continue
      if (!pinnedX && (r.left < -tol || r.right > vw + tol)) continue
      if (outsideScrollport(el, r)) continue
      if (owner && (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw)) continue
      if (r.top < safe.top - tol || r.bottom > vh - safe.bottom + tol || r.left < safe.left - tol || r.right > vw - safe.right + tol) {
        failures.push(`${name(el)} 落入安全区（rect=${[r.left, r.top, r.width, r.height].map(Math.round).join(',')} safe=${JSON.stringify(safe)}）`)
        continue
      }
      if (!isChrome && pinnedY && r.top < chromeBottom - tol && !chromeEls.some((c) => c.contains(owner))) {
        failures.push(`${name(el)} 停在顶栏下面（top=${Math.round(r.top)} < ${Math.round(chromeBottom)}）`)
        continue
      }
      const fragments = s.display === 'inline' ? [...el.getClientRects()] : []
      const samples = fragments.length > 1
        ? fragments.map(f => [f.left + f.width / 2, f.top + f.height / 2])
        : [[0.5, 0.5], [0.2, 0.25], [0.8, 0.25], [0.2, 0.75], [0.8, 0.75]].map(([fx, fy]) => [r.left + r.width * fx, r.top + r.height * fy])
      let clear = 0
      let sticky = 0
      const table = el.closest('table')
      for (const [x, y] of samples) {
        const hit = document.elementFromPoint(x, y)
        if (hit === el || el.contains(hit)) { clear++; continue }
        const header = hit?.closest('th')
        const stickyHeader = header && [header, header.parentElement, header.closest('thead')]
          .some(node => node && getComputedStyle(node).position === 'sticky')
        if (table && header?.closest('table') === table && header.closest('thead') && stickyHeader) {
          sticky++
          continue
        }
        const port = el.closest('[data-scroll-id]')?.dataset.scrollId ?? (document.documentElement.classList.contains('desktop-shell') ? 'main' : 'document')
        failures.push(name(el) + ' covered by ' + describe(hit) + ' at ' + [x, y].map(Math.round)
          + ' viewport=' + vw + 'x' + vh + ' scrollport=' + port)
      }
      if (clear + sticky !== samples.length) continue
      if (!clear) {
        deferred.push({ id: idOf(el), name: name(el) })
        continue
      }
      reached.push(idOf(el))
      checked++
      if (el.closest('main')) mainChecked++
    }
    return { checked, mainChecked, reached, deferred, failures: [...new Set(failures)], scrollWidth: document.documentElement.scrollWidth, viewport: vw }
  })
}
