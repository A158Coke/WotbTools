import assert from 'node:assert/strict'
import { coverResponse, checkCovers } from './browser-catalog-covers.mjs'
import { Page } from './browser-page.mjs'
import { measureReachability, measureTouchTargets } from './browser-occlusion.mjs'

// 主题维度只在断言读取主题值的地方保留：docs 桌面（>=1200）分支的冬季卡片对比度/不透明度/
// 字重断言。其余 catalog/hof/docs 紧凑形态与 tankopedia 的几何/可达性断言与配色无关，
// 只保留 summer（locale/视口维度不变）。
export const CATALOG_HOF_DOC_SCENARIOS = ['summer'].flatMap(profile => [
  { width: 390, height: 844 }, { width: 740, height: 360 },
].flatMap(size => ['catalog', 'hof', 'docs', 'dialog'].map(mode => ({
  ...size, profile, mode, touch: true, name: `overlay-${mode}-${profile}-${size.width}x${size.height}`,
})))).concat(['summer', 'winter'].map(profile => ({
  width: 1440, height: 900, touch: false, profile, mode: 'docs', name: `overlay-docs-${profile}-1440x900`,
}))).concat(['summer'].flatMap(profile => [
  { width: 360, height: 800, touch: true }, { width: 390, height: 844, touch: true },
  { width: 1024, height: 768, touch: true }, { width: 1440, height: 900, touch: false },
].flatMap(size => ['params', 'tank-config', 'tank-config-standard'].map(mode => ({
  ...size, profile, mode, name: `tankopedia-${mode}-${profile}-${size.width}x${size.height}`,
}))))).concat([360, 430, 1440].map(width => ({
  width, height: 900, touch: width < 768, profile: 'winter', mode: 'covers', name: 'overlay-catalog-covers-' + width,
})))

