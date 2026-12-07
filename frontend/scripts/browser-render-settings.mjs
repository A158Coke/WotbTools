import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { buildReplaySceneryGlb, FIXTURE_VISUAL_GLB, startFixtureAssetPack } from './browser-fixtures/fixture-asset-pack.mjs'
import { Page, closePageTarget, results, startFixtureServer } from './browser-workspace-interaction-core.mjs'

export const settingsScenarios = [
  { name: 'render-settings-desktop', width: 1280, height: 800 },
  { name: 'render-settings-portrait', width: 390, height: 844, touch: true },
  { name: 'render-settings-landscape', width: 844, height: 390, touch: true },
]

// Official onboarding replay revision 2 uses map 12 and these six vehicle types.
async function settingsAssets() {
  const vehicles = [6225, 4481, 29985, 6929, 19537, 20097]
  const terrain = Buffer.alloc(32 * 32 * 2)
  const ground = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#83946d' } }).webp().toBuffer()
  const json = value => ({ type: 'application/json', body: JSON.stringify(value) })
  const scenery = buildReplaySceneryGlb(await sharp(ground).png().toBuffer())
  const model = { type: 'model/gltf-binary', body: FIXTURE_VISUAL_GLB }
  return startFixtureAssetPack({
    tankCache: Object.fromEntries(vehicles.map(id => [id, { name: String(id) }])),
    extraRoutes: {
      '/index.json': json({ maps: { 12: { key: 'plant' } } }),
      '/map/plant/ground.webp': { type: 'image/webp', body: ground },
      '/map/plant/scenery.glb': { type: 'model/gltf-binary', body: scenery },
      '/map/plant/lighting.json': json({}),
      '/map/plant/ibl.webp': { type: 'image/webp', body: ground },
      '/map/plant/ground.layers.json': json({ height_blend: false, tiling: [1, 1],
        tile_scale: [1, 1, 1, 1], tile_colors: Array(4).fill([1, 1, 1]), flat_color: [1, 1, 1],
        lm_adjust: [1, 1, 1], tilemask_weight: 1, hb_scale: [1, 1, 1, 1],
        hb_offset: [0, 0, 0, 0], hb_softness: [1, 1, 1, 1] }),
      ...Object.fromEntries(['tile0', 'tile1', 'lm', 'cm', 'mask0', 'mask1'].map(key =>
        ['/map/plant/ground/' + key + '.webp', { type: 'image/webp', body: ground }])),
      '/map/plant/terrain.json': json({ size: 32, span: 1024, terrainLayout: 2, zmin: 0, zmax: 1,
        worldBounds: { min: [-512, -512, 0], max: [512, 512, 1] },
        terrainBinSha256: createHash('sha256').update(terrain).digest('hex') }),
      '/map/plant/terrain.u16.bin': { type: 'application/octet-stream', body: terrain },
      ...Object.fromEntries(vehicles.map(id => ['/glb/' + id + '/model.glb', model])),
    },
  })
}

