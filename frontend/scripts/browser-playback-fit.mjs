import { measureOcclusion } from './browser-occlusion.mjs'
import { Page } from './browser-page.mjs'

export const FIT_SCENARIOS = [[1280, 720], [1600, 900], [1024, 768], [390, 844], [740, 360], [844, 390], [600, 320]]
  .map(([width, height]) => ({ name: `ws2d-fit-${width}x${height}`, width, height, touch: width < 900 }))

function geometryProbe() {
  const stage = document.querySelector('.pb-map-stage')
  const map = stage.querySelector('.pb-map')
  const svg = map.querySelector('.pb-svg')
  const image = map.querySelector('.pb-basemap')
  const rect = element => {
    const { x, y, width, height } = element.getBoundingClientRect()
    return [x, y, width, height].map(value => +value.toFixed(2))
  }
  const bounds = map.getBoundingClientRect()
  const frame = image.getBoundingClientRect()
  const v = svg.viewBox.baseVal
  const ctm = svg.getScreenCTM()
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, w]) => {
    const p = new DOMPoint(v.x + u * v.width, v.y + w * v.height).matrixTransform(ctm)
    // elementsFromPoint includes the shape and overflow clips of each painted layer.
    const x = p.x + (u ? -0.5 : 0.5), y = p.y + (w ? -0.5 : 0.5)
    const stack = document.elementsFromPoint(x, y)
    return { x: +p.x.toFixed(2), y: +p.y.toFixed(2), raster: stack.includes(image), svg: stack.includes(svg) }
  })
  const markers = [...map.querySelectorAll('.pb-vehicle')].map(marker => {
    const hit = marker.querySelector('.pb-hitbox').getBoundingClientRect()
    const x = hit.x + hit.width / 2, y = hit.y + hit.height / 2
    const label = marker.querySelector('.pb-label-tank')
    const l = label?.getBoundingClientRect()
    return { id: marker.dataset.test, point: [x, y],
      labelBox: label ? rect(label) : null, name: label?.textContent.trim(), edgeDistance: Math.min(x - frame.left, frame.right - x, y - frame.top, frame.bottom - y),
      hit: marker.contains(document.elementFromPoint(x, y)), label: !!l && l.width > 0 && l.height > 0
        && l.left >= bounds.left - 1 && l.right <= bounds.right + 1 && l.top >= bounds.top - 1 && l.bottom <= bounds.bottom + 1 }
  }).sort((a, b) => a.edgeDistance - b.edgeDistance)
  const controls = [...document.querySelectorAll('.pb-controls button')].filter(el => el.getClientRects().length)
  const controlHit = el => {
    const r = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
  }
  return { stage: rect(stage), clip: rect(map), raster: rect(image), svg: rect(svg),
    available: [Math.max(bounds.left, stage.getBoundingClientRect().left + stage.clientLeft),
      Math.max(bounds.top, stage.getBoundingClientRect().top + stage.clientTop),
      Math.min(map.clientWidth, stage.clientWidth), Math.min(map.clientHeight, stage.clientHeight)],
    firstFrame: window.__firstFitFrame, imageSize: [image.naturalWidth, image.naturalHeight], dpr: devicePixelRatio,
    fit: +map.querySelector('.pb-viewport').dataset.viewScale, time: document.querySelector('.pb-range').value,
    corners, edge: markers[0], visibleMarkers: markers.length,
    controls: controls.length ? [controlHit(controls[0]), controlHit(controls.at(-1))] : [],
    overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
  }
}

async function inspectGeometry(page) {
  // The raster and SVG intentionally delegate input to the viewport. Temporarily include them
  // in hit-test stacking without disturbing geometry or the vehicle buttons above the SVG.
  await page.evaluate(`(() => {
    const style = document.createElement('style')
    style.id = 'measure-map-corners'
    style.textContent = '.pb-map .pb-basemap, .pb-map .pb-svg { pointer-events: auto }'
    document.head.appendChild(style)
  })()`)
  try {
    return await page.probe(geometryProbe)
  } finally {
    await page.evaluate("document.getElementById('measure-map-corners').remove()")
  }
}