export async function runCatalogHofDocScenario(env, scenario) {
  const { sessionId, targetId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  const failures = []
  const requests = []
  let cropAttempts = 0
  const pendingCrops = Promise.withResolvers()
  const retry = scenario.mode === 'covers' && scenario.width === 360
  const cdp = (method, args) => env.chrome.client.send(method, args, sessionId)
  async function tap(selector) {
    await page.waitForValue(`!!document.querySelector(${JSON.stringify(selector)})`, Boolean)
    await page.callWith((sel) => document.querySelector(sel).scrollIntoView({ block: 'center', inline: 'nearest' }), selector)
    await page.animationsSettled()
    const reach = await measureReachability(page, { options: [selector], touch: scenario.touch !== false })
    assert.ok(reach.sampled > 0, `${selector}: 可达性检测不得空跑`)
    assert.deepEqual(reach.failures, [], `${selector}: ${reach.failures.join('; ')}`)
    const point = await page.callWith((sel) => {
      const r = document.querySelector(sel).getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    }, selector)
    await page.tap({ ...point, touch: scenario.touch !== false })
  }
  async function reachableControls(selector) {
    const count = await page.callWith((sel) => document.querySelectorAll(sel).length, selector)
    assert.ok(count > 0, '筛选控件不得为空')
    for (let i = 0; i < count; i++) {
      await page.callWith((sel, index) => {
        const e = document.querySelectorAll(sel)[index]
        e.dataset.occlusionControl = 'current'
        e.scrollIntoView({ block: 'center', inline: 'nearest' })
      }, selector, i)
      const result = await measureReachability(page, { options: ['[data-occlusion-control=current]'], touch: scenario.touch !== false })
      assert.ok(result.sampled > 0)
      assert.deepEqual(result.failures, [], result.failures.join('; '))
      await page.evaluate('delete document.querySelector("[data-occlusion-control=current]").dataset.occlusionControl')
    }
  }
  try {
    await page.enable()
    await page.emulate(scenario)
    env.chrome.client.on('Fetch.requestPaused', async (event, session) => {
      if (session !== sessionId) return
      const url = new URL(event.request.url)
      if (retry && url.pathname.endsWith('/crops.json')) {
        cropAttempts++
        if (cropAttempts === 1) return cdp('Fetch.fulfillRequest', { requestId: event.requestId, responseCode: 503 })
        await pendingCrops.promise
      }
      const cover = coverResponse(url.pathname)
      if (cover) return cdp('Fetch.fulfillRequest', { requestId: event.requestId, responseCode: 200, ...cover })
      let body
      if (url.pathname === '/api/hof/vehicle-options') body = [
        { tankId: 9001, tankName: '测试重坦', nation: 'GERMANY', type: 'HEAVY_TANK', tier: 10 },
        { tankId: 9002, tankName: '测试中坦', nation: 'USA', type: 'MEDIUM_TANK', tier: 9 },
      ]
      else if (url.pathname.startsWith('/api/hof')) {
        requests.push(url.pathname + url.search)
        body = { items: [], page: 1, size: 50, totalItems: 0, totalPages: 0 }
        if (url.pathname !== '/api/hof') Object.assign(body, { vehicleId: null, vehicleName: '' })
      }
      if (body !== undefined) await cdp('Fetch.fulfillRequest', { requestId: event.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64') })
      else if (url.pathname.endsWith('.webp')) await cdp('Fetch.fulfillRequest', { requestId: event.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/png' }], body: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII=' })
      else await cdp('Fetch.continueRequest', { requestId: event.requestId })
    })
    await cdp('Fetch.enable', { patterns: [{ urlPattern: `${env.origin}/api/hof*` }, { urlPattern: `${env.origin}/catalog-assets/*` }] })
    await page.goto(`${env.origin}/scripts/browser-fixtures/catalog-hof-docs.html?mode=${scenario.mode}&profile=${scenario.profile}&assets=${encodeURIComponent(`${env.origin}/catalog-assets`)}`)
    await page.waitForValue('!!document.querySelector("[data-testid=catalog-hof-docs-fixture]")', Boolean)

    if (scenario.mode === 'covers') {
      if (retry) {
        await page.waitForValue('document.querySelector(".tp-media > img")?.naturalWidth', Boolean)
        await checkCovers(page, false)
        pendingCrops.resolve()
      }
      await checkCovers(page)
      if (retry) assert.equal(cropAttempts, 2)
    } else if (scenario.mode === 'params') {
      await page.waitForValue('document.querySelectorAll(".tp-param-row").length', value => value > 20)
      await page.waitForValue(`(() => {
        const images = [...document.querySelectorAll('.tp-shell-btn img')];
        return images.length === 3 && images.every(img => img.complete && img.naturalWidth > 0);
      })()`, Boolean, { label: 'all shell icons decoded' })
      const geometry = await page.evaluate(`(() => {
        const overlap = [...document.querySelectorAll('.tp-param-row')].filter(row => {
          const label = row.querySelector('dt').getBoundingClientRect(), value = row.querySelector('dd').getBoundingClientRect();
          return label.right > value.left + 1 || row.scrollWidth > row.clientWidth + 1;
        }).map(row => row.dataset.testid);
        const columns = [...document.querySelectorAll('.tp-param-column')].map(el => el.getBoundingClientRect());
        return { overlap, columnCount: columns.length, stacked: columns[0].left === columns[1].left };
      })()`)
      assert.deepEqual(geometry.overlap, [], '参数名称、主值与变化量不得重叠或溢出')
      assert.equal(geometry.columnCount, 2)
      assert.equal(geometry.stacked, scenario.width < 768, '窄屏单列；宽屏独立列，机动不受火力高度拖累')
      const alignment = () => page.evaluate(`(() => [...document.querySelectorAll('.tp-param-group')].map(group => {
        const rows = [...group.querySelectorAll('.tp-param-row, .tp-shell-stats > div')];
        const values = rows.map(row => row.querySelector('.tp-param-value').getBoundingClientRect().right);
        const units = rows.map(row => row.querySelector('.tp-param-unit')).filter(Boolean).map(el => el.getBoundingClientRect().left);
        const groupRight = group.getBoundingClientRect().right;
        const style = getComputedStyle(group), inset = parseFloat(style.getPropertyValue('--space-3'));
        const unitsAtEnd = rows.map(row => row.querySelector('.tp-param-unit')).filter(Boolean)
          .every(el => { const range = document.createRange(); range.selectNodeContents(el);
            return Math.abs(range.getBoundingClientRect().right - groupRight + inset) <= 1; });
        const deltaSlot = parseFloat(style.getPropertyValue('--space-12'));
        const unitSlot = deltaSlot + parseFloat(style.getPropertyValue('--space-2'));
        const gaps = 2 * parseFloat(style.getPropertyValue('--space-1'));
        return { key: group.dataset.testid, right: values[0], valueSpread: Math.max(...values) - Math.min(...values),
          unitSpread: units.length ? Math.max(...units) - Math.min(...units) : 0, unitsAtEnd,
          valueAnchorPreserved: Math.abs(groupRight - values[0] - unitSlot - deltaSlot - gaps) <= 1 };
      }))()`)
      const beforeAlignment = await alignment()
      assert.ok(beforeAlignment.every(group => group.valueSpread <= 1 && group.unitSpread <= 1 && group.unitsAtEnd && group.valueAnchorPreserved),
        `数值右边缘、单位左边缘必须对齐：${JSON.stringify(beforeAlignment)}`)
      await tap('[data-testid=tank-shell-1]')
      await page.waitForValue('document.querySelector("[data-testid=tank-shell-1]").getAttribute("aria-pressed")', value => value === 'true')
      assert.ok(await page.evaluate('document.querySelector("[data-testid=tank-shell-1]").textContent.includes("HEAT")'), '弹种名称始终可见')
      const afterAlignment = await alignment()
      assert.ok(afterAlignment.every((group, index) => group.valueSpread <= 1 && group.unitSpread <= 1
        && Math.abs(group.right - beforeAlignment[index].right) <= 1), '切换弹种及变化量后数值列不得移动')
    } else if (scenario.mode === 'tank-config-standard') {
      await page.waitForValue('document.querySelectorAll(".tp-module-group").length', n => n === 4)
      const button = '.tp-dev-btn:not(:disabled)'
      const initial = await page.evaluate('document.querySelector(".tp-dev-btn:not(:disabled)").ariaPressed')
      await tap(button)
      const selected = await page.evaluate('document.querySelector(".tp-dev-btn:not(:disabled)").ariaPressed')
      assert.notEqual(selected, initial)
      if (scenario.width === 360) {
        for (const size of [{ width: 800, height: 360 }, scenario]) {
          await page.emulate(size)
          await page.animationsSettled()
          assert.equal(await page.evaluate('document.querySelector(".tp-dev-btn:not(:disabled)").ariaPressed'), selected)
        }
      }
      await tap(button)
      assert.equal(await page.evaluate('document.querySelector(".tp-dev-btn:not(:disabled)").ariaPressed'), initial)
      const sizes = await page.callWith(() => {
        const panel = document.querySelector('.tp-config')
        const engine = panel.querySelector('[data-testid=tank-engine-0]')
        engine.focus()
        return [260, 285, 286, 294, 319, 320, 360, 407, 408, 440, 294].map(width => {
          panel.style.boxSizing = 'content-box'
          panel.style.width = width + 'px'
          const rect = el => el.getBoundingClientRect()
          const groups = [...panel.querySelectorAll('.tp-module-group')]
          const buttons = [...panel.querySelectorAll('.tp-dev-btn')]
          const fits = [...panel.querySelectorAll('.tp-module-name, .tp-dev-matrix')].every(el =>
            el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1)
          return { width, fits, focus: document.activeElement === engine,
            columns: new Set(groups.map(el => rect(el).left)).size,
            count: buttons.length, sized: buttons.every(el => rect(el).width >= 44 && rect(el).height >= 44),
            paired: rect(buttons[0]).top === rect(buttons[1]).top }
        })
      })
      for (const row of sizes) {
        assert.ok(row.fits && row.focus && row.sized && row.count === 18, JSON.stringify(row))
        assert.equal(row.columns, row.width >= 408 ? 4 : 1, JSON.stringify(row))
        assert.equal(row.paired, row.width >= 286, JSON.stringify(row))
      }
    } else if (scenario.mode === 'tank-config') {
      await page.waitForValue('document.querySelectorAll(".tp-skill-btn").length', value => value === 20)
      await tap('[data-testid=tank-skills-max]')
      await page.waitForValue('document.querySelectorAll(".tp-skill-btn.is-on").length', value => value === 20)
      await tap('[data-testid=tank-skill-trigger-control]')
      await page.waitForValue('document.querySelector("[data-testid=tank-skill-triggers]").checked', Boolean)
      const overflow = await page.evaluate('[...document.querySelectorAll(".tp-skill-group")].some(el => el.scrollWidth > el.clientWidth + 1)')
      assert.equal(overflow, false, '实际配置列中的技能组不得横溢出')
    } else if (scenario.mode === 'dialog') {
      await tap('#dialog-vehicle')
      await page.waitForValue('!!document.querySelector(".vp-option")', Boolean)
      await reachableControls('.vp-option')
      await tap('.vp-option:last-child')
      await page.waitForValue('document.querySelector("#dialog-vehicle").getAttribute("aria-expanded")', value => value === 'false')
    } else if (scenario.mode === 'catalog') {
      await checkCovers(page)
      assert.equal(await page.evaluate('document.querySelectorAll(".sheet").length'), 0, '百科紧凑筛选不得弹出遮屏 Sheet')
      await reachableControls('[data-testid=tank-filters-primary] select, [data-testid=tank-filters-primary] button, [data-testid=filter-toggle]')
      await tap('[data-testid=filter-tier]')
      for (const [key, code] of [['ArrowDown', 40], ['Enter', 13]]) {
        await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code })
        await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code })
      }
      await page.waitForValue('document.querySelector("[data-testid=filter-tier]").value', value => value === '9')
      await tap('[data-testid=filter-toggle]')
      await page.waitForValue('!!document.querySelector("[data-testid=tank-filters]")', Boolean)
      assert.equal(await page.evaluate('document.querySelectorAll(".sheet").length'), 0, '展开更多筛选不得弹出遮屏 Sheet')
      await reachableControls('[data-testid=tank-filters] select, [data-testid=tank-filters] button')
      await tap('[data-testid=filter-toggle]')
      await page.waitForValue('!document.querySelector("[data-testid=tank-filters]")', Boolean)
      await tap('[data-testid=filter-chip][data-key=tier]')
      await page.waitForValue('!document.querySelector("[data-testid=filter-chip][data-key=tier]")', Boolean)
      await tap('[data-tank-id="9002"]')
      await page.waitForValue('document.querySelector("[data-testid=catalog-selected]").textContent', value => value === '9002')
      const cards = await page.evaluate(`(() => {
        const bg = (id) => getComputedStyle(document.querySelector('.tp-card[data-tank-id="' + id + '"]')).backgroundColor
        return { premium: bg(9001), collector: bg(9002), both: bg(9003) }
      })()`)
      assert.equal(cards.both, cards.premium, `双 true（premium+collector）必须与纯金币车同底色（premium 胜出）: ${JSON.stringify(cards)}`)
      assert.notEqual(cards.collector, cards.premium, `纯收藏车底色必须不同于金币车（info 而非 warning）: ${JSON.stringify(cards)}`)
    } else if (scenario.mode === 'hof') {
      for (const [tab, nth] of [['single', 1], ['hundred', 2], ['mark3', 3]]) {
        if (nth > 1) await tap(`[data-tour=hof-tabs] button:nth-child(${nth})`)
        assert.equal(await page.evaluate('document.querySelectorAll(".sheet").length'), 0, `${tab} 榜单不得弹出遮屏 Sheet`)
        await page.waitForValue(`!!document.querySelector('[data-hof-pane=${tab}] .hof-filter-bar [role=combobox]:not(:disabled)')`, Boolean)
        await reachableControls(`[data-hof-pane=${tab}] .hof-filter-bar select:not(:disabled), [data-hof-pane=${tab}] .hof-filter-bar input:not(:disabled), [data-hof-pane=${tab}] .hof-filter-bar button:not(:disabled)`)
        if (tab === 'single') {
          await tap('[data-hof-pane=single] [data-testid=filter-toggle]')
          await page.waitForValue('!!document.querySelector("[data-hof-pane=single] [data-testid=hof-more-filters]")', Boolean)
          assert.equal(await page.evaluate('document.querySelectorAll(".sheet").length'), 0, '单场展开次高频筛选不得弹出遮屏 Sheet')
          await reachableControls('[data-hof-pane=single] [data-testid=hof-more-filters] select:not(:disabled), [data-hof-pane=single] [data-testid=hof-more-filters] button:not(:disabled)')
          await tap('[data-hof-pane=single] [data-testid=filter-toggle]')
          await page.waitForValue('!document.querySelector("[data-hof-pane=single] [data-testid=hof-more-filters]")', Boolean)
        }
        await tap(`[data-hof-pane=${tab}] .hof-filter-bar [role=combobox]`)
        await page.waitForValue(`document.querySelector('[data-hof-pane=${tab}] .hof-filter-bar [role=combobox]').getAttribute('aria-expanded')`, value => value === 'true')
        await tap(`[data-hof-pane=${tab}] .vp-option:nth-child(2)`)
        await page.waitForValue(`document.querySelector('[data-hof-pane=${tab}] .hof-filter-bar [role=combobox]').dataset.value`, Boolean)
        await page.waitForValue(`document.querySelector('[data-hof-pane=${tab}] .hof-filter-bar [role=combobox]').getAttribute('aria-expanded')`, value => value === 'false')
        await tap(`[data-hof-pane=${tab}] [data-testid=filter-chip][data-key=vehicle]`)
        await page.waitForValue(`!document.querySelector('[data-hof-pane=${tab}] [data-testid=filter-chip][data-key=vehicle]')`, Boolean)
      }
      assert.ok(requests.some(path => path.startsWith('/api/hof?')), '单场列表真实 transport 必须执行')
      assert.ok(requests.some(path => path.startsWith('/api/hof/hundred?')), '百场列表真实 transport 必须执行')
      assert.ok(requests.some(path => path.startsWith('/api/hof/mark3?')), '三环列表真实 transport 必须执行')
      assert.equal(await page.evaluate('document.querySelector(".lb-wrap .error")?.textContent.trim() || ""'), '', '榜单及车辆选项不能停在错误态')
    } else {
      const compact = scenario.width < 1200
      const toc = compact ? '[data-testid=doc-toc-compact]' : '[data-testid=doc-toc]'
      if (compact) {
        await tap(`${toc} summary`)
        await page.waitForValue('document.querySelector("[data-testid=doc-toc-compact]").open', Boolean)
      }
      await reachableControls(`${toc} a`)
      await tap(`${toc} a[href="#section-18"]`)
      await page.waitForValue('location.hash === "#section-18"', Boolean)
      if (compact) assert.equal(await page.evaluate('document.querySelector("[data-testid=doc-toc-compact]").open'), false)
      else {
        const box = await page.evaluate('(() => {const el=document.querySelector("[data-testid=doc-toc]"), r=el.getBoundingClientRect();return {position:getComputedStyle(el).position,top:r.top,bottom:r.bottom,height:innerHeight}})()')
        assert.equal(box.position, 'sticky')
        assert.ok(box.top >= 0 && box.bottom <= box.height + 1, '桌面吸顶目录保持在可用视口内')
        if (scenario.profile === 'winter') {
          const tocSurface = await page.evaluate(`(() => {
            const nav = document.querySelector('[data-testid=doc-toc]')
            const link = nav.querySelector('a')
            const list = nav.querySelector('.doc-toc-list')
            const ns = getComputedStyle(nav), ls = getComputedStyle(link), gs = getComputedStyle(list)
            const rgba = value => value.split(/[^0-9.]+/).filter(Boolean).map(Number)
            const lum = color => {
              const [r, g, b] = color.map(value => {
                const channel = value / 255
                return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
              })
              return 0.2126 * r + 0.7152 * g + 0.0722 * b
            }
            const contrast = (a, b) => {
              const first = lum(a), second = lum(b)
              return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
            }
            const card = rgba(ns.backgroundColor)
            const alpha = card.length === 4 ? card[3] : 1
            const foreground = rgba(ls.color).slice(0, 3)
            const over = under => card.slice(0, 3).map((value, index) => value * alpha + under[index] * (1 - alpha))
            return {
              cardClass: nav.classList.contains('ui-card'),
              alpha,
              minRatio: Math.min(contrast(foreground, over([0, 0, 0])), contrast(foreground, over([255, 255, 255]))),
              color: ls.color,
              weight: Number(ls.fontWeight),
              gap: gs.rowGap,
              paddingTop: ls.paddingTop,
            }
          })()`)
          assert.equal(tocSurface.cardClass, true, '桌面目录必须使用共享卡片表面')
          assert.ok(tocSurface.alpha >= 0.9, `目录卡片表面必须足够不透明: ${JSON.stringify(tocSurface)}`)
          assert.ok(tocSurface.minRatio >= 4.5, `目录文字对卡片表面至少 4.5:1: ${JSON.stringify(tocSurface)}`)
          assert.ok(tocSurface.weight >= 500, `目录文字必须加粗到 500 以上: ${JSON.stringify(tocSurface)}`)
          assert.equal(tocSurface.gap, '0px', '目录项之间不得保留列表间隙')
          assert.equal(tocSurface.paddingTop, '4px', '目录项纵向内边距必须收紧')
        }
      }
      await page.waitForValue('!!document.querySelector("[data-testid=doc-back-to-top]")', Boolean)
      await tap('[data-testid=doc-back-to-top]')
      await page.waitForValue('window.scrollY < 2', Boolean)
    }
    if (scenario.mode === 'docs' && scenario.width >= 1200 && scenario.profile === 'summer') {
      // 独立组件夹具使用 window；真实路由必须在 main 内定位、回顶并且能完整打印。
      await page.goto(`${env.origin}/?view=history#section-4`)
      await page.waitForValue(`(() => {
        const main = document.querySelector('#main'), heading = document.getElementById('section-4')
        if (!main || !heading || main.scrollTop === 0 || window.scrollY !== 0) return false
        const { top, bottom } = heading.getBoundingClientRect()
        return top >= main.getBoundingClientRect().top - 1 && bottom <= main.getBoundingClientRect().bottom
      })()`, Boolean, { label: 'history deep link inside main' })
      const position = await page.evaluate('history.state.position')
      const lastLink = '[data-testid=doc-toc] li:last-child a'
      await tap(lastLink)
      await page.waitForValue('history.state.position', value => value === position + 1)
      await page.waitForValue(`document.querySelector('${lastLink}').getAttribute('aria-current') === 'location'`, Boolean)
      await tap('[data-testid=doc-back-to-top]')
      await page.waitForValue('document.querySelector("#main").scrollTop <= 1 && window.scrollY === 0', Boolean)
      await cdp('Emulation.setEmulatedMedia', { media: 'print' })
      const pages = await cdp('Page.printToPDF', {})
      assert.ok((Buffer.from(pages.data, 'base64').toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length > 1,
        '长文档应能输出多页')
      await cdp('Emulation.setEmulatedMedia', { media: 'screen' })
    }
    assert.ok(await page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), '页面不得产生横向溢出')
    if (scenario.touch !== false) {
      const touch = await measureTouchTargets(page)
      assert.ok(touch.scanned > 0, '触控扫描不得空跑')
      assert.deepEqual(touch.failures, [])
    }
  } catch (error) {
    failures.push(error.message, ...await page.diagnose(() => [...document.querySelectorAll('.hof-filter-bar, [data-testid=hof-more-filters], [data-testid=tank-filters-primary], [data-testid=tank-filters]')].map(el => {
      const r = el.getBoundingClientRect(), s = getComputedStyle(el)
      return { name: el.className, x:r.x, y:r.y, w:r.width, h:r.height, clientWidth:el.clientWidth, scrollWidth:el.scrollWidth, overflow:s.overflow, position:s.position, transform:s.transform }
    })))
  } finally {
    pendingCrops.resolve()
    failures.push(...page.consoleErrors)
    await cdp('Fetch.disable').catch(() => {})
    await env.chrome.client.send('Target.closeTarget', { targetId })
  }
  return { name: scenario.name, viewport: `${scenario.width}x${scenario.height}`, failures }
}
