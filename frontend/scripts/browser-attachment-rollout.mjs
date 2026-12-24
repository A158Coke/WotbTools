import assert from 'node:assert/strict'
import { findChrome, launchChromeForCdp } from './browser-chrome.mjs'
import { startFixtureServer } from './browser-fixtures/fixture-server.mjs'
import { callPageFunction, Page } from './browser-page.mjs'
import { cosmeticPath } from '../src/scene/tankViewer/appearance.ts'

async function draw(samples) {
  const { renderPreviews } = await import('/scripts/browser-fixtures/attachment-rollout.js')
  return renderPreviews(samples)
}

async function probe(origin, samples) {
  const chrome = await launchChromeForCdp(findChrome(), { extraArgs: ['--enable-unsafe-swiftshader'] })
  try {
    const { sessionId } = await chrome.openPage()
    const page = new Page(chrome.client, sessionId)
    await page.enable()
    const url = origin + '/attachment-rollout?assets=' + encodeURIComponent(origin)
    await chrome.client.send('Page.navigate', { url }, sessionId)
    await page.waitForValue('document.title', value => value === 'attachment-rollout')
    const results = []
    // Bound the lifetime of a WebGL context and the size of each CDP message.
    for (let i = 0; i < samples.length; i += 24) {
      const batch = await callPageFunction(chrome.client, sessionId, draw, samples.slice(i, i + 24))
      results.push(...batch)
    }
    assert.deepEqual(page.consoleErrors, [])
    assert.equal(results.length, samples.length)
    return {
      checked: results.length,
      partial: results.filter(row => row.partial).length,
      draws: results.reduce((total, row) => total + row.draws, 0),
      rates: Object.fromEntries(['expected', 'built', 'hidden', 'submitted', 'nested', 'children', 'invalid'].map(key =>
        [key, results.reduce((total, row) => total + row.rates[key], 0)])),
      missingRates: results.filter(({ rates }) =>
        rates.invalid > 0 || rates.built !== rates.expected || rates.built !== rates.hidden + rates.submitted),
      switches: results.flatMap(row => row.switches ?? []),
      socketStripes: results.reduce((sum, row) => sum + row.sockets, 0),
      paths: results.flatMap(row => row.paths),
      nested: results.flatMap(row => row.nested ?? []),
      history: results.flatMap(row => row.history ?? []),
      noDraw: results.filter(row => !row.draws),
    }
  } finally {
    await chrome.close()
  }
}

export async function renderAttachments(samples, verified) {
  const assets = new Map(samples.map(({ file }) => [cosmeticPath('attachments', file), file]))
  const { server, origin } = await startFixtureServer({
    middleware(request, response, next) {
      const path = request.url.split('?')[0]
      if (path === '/attachment-rollout') {
        response.setHeader('Content-Type', 'text/html')
        response.end('<title>attachment-rollout</title>')
      } else if (assets.has(path)) {
        response.setHeader('Content-Type', 'model/gltf-binary')
        response.end(verified(assets.get(path)))
      } else next()
    },
  })
  try {
    return await probe(origin, samples)
  } finally {
    await server.close()
  }
}
