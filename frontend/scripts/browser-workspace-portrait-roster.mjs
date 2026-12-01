import { check, tapElement } from './browser-workspace-interaction-core.mjs'

const dialog = '[data-test="pb-roster-dialog"]'
const entry = '[data-test="pb-roster-entry"]'

function battlefield() {
  const root = document.querySelector('.battle-playback')
  const map = root.querySelector('.pb-map').getBoundingClientRect()
  const transport = root.querySelector('[data-test="pb-transport-slot"]').getBoundingClientRect()
  return {
    y: scrollY, rootY: root.scrollTop, mapY: map.top, mapWidth: map.width, transportY: transport.top,
    time: root.querySelector('[data-test="pb-time"]').textContent,
    native: document.fullscreenElement === root, pseudo: root.classList.contains('pb-pseudo-fullscreen'),
  }
}

export async function checkPortraitRosterPath(page, failures, scenario) {
  const tap = async selector => {
    if (!await tapElement(page, selector, { touch: true })) throw new Error(`portrait target unreachable: ${selector}`)
  }
  // A normal workspace can already be scrolled when the player opens.
  if (scenario.width === 375) await page.evaluate(`document.querySelector('#app').style.transform = 'translateZ(0)'; document.body.style.paddingBlock = '240px 100vh'; scrollTo(0, 220)`)
  const modes = scenario.width === 390 ? ['normal', 'native', 'pseudo'] : ['normal']
  for (const mode of modes) {
    if (mode === 'pseudo') await page.evaluate("void Object.defineProperty(document.querySelector('.battle-playback'), 'requestFullscreen', { configurable: true, value: undefined })")
    if (mode !== 'normal') {
      await tap('[data-test="pb-fullscreen"]')
      await page.waitForValue(`(${battlefield.toString()})()`, state => state[mode], { label: `portrait ${mode} fullscreen` })
    }
    const before = await page.probe(battlefield)
    const opener = await page.callWith(selector => {
      const button = document.querySelector(selector)
      const rect = button.getBoundingClientRect()
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
      return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null
    }, entry)
    if (!opener) throw new Error('portrait roster button is not reachable from the battlefield')
    await page.tap({ ...opener, touch: true })
    const bounds = await page.callWith(selector => {
      const panel = document.querySelector(selector)
      const scrim = panel.closest('.dialog-scrim')
      const rect = panel.getBoundingClientRect()
      return { top: rect.top, bottom: rect.bottom, height: innerHeight,
        topHit: scrim.contains(document.elementFromPoint(innerWidth / 2, 1)),
        bottomHit: scrim.contains(document.elementFromPoint(innerWidth / 2, innerHeight - 1)) }
    }, dialog)
    check(failures, bounds.top >= -1 && bounds.bottom <= bounds.height + 1 && bounds.topHit && bounds.bottomHit,
      `${mode} shell clips or paints over the roster dialog: ${JSON.stringify(bounds)}`)
    const groups = await page.evaluate(`Array.from(document.querySelectorAll('${dialog} [data-team]'), team =>
      Array.from(team.querySelectorAll('[data-account-id]'), row => Number(row.dataset.accountId)))`)
    const order = scenario.recorder === 2 ? [2, 1] : [1, 2]
    check(failures, groups.length === 2 && groups.every((ids, i) => ids.length === 7
      && ids[0] === order[i] * 1000 + 1 && ids.at(-1) === order[i] * 1000 + 7),
      `${mode} roster team order: ${JSON.stringify(groups)}`)
    for (const ids of groups) {
      for (const id of [ids[0], ids.at(-1)]) {
        const row = `[data-account-id="${id}"]`
        const name = await page.evaluate(`document.querySelector('${dialog} ${row} .pb-team-player').textContent`)
        await tap(`${dialog} ${row}`)
        const player = await page.evaluate(`document.querySelector('${dialog} [data-test="pb-sb-player"]')?.textContent`)
        check(failures, player === name && await page.evaluate('document.activeElement?.dataset.test === "pb-sb-close"'),
          `${mode} expected readable, focused details for ${name}, got ${player}`)
        await tap(`${dialog} [data-test="pb-sb-close"]`)
        check(failures, await page.evaluate(`document.activeElement?.matches('${row}[aria-pressed="true"]')`),
          `${mode} detail return did not focus selected row ${id}`)
      }
    }
    if (mode === 'pseudo') {
      for (const type of ['keyDown', 'keyUp']) await page.client.send('Input.dispatchKeyEvent', {
        type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27,
      }, page.sessionId)
    } else await tap(`${dialog} .dialog-close`)
    await page.waitFor(() => !document.querySelector('[data-test="pb-roster-dialog"]'), { label: 'portrait roster dismissed' })
    await page.waitFor(() => document.activeElement?.dataset.test === 'pb-roster-entry', { label: 'roster opener focus restored' })
    const after = await page.probe(battlefield)
    check(failures, JSON.stringify(before) === JSON.stringify(after),
      `${mode} roster changed the battlefield: ${JSON.stringify({ before, after })}`)
    console.log(`[portrait-roster] ${scenario.width} ${mode} ${JSON.stringify(after)}`)
    if (mode !== 'normal') {
      await tap('[data-test="pb-fullscreen"]')
      if (mode === 'pseudo') await page.evaluate("delete document.querySelector('.battle-playback').requestFullscreen")
      await page.waitForValue(`(${battlefield.toString()})()`, state => !state.native && !state.pseudo, { label: `exit portrait ${mode}` })
    }
  }
  if (scenario.width === 375) await page.evaluate("document.querySelector('#app').style.removeProperty('transform'); document.body.style.removeProperty('padding-block'); scrollTo(0, 0)")
  if (scenario.width === 390) {
    const play = '[data-test="pb-play"]'
    const initialLabel = await page.evaluate(`document.querySelector('${play}').getAttribute('aria-label')`)
    await tap(play)
    await tap(entry)
    const playingAt = (await page.probe(battlefield)).time
    await page.waitForValue(`(${battlefield.toString()})().time`, time => time !== playingAt, { label: 'clock advances in portrait roster' })
    await tap(`${dialog} .dialog-close`)
    check(failures, await page.evaluate(`document.querySelector('${play}').getAttribute('aria-label')`) !== initialLabel,
      'returning from the roster must keep playback running')
    await tap(play)
  }
}