async function checkTopEdgeRecorder(page, origin, failures) {
  await page.goto(`${origin}/scripts/browser-fixtures/playback-controls.html?players=7&shell=immersive&topEdgeRecorder=1`)
  await page.waitFor(() => !!document.querySelector('.pb-recorder-badge'), { label: 'top-edge recorder' })
  const boxes = () => page.probe(() => {
    const badge = document.querySelector('.pb-recorder-badge')
    const marker = badge.closest('.pb-vehicle')
    const rect = marker.getBoundingClientRect()
    const selected = marker.querySelector('.pb-selected-mark')?.getBoundingClientRect()
    return {
      x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
      badgeBottom: badge.getBoundingClientRect().bottom,
      selectedTop: selected?.top, selectedBottom: selected?.bottom,
      nameTop: marker.querySelector('.pb-label-tank').getBoundingClientRect().top,
      hpBottom: marker.querySelector('.pb-hp-hud').getBoundingClientRect().bottom,
      mapBottom: marker.closest('.pb-map').getBoundingClientRect().bottom,
    }
  })
  const fit = await boxes()
  for (let i = 0; i < 9; i++) {
    await page.client.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x: fit.x, y: fit.y, deltaX: 0, deltaY: -100, modifiers: 2,
    }, page.sessionId)
  }
  await page.waitFor(() => document.querySelector('.pb-viewport').dataset.viewScale === '4', { label: 'recorder at maximum zoom' })
  const zoomed = await boxes()
  for (const state of [fit, zoomed]) {
    if (state.nameTop <= state.badgeBottom || state.hpBottom > state.mapBottom) {
      failures.push(`top-edge recorder label must clear its badge and fit inside the map: ${JSON.stringify(state)}`)
    }
  }
  console.log('[recorder-badge] label clearance at fit / 4x (CSS px):',
    (fit.nameTop - fit.badgeBottom).toFixed(2), (zoomed.nameTop - zoomed.badgeBottom).toFixed(2))
  await page.tap({ x: zoomed.x, y: zoomed.y, touch: true })
  await page.waitFor(() => !!document.querySelector('.pb-vehicle:has(.pb-recorder-badge) .pb-selected-mark'),
    { label: 'selected recorder at top edge' })
  const selected = await boxes()
  if (selected.selectedTop <= selected.badgeBottom || selected.selectedBottom >= selected.nameTop) {
    failures.push(`selection arrow must fit between the recorder badge and its label: ${JSON.stringify(selected)}`)
  }
}

