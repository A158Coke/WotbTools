import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { findChrome, launchChromeForCdp } from './browser-chrome.mjs'
import { Page } from './browser-page.mjs'

const frontend = new URL(process.env.WOTB_VERSION_DIFF_URL || 'http://127.0.0.1:5199')
const origin = process.env.WOTB_VERSION_DIFF_ASSETS || 'http://127.0.0.1:8129'
const expectedFile = process.env.WOTB_VERSION_DIFF_EXPECTED
frontend.searchParams.set('assets', origin)
const catalog = await (await fetch(`${origin}/versions.json`)).json()
const versions = catalog.datasets.filter(entry => entry.status !== 'revoked')
const from = versions.find(entry => entry.id !== catalog.default)
const to = versions.find(entry => entry.id === catalog.default)
assert.ok(from && to, 'fixture must expose two dataset releases')
const oldEndpoint = `${origin}/compare/v1/${from.id}/${from.release}/${to.id}/${to.release}/summary.json`
assert.ok([404, 410].includes((await fetch(oldEndpoint)).status), 'local asset service must have no comparison upstream')

const chrome = await launchChromeForCdp(findChrome())
try {
  const { sessionId } = await chrome.openPage()
  const page = new Page(chrome.client, sessionId)
  await page.enable()
  await page.goto(frontend.href)
  const actual = await page.callWith(async (from, to) => {
    const { createDiffPair, fetchPairSummary, fetchTankDiff, fetchMapDiff } =
      await import('/src/composables/useVersionDiff.ts')
    const start = performance.now()
    const pair = createDiffPair(from, to)
    const summary = await fetchPairSummary(pair)
    const elapsedMs = Math.round(performance.now() - start)
    const tankId = summary.tanks.find(row => row.detail)?.id
    const mapId = (summary.maps[0] ?? summary.mapsPresentationOnly[0])?.mapId
    return {
      elapsedMs,
      summary,
      fromRelease: summary.pair.from.release,
      toRelease: summary.pair.to.release,
      tankId,
      mapId,
      tank: tankId == null ? null : await fetchTankDiff(pair, tankId),
      map: mapId == null ? null : await fetchMapDiff(pair, mapId),
    }
  }, from, to)
  assert.equal(actual.fromRelease, from.release)
  assert.equal(actual.toRelease, to.release)
  assert.ok(actual.tank && Number(actual.tank.tankId) === Number(actual.tankId), 'worker must compute tank detail')
  assert.ok(actual.map && Number(actual.map.mapId) === Number(actual.mapId), 'worker must compute map detail')
  if (expectedFile) {
    const expected = JSON.parse(readFileSync(expectedFile, 'utf8'))
    // Compare the upstream engine JSON separately from the browser's presentation flags.
    delete actual.summary.meta.generated
    delete expected.summary.meta.generated
    for (const row of actual.summary.tanks || []) {
      delete row.parameterContent
      delete row.parameterCategories
      delete row.moduleNames
    }
    assert.deepEqual(actual.summary, expected.summary)
    assert.deepEqual(actual.tank, expected.tank)
    assert.deepEqual(actual.map, expected.map)
  }
  console.log(`Browser computed the version summary in ${actual.elapsedMs} ms, plus tank ${actual.tankId} and map ${actual.mapId}`)
} finally {
  await chrome.close()
}
