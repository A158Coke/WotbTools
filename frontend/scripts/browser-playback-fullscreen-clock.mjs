import { Page, check, closePageTarget, dragPointer, results, setLastPage, tapElement } from './browser-workspace-interaction-core.mjs'

export const FULLSCREEN_CLOCK_SCENARIOS = ['native', 'missing', 'denied', 'timeout', 'late'].map(mode => ({
  name: `ws2d-fullscreen-clock-${mode}`, mode, width: 844, height: 390, touch: true,
}))

export async function runFullscreenClock(env, scenario) {
  const { targetId, sessionId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  setLastPage(page)
  const failures = []
  const clock = () => page.evaluate("document.querySelector('.pb-range').valueAsNumber")
  async function tap(test) {
    if (!await tapElement(page, `[data-test="${test}"]`, scenario)) throw new Error(`${test} is unreachable`)
  }
  try {
    await page.enable()
    await page.emulate(scenario)
    await page.goto(`${env.origin}/scripts/browser-fixtures/playback-controls.html?duration=60&players=7&shell=immersive`)
    await page.waitFor(() => !!document.querySelector('[data-test="pb-play"]'), { label: 'transport ready' })
    const slider = await page.probe(() => {
      const range = document.querySelector('.pb-range')
      range.scrollIntoView({ block: 'center' })
      const r = range.getBoundingClientRect()
      return { x: r.left + 8, y: r.top + r.height / 2, middle: r.left + r.width / 2 }
    })
    await dragPointer(page, slider, { x: slider.middle, y: slider.y }, scenario)
    const paused = await clock()
    check(failures, paused > 20 && paused < 40, `seek drag ended at ${paused}s`)
    await tap('pb-fwd5')
    const forward = await clock()
    check(failures, Math.abs(forward - paused - 5) < 0.11, `+5 moved from ${paused} to ${forward}`)
    await tap('pb-back5')
    check(failures, (await clock()) === paused, `−5 returned to ${await clock()}, expected ${paused}`)

    await page.callWith(mode => {
      const root = document.querySelector('[data-test="battle-playback"]')
      if (mode === 'missing') root.requestFullscreen = undefined
      if (mode === 'denied') root.requestFullscreen = () => Promise.reject(new DOMException('Denied', 'NotAllowedError'))
      if (mode === 'timeout') root.requestFullscreen = () => new Promise(() => {})
      if (mode === 'late') {
        const enter = root.requestFullscreen.bind(root)
        // Trigger actual native promotion only after the pseudo session is observable.
        root.requestFullscreen = () => new Promise((resolve, reject) => {
          window.finishDelayedFullscreen = () => enter().then(resolve, reject)
        })
      }
    }, scenario.mode)
    await tap('pb-fullscreen')
    if (scenario.mode !== 'native') {
      await page.waitFor(() => document.querySelector('.pb-pseudo-fullscreen') !== null
        && document.documentElement.hasAttribute('data-pb-pseudo-fullscreen'), { label: 'pseudo session and scroll lock' })
      if (scenario.mode === 'late') {
        const promotion = await page.client.send('Runtime.evaluate', {
          expression: 'window.finishDelayedFullscreen()', userGesture: true, awaitPromise: true,
        }, sessionId)
        if (promotion.exceptionDetails) throw new Error('delayed native fullscreen request failed')
      }
    }
    if (scenario.mode === 'native' || scenario.mode === 'late') {
      await page.waitFor(() => document.fullscreenElement?.matches('[data-test="battle-playback"]') === true
        && !document.documentElement.hasAttribute('data-pb-pseudo-fullscreen'), { label: 'owned native session' })
    }
    check(failures, (await clock()) === paused, 'entering fullscreen changed paused time')
    if (scenario.mode === 'native') {
      await tap('pb-speed-current')
      await tap('pb-speed-2')
      await tap('pb-play')
    }
    await tap('pb-fullscreen')
    await page.waitFor(() => !document.fullscreenElement && !document.documentElement.hasAttribute('data-pb-pseudo-fullscreen')
      && document.querySelector('[data-test="pb-fullscreen"]')?.getAttribute('aria-pressed') === 'false',
    { label: 'fullscreen exit and unlocked document' })
    const restored = await page.probe(() => ({
      focus: !!document.activeElement?.closest('[data-test="pb-fullscreen"]'),
      viewport: [innerWidth, innerHeight],
    }))
    check(failures, restored.focus && restored.viewport[0] === scenario.width && restored.viewport[1] === scenario.height,
      `focus or viewport lost after exit: ${JSON.stringify(restored)}`)
    if (scenario.mode === 'native') {
      const rate = await page.probe(async () => {
        const range = document.querySelector('.pb-range')
        const from = range.valueAsNumber
        const start = performance.now()
        await new Promise(resolve => setTimeout(resolve, 1200))
        return (range.valueAsNumber - from) * 1000 / (performance.now() - start)
      })
      check(failures, rate > 1.6 && rate < 2.4, `expected continued 2× playback after exit, measured ${rate.toFixed(2)}×`)
      await tap('pb-play')
    } else {
      check(failures, (await clock()) === paused, 'exit changed paused time')
    }
    results.push({ name: scenario.name, failures, viewport: `${scenario.width}x${scenario.height}` })
  } finally {
    await closePageTarget(env.chrome, targetId)
  }
}