export async function runFitScenario(env, scenario) {
  const failures = []
  const { sessionId, targetId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  try {
    await page.enable()
    await page.client.send('Network.enable', {}, sessionId)
    await page.client.send('Network.setBlockedURLs', { urls: ['https://*'] }, sessionId)
    await page.emulate({ ...scenario, deviceScaleFactor: scenario.touch ? 3 : 1 })
    await page.client.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const observer = new MutationObserver(() => {
        const image = document.querySelector('.pb-basemap')
        if (!image) return
        observer.disconnect()
        requestAnimationFrame(() => {
          const r = image.getBoundingClientRect()
          window.__firstFitFrame = [r.x, r.y, r.width, r.height].map(n => +n.toFixed(2))
        })
      })
      observer.observe(document, { subtree: true, childList: true })
    })()` }, sessionId)
    const shell = scenario.touch && scenario.width > scenario.height ? '&shell=immersive' : ''
    await page.goto(`${env.origin}/scripts/browser-fixtures/playback-controls.html?realBattle=1${shell}`, { timeout: 90_000 })
    await page.waitFor(() => document.querySelector('.pb-basemap')?.naturalWidth > 0, { timeout: 90_000, label: 'real replay bitmap loaded' })
    await page.evaluate(`(() => {
      const seek = document.querySelector('.pb-range')
      seek.value = 60
      seek.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    await page.waitFor(() => document.querySelector('.pb-time')?.textContent.includes('1:00'), { label: 'paused real replay at 60s' })
    // The projection owner intentionally returns no vehicles until model preload settles.
    await page.waitFor(() => !!document.querySelector('.pb-vehicle .pb-hitbox'), { timeout: 60_000, label: 'projected vehicles at 60s' })
    await page.animationsSettled()
    await page.evaluate('document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))')
    const metrics = await inspectGeometry(page)
    const occlusion = await measureOcclusion(page, { primary: '.pb-map', projectedContent: '.pb-basemap',
      persistent: ['.pb-hud', '.pb-mobile-overlay-content', '.pb-kill-feed', '.pb-team-lane'], ignore: ['.pb-vehicle'] })
    const stageArea = metrics.stage[2] * metrics.stage[3]
    const imageArea = occlusion.primaryArea
    const ratio = area => +(area / stageArea * 100).toFixed(2)
    console.log('[fit-geometry]', JSON.stringify({ viewport: [scenario.width, scenario.height], ...metrics,
      area: occlusion.usableArea, usablePct: ratio(occlusion.usableArea), visibleImagePct: ratio(imageArea),
      occlusion: occlusion.items.map(({ label, pct, centralPct }) => ({ label, pct, centralPct })) }))
    failures.push(...occlusion.failures)
    const [x, y, w, h] = metrics.raster
    const [cx, cy, cw, ch] = metrics.available
    if (Math.abs(x - cx - (cw - w) / 2) > 1 || Math.abs(y - cy - (ch - h) / 2) > 1 ||
        Math.min(cw - w, ch - h) < -1 || Math.min(cw - w, ch - h) > 1) failures.push('initial fit leaves a gap or clips the image')
    if (metrics.corners.some(p => !p.raster || !p.svg)) failures.push('a projected raster/SVG corner is clipped')
    if (metrics.overflow > 1 || metrics.controls.length !== 2 || metrics.controls.includes(false)) failures.push('overflow or unreachable transport')
    if (!metrics.edge?.hit || !metrics.edge.label) failures.push('outermost visible vehicle or label is unreachable')
    if (scenario.width === 390) {
      await page.evaluate("document.querySelector('.pb-map').style.clipPath = 'inset(3px)'")
      const mutant = await inspectGeometry(page)
      if (mutant.corners.every(p => p.raster && p.svg)) failures.push('negative control missed a cropped corner')
      await page.evaluate("document.querySelector('.pb-map').style.removeProperty('clip-path')")
    }
    if (metrics.edge?.hit) {
      const [x, y] = metrics.edge.point
      await page.tap({ x, y, touch: scenario.touch })
      const matched = await page.callWith(id => {
        const player = document.querySelector('[data-test=pb-sb-player]')?.textContent.trim()
        const marker = document.querySelector(`[data-test="${id}"]`)
        return !!player && marker?.getAttribute('aria-label')?.startsWith(player + ':')
      }, metrics.edge.id)
      if (!matched) failures.push('edge marker tap did not open its player details')
    }
    if (scenario.width === 600) await checkTopEdgeRecorder(page, env.origin, failures)
    failures.push(...page.consoleErrors)
    return { name: scenario.name, failures, viewport: `${scenario.width}x${scenario.height}` }
  } catch (error) {
    const state = await page.evaluate(`({ time: document.querySelector('.pb-time')?.textContent, src: document.querySelector('.pb-basemap')?.currentSrc, ready: document.readyState })`)
    throw new Error(`${error.message}; ${JSON.stringify(state)}; ${page.consoleErrors.join(' | ')}`)
  } finally {
    await env.chrome.client.send('Target.closeTarget', { targetId })
  }
}
