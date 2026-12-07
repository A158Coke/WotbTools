import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { findChrome, launchChromeForCdp } from './browser-chrome.mjs'
import { callPageFunction, Page } from './browser-page.mjs'

// WOTB_ASSET_PROXY on the Vite dev server points to the private Caddy origin.
const [app, receiptPath, xi, comparison] = process.argv.slice(2)
if (!app || !receiptPath || !xi) throw new Error('usage: node scripts/verify-wg-candidate.mjs <vite-url> <candidate.json> <xi-dataset> [old-dataset]')
const receipt = JSON.parse(readFileSync(receiptPath))
const proof = JSON.parse(readFileSync(new URL('./evidence/m47-proof.json', pathToFileURL(receiptPath))))
const browser = await launchChromeForCdp(findChrome())
try {
  const { sessionId } = await browser.openPage()
  const page = new Page(browser.client, sessionId)
  await page.enable()
  const results = {}
  async function open(view, dataset, extra = {}) {
    const url = new URL(app)
    url.search = new URLSearchParams({ view, assets: '/__assets', data: dataset, ...extra })
    await page.goto(url.href)
  }
  async function readVehicle(dataset, id) {
    await open('agent-tankopedia', dataset, { tank: String(id) })
    await page.waitFor(() => Boolean(document.querySelector('.tp-detail-name') && document.querySelector('[data-testid="tank-open-research"]')))
    return callPageFunction(browser.client, sessionId, async (tankId, datasetId, moduleIds) => {
      const agent = await import('/src/scene/agentData.ts')
      const research = await import('/src/utils/researchCatalog.js')
      const setup = await import('/src/replay-local/compute/tankSetup.ts')
      const { computeCharacteristics } = await import('/src/replay-local/compute/characteristics.ts')
      const [detail, roster, catalog] = await Promise.all([agent.fetchTankData(tankId), agent.fetchTankEncyclopedia(), research.loadResearchCatalog()])
      const modules = setup.findTankModules(await research.loadTankModules(detail.nation), tankId)
      const stock = setup.baseSelection({ detail, modules })
      let chosen = tankId === 1 ? detail.configs.length - 1 : stock.config
      let engine = stock.engine
      let track = stock.track
      if (tankId === 12849) chosen = detail.configs.findIndex(c => c.burst_reloads?.length > 1)
      if (tankId === 23105) {
        chosen = detail.configs.findIndex(c => c.turret_local === moduleIds.turrets.localId && c.gun_local === moduleIds.guns.localId)
        engine = modules.engines.findIndex(m => m.localId === moduleIds.engines.localId)
        track = modules.chassis.findIndex(m => m.localId === moduleIds.chassis.localId)
      }
      if ([chosen, engine, track].some(i => i < 0)) throw new Error('The requested WG configuration is unavailable')
      const choice = setup.resolveSetup({ detail, modules, catalog, url: { config: chosen, engine, track } })
      const computed = computeCharacteristics(setup.buildComputeInput({ detail, modules, catalog, selection: choice }))
      const config = detail.configs[choice.config]
      const answer = {
        name: document.querySelector('.tp-detail-name').textContent.trim(), listed: Boolean(roster[tankId]),
        modules: [config.turret_local, config.gun_local, modules.engines[choice.engine].localId, modules.chassis[choice.track].localId],
        moduleReload: modules.turrets[choice.turret].guns[choice.gun].stats.reloadTime,
        rawReload: config.reload_time, reload: computed.gunShellReloadTime, weightT: computed.weight, hp: computed.enginePower,
        configs: detail.configs.length, shellIds: config.shell_global_ids, burstReloads: config.burst_reloads, maxHealth: computed.maxHealth,
        setup: choice,
      }
      if (tankId === 23105) {
        for (const rel of [detail.model_url, detail.visual_model_url]) {
          const response = await fetch('/__assets/v/' + datasetId + rel)
          const data = new Uint8Array(await response.arrayBuffer())
          if (!response.ok || new TextDecoder().decode(data.slice(0, 4)) !== 'glTF') throw new Error(rel)
        }
      }
      if (detail.tier === 11) {
        const { projectTankUpgrades, boundAbility } = await import('/src/replay-local/compute/tankUpgrades.ts')
        const stock = projectTankUpgrades(detail, modules, 'stock')
        const top = projectTankUpgrades(detail, modules, 'top')
        const auxiliary = boundAbility(modules, catalog, 'consumables', 'auxilliaryWeapons')
        answer.xi = { stock: stock.selection.mode, top: top.selection.mode, supported: top.selection.supported,
          stockHp: stock.detail.hp, topHp: top.detail.hp, auxiliary: auxiliary?.auxiliaryGun?.shots?.length ?? 0,
          mismatchedItemAccepted: Boolean(boundAbility(modules, { ...catalog, consumablesGameVersion: 'mismatch' }, 'consumables', 'auxilliaryWeapons')) }
      }
      return answer
    }, id, dataset, proof.moduleIds)
  }
  const id = receipt.candidate_id
  await open('agent-tankopedia', id)
  await page.waitFor(() => Boolean(document.querySelector('[data-testid="tank-card"]')))
  results.m47 = await readVehicle(id, 23105)
  assert.equal(results.m47.listed, true)
  assert.equal(results.m47.name, 'M47 Chevalier')
  assert.equal(results.m47.weightT, proof.values.weightKg / 1000)
  assert.equal(results.m47.hp, proof.values.engineHp)
  assert.equal(results.m47.moduleReload, proof.values.reloadSeconds)
  assert.deepEqual(results.m47.modules, ['turrets', 'guns', 'engines', 'chassis'].map(k => proof.moduleIds[k].localId))
  assert.deepEqual(results.m47.shellIds, proof.shells.map(s => s.replayId))
  assert.ok(results.m47.reload > 0)
  await page.evaluate('document.querySelector(\'[data-testid="tank-open-research"]\').click()')
  await page.waitFor(() => Boolean(document.querySelector('[data-testid="tank-research-dialog"]')))
  await open('agent-techtree', id, { nation: 'france' })
  await page.waitFor(() => Boolean(document.querySelector('[data-testid^="techtree-cell-"]')))
  results.treeNodes = await page.evaluate('document.querySelectorAll(\'[data-testid^="techtree-cell-"]\').length')
  results.multi = await readVehicle(id, 1)
  assert.ok(results.multi.configs > 1)
  results.auto = await readVehicle(id, 12849)
  assert.ok(results.auto.burstReloads.length > 1)
  results.xi = (await readVehicle(xi, 30737)).xi
  assert.equal(results.xi.stock, 'stock')
  assert.equal(results.xi.top, 'top')
  assert.ok(results.xi.supported && results.xi.auxiliary > 0)
  assert.equal(results.xi.mismatchedItemAccepted, false)
  if (comparison) results.oldM47 = await readVehicle(comparison, 23105)
  console.log(JSON.stringify({ candidate: id, manifestSha256: receipt.pack.manifest_sha256, xiDataset: xi, ...results }, null, 2))
} finally {
  await browser.close()
}