export async function runRenderSettings(env, scenario) {
  const fixture = await startFixtureServer({ realReplay: true })
  const assets = await settingsAssets()
  const { targetId, sessionId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  async function click(selector) {
    await page.waitForValue('!!document.querySelector(' + JSON.stringify(selector) + ')', Boolean, { timeout: 90000, label: selector })
    await page.callWith(s => { document.querySelector(s).click() }, selector)
  }
  try {
    await page.enable()
    await page.client.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const counts = window.settingsOwners = { observers: 0, workers: 0, intervals: 0, raf: 0 }
      const stageObservers = new WeakSet()
      const NativeObserver = ResizeObserver
      window.ResizeObserver = class extends NativeObserver {
        observe(element, ...args) {
          if (element.matches('.pb-stage .scene') && !stageObservers.has(this)) { stageObservers.add(this); counts.observers++ }
          return super.observe(element, ...args)
        }
        disconnect() { if (stageObservers.delete(this)) counts.observers--; super.disconnect() }
      }
      const NativeWorker = Worker, workers = new WeakSet()
      window.Worker = class extends NativeWorker {
        constructor(...args) { super(...args); workers.add(this); counts.workers++ }
        terminate() { if (workers.delete(this)) counts.workers--; super.terminate() }
      }
      const intervals = new Set(), set = window.setInterval, clear = window.clearInterval
      window.setInterval = (...args) => { const id = set(...args); intervals.add(id); counts.intervals = intervals.size; return id }
      window.clearInterval = id => { intervals.delete(id); counts.intervals = intervals.size; clear(id) }
      const frames = new Set(), frame = window.requestAnimationFrame, cancel = window.cancelAnimationFrame
      window.requestAnimationFrame = cb => { const id = frame(t => { frames.delete(id); counts.raf = frames.size; cb(t) })
        frames.add(id); counts.raf = frames.size; return id }
      window.cancelAnimationFrame = id => { frames.delete(id); counts.raf = frames.size; cancel(id) }
    })()` }, sessionId)
    await page.emulate(scenario)
    await page.client.send('Page.navigate', { url: fixture.origin + '/?view=replay&ws-auth=0&debug&perf&q=low&logdepth=0&assets=' + encodeURIComponent(assets.origin) }, sessionId)
    await click('[data-testid="workspace-demo"]')
    await page.waitFor(() => !!document.querySelector('[data-testid="workspace-demo-label"]'), { timeout: 90000 })
    await click('[data-testid="ws-tab"][data-cap="replay"]')
    await click('[data-testid="viewer-mode-3d"]')
    await page.waitFor(() => window.__pbPane?.store.hasData && window.__pbV?.length > 0, { timeout: 90000, label: 'real 3D replay ready' })
    await page.probe(() => {
      const { sceneApi, store } = window.__pbPane
      sceneApi.setPlaying(false)
      sceneApi.seekTime(store.startTime + 100)
      sceneApi.setSpeed(2)
      sceneApi.setFollow(window.__pbV.find(v => v.group.visible).def.eid)
    })
    const selected = await page.probe(async () => {
      const v = window.__pbV.find(v => v.group.visible)
      const rowAnySelector = '.pb-root [data-test="pb-roster-row"], [data-test="pb-roster-dialog"] [data-test="pb-roster-row"]'
      if (!document.querySelector(rowAnySelector)) {
        document.querySelector('.pb-root [data-test="pb-roster-entry"]')?.click()
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      }
      const rowSelector = '[data-test="pb-roster-row"][data-account-id="' + v.def.eid + '"]'
      const roster = document.querySelector(`.pb-root ${rowSelector}, [data-test="pb-roster-dialog"] ${rowSelector}`)
      const label = document.querySelector('.pb-root .vehicle-class-button')
      ;(roster ?? label)?.click()
      return window.__pbPane.selectedEid
    })
    await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))')
    if (!scenario.touch) {
      const enter = await page.client.send('Runtime.evaluate', { expression: "document.querySelector('.pb-root').requestFullscreen()", userGesture: true, awaitPromise: true }, sessionId)
      assert.ok(!enter.exceptionDetails, 'enter native fullscreen')
    }
    await page.probe(() => {
      const root = document.querySelector('.pb-root')
      let scroll = root.parentElement
      while (scroll && !(scroll.scrollHeight > scroll.clientHeight && /auto|scroll/.test(getComputedStyle(scroll).overflowY))) scroll = scroll.parentElement
      scroll ??= document.scrollingElement
      window.settingsBefore = { doc: document, root, scroll, scrollTop: scroll.scrollTop, fullscreen: document.fullscreenElement, height: root.clientHeight, origin: performance.timeOrigin,
        renderer: window.__renderer, scene: window.__scene, gl: window.__renderer.getContext(),
        time: window.__pbPane.store.time, position: window.__camera.position.clone(), target: window.__controls.target.clone(),
        count: window.__pbV.length }
    })
    await click(await page.evaluate('!!document.fullscreenElement') ? '[data-testid="replay3d-settings-entry-fullscreen"]' : '[data-testid="replay3d-settings-entry"]')
    await click('[data-testid="replay3d-settings-quality"] button[data-value="high"]')
    await click('[data-testid="settings-logdepth"]')
    await click('[data-testid="replay3d-settings-save"]')
    await page.waitFor(() => ['idle', 'failed'].includes(window.__pbPane.store.settingsPhase)
      && (window.__pbPane.store.qualityKey === 'high' || !!window.__pbPane.store.settingsError), { timeout: 90000, label: 'settings completion' })
    const receipt = await page.probe(() => {
      const b = window.settingsBefore, p = window.__pbPane
      if (p.store.settingsError) throw new Error(p.store.settingsError)
      const gl = window.__renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info')
      return { gpu: ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL), browser: navigator.userAgent,
        shell: b.doc === document && b.root === document.querySelector('.pb-root') && b.origin === performance.timeOrigin,
        layout: document.fullscreenElement === b.fullscreen && b.scrollTop === b.scroll.scrollTop && b.root.clientHeight === b.height,
        world: b.scene !== window.__scene && b.renderer !== window.__renderer && b.gl.isContextLost()
          && window.__pbV?.length === b.count && window.__pbV.some(v => v.glb) && !!window.__terrain,
        water: !!window.__waterReflection?.debugTarget(), layers: !!window.__gdbg?.layers,
        clock: b.time === p.store.time && !p.store.playing && p.store.speed === 2,
        camera: p.store.cam === 'follow' && b.position.distanceTo(window.__camera.position) < 0.01
          && b.target.distanceTo(window.__controls.target) < 0.01, depth: window.__renderer.capabilities.logarithmicDepthBuffer }
    })
    assert.ok(selected != null, 'a vehicle was selected through the pane')
    assert.equal(await page.evaluate('window.__pbPane.selectedEid'), selected)
    console.log('[render-settings]', scenario.name, receipt)
    for (const key of ['shell', 'layout', 'world', 'water', 'layers', 'clock', 'camera', 'depth']) assert.equal(receipt[key], true, key)
    const live = await page.probe(async () => {
      const r = window.__renderer, gl = r.getContext(), v = window.__pbV[0], api = window.__pbPane.sceneApi
      const result = await api.setDynres(!window.__pbPane.store.dynres)
      return result.mode === 'live' && r === window.__renderer && gl === r.getContext() && v === window.__pbV[0]
    })
    assert.ok(live, 'dynres retains renderer, context and vehicles')
    if (!scenario.touch) {
      const cycles = await page.probe(async () => {
        const api = window.__pbPane.sceneApi, samples = []
        window.settingsBefore.gl = window.settingsBefore.renderer = window.settingsBefore.scene = null
        for (let i = 0; i < 13; i++) {
          let lost = true
          const at = performance.now()
          for (const quality of ['low', 'high']) {
            const old = window.__renderer.getContext()
            const result = await api.setQuality(quality)
            if (result.mode !== 'rebuilt') throw new Error(JSON.stringify(result))
            lost &&= old.isContextLost()
          }
          const { geometries, textures } = window.__renderer.info.memory
          samples.push({ ...window.settingsOwners, ms: Math.round(performance.now() - at), lost, geometries, textures,
            canvases: document.querySelectorAll('.pb-stage .scene canvas').length })
        }
        return samples
      })
      const measured = cycles.slice(3)
      console.log('[render-settings] resource cycles', JSON.stringify(measured))
      assert.ok(measured.every(s => s.lost && s.canvases === 1))
      assert.equal(new Set(measured.map(s => s.geometries)).size, 1)
      assert.equal(new Set(measured.map(s => s.textures)).size, 1)
      assert.ok(measured.every(s => s.observers === 1))
      for (const owner of ['workers', 'intervals', 'raf']) {
        assert.ok(measured.at(-1)[owner] <= measured[0][owner] + 1, owner + ' grew after warmup')
      }
      for (const mode of ['free', 'top', 'recorder']) {
        const restored = await page.callWith(async mode => {
          const { sceneApi: api, store } = window.__pbPane
          if (mode === 'recorder' && !store.recorderViewAvailable) api.seekTime(store.startTime + 5)
          api.setCam(mode)
          await new Promise(resolve => requestAnimationFrame(resolve))
          const before = store.cam
          const result = await api.setLogdepth(!store.logdepth)
          return { before, after: store.cam, result: result.status }
        }, mode)
        assert.deepEqual(restored, { before: mode, after: mode, result: 'applied' })
      }
      const retryTime = await page.evaluate('window.__pbPane.store.time')
      const failed = await page.probe(async () => {
        const api = window.__pbPane.sceneApi
        const job = api.setLogdepth(!window.__pbPane.store.logdepth)
        // ensureRenderer constructs the replacement before the first asynchronous asset lookup.
        window.__renderer.render = () => { throw new Error('injected draw failure') }
        return job
      })
      assert.equal(failed.status, 'failed')
      assert.equal(await page.evaluate("document.querySelectorAll('[data-testid=settings-status] button').length"), 3)
      await click('[data-testid="settings-status"] button')
      await page.waitFor(() => window.__pbPane.store.settingsPhase === 'idle')
      assert.equal(await page.evaluate('window.__pbPane.store.time'), retryTime)
    }
    await page.evaluate('window.settingsBefore.time = window.__pbPane.store.time; window.__pbPane.sceneApi.setPlaying(true)')
    await page.waitFor(() => window.__pbPane.store.time > window.settingsBefore.time + 0.1)
    await page.evaluate('document.fullscreenElement && document.exitFullscreen()')
    await click('[data-testid="viewer-mode-2d"]')
    await page.waitFor(() => new URLSearchParams(location.search).get('view') !== 'agent-replay')
    await click('[data-testid="viewer-mode-3d"]')
    await page.waitFor(() => window.__pbPane.store.hasData && window.__pbPane.store.playing)
    assert.deepEqual(page.consoleErrors.filter(message => message.startsWith('uncaught:')), [])
    results.push({ name: scenario.name, viewport: scenario.width + 'x' + scenario.height, failures: [] })
  } catch (error) {
    console.error('[render-settings]', error.message, await page.evaluate('document.body.innerText.slice(0, 750)'), await page.diagnose().catch(() => []), page.consoleErrors.slice(-4))
    throw error
  } finally {
    await closePageTarget(env.chrome, targetId)
    await assets.close()
    await fixture.server.close()
  }
}
