import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { findChrome, launchChromeForCdp } from './browser-chrome.mjs'
import { callPageFunction, Page } from './browser-page.mjs'
import { startFixtureServer } from './browser-fixtures/fixture-server.mjs'
import { openMapExamples, openPreviewPackage, openRelease } from './verify-scene-assets.mjs'
import { attachmentPreviewStates, camouflagePreviewStates } from '../src/scene/tankViewer/appearance.ts'
import { agentWasmIdentity, resolveWasmDevFile } from '../vite.config.js'

const examples = [
  'fixtures/replays/tournament-14-14-example.wotbreplay',
  'fixtures/replays/random-battle-example.wotbreplay',
  'fixtures/replays/cw-training-15-14-example.wotbreplay',
  'assets/onboarding/replay-2.wotbreplay',
  'fixtures/hall-of-fame/training-room-example.wotbreplay',
]

async function play(index) {
  const { exercise } = await import('/scripts/browser-fixtures/scene-playback.js')
  return exercise(index)
}

async function compare(sample) {
  const { exerciseArmor } = await import('/scripts/browser-fixtures/scene-armor.js')
  return exerciseArmor(sample)
}

async function mapView(input) {
  const { exerciseMap } = await import('/scripts/browser-fixtures/map-scenes.js')
  return exerciseMap(input)
}

async function parallelViews(input) {
  const { exerciseIsolation } = await import('/scripts/browser-fixtures/scene-isolation.js')
  return exerciseIsolation(input)
}

function appearanceCases(previous, attachments, camouflage, ids) {
  const mounts = JSON.parse(attachments.verified('index.json')).items
  const paints = JSON.parse(camouflage.verified('index.json')).items
  function appearanceForTank(tankId) {
    const variants = mounts.filter(row => row.placements[tankId]?.parts.length)
    const attachment = variants.find(row => attachmentPreviewStates(row.placements[tankId].parts).includes('shoot'))
      ?? variants.find(row => !row.placements[tankId].parts.some(part => part.variants || part.variantScenes))
    const skins = paints.filter(row => row.presets?.[tankId]?.preview.file)
    const paint = skins.find(row => camouflagePreviewStates(row.presets[tankId]).includes('shoot'))
      ?? skins.find(row => row.presets[tankId].preview.states) ?? skins[0]
    return {
      tankId, hasPrior: previous.files.has('tank/' + tankId + '.json'),
      paint: paint ? { key: paint.key, presets: { [tankId]: paint.presets[tankId] } } : null,
      attachment: attachment ? { key: attachment.key, placements: { [tankId]: attachment.placements[tankId] } } : null,
    }
  }
  return ids.map(appearanceForTank)
}

function jobs(samples, cases, simultaneous, count) {
  if (samples) return { invoke: mapView, tasks: samples.map(input => ({ input, meta: input })) }
  if (cases && !simultaneous) return { invoke: compare, tasks: cases.map(input => ({ input })) }
  return {
    invoke: simultaneous ? parallelViews : play,
    tasks: examples.slice(0, simultaneous ? examples.length : count).map((file, index) => ({
      input: simultaneous ? { index, cases } : index, meta: { file },
    })),
  }
}

async function run(folder, quality, count, armor, simultaneous, maps) {
  const { previous, version, samples } = maps ? openMapExamples(folder, maps) : openRelease(folder)
  const files = new Set(), missing = new Set(), absent = new Set()
  const sources = new Map([['/pack/', previous]])
  let cases, prior
  if (armor) {
    prior = openRelease(armor[0])
    const attachments = openPreviewPackage(armor[1]), camouflage = openPreviewPackage(armor[2])
    cases = appearanceCases(prior.previous, attachments, camouflage, armor.slice(3).map(Number))
    sources.set('/prior/', prior.previous)
    sources.set('/pack/attachments/', attachments)
    sources.set('/pack/camouflage/', camouflage)
  }
  const agent = agentWasmIdentity()
  const { origin, server } = await startFixtureServer({
    plugins: [{ name: 'pin-scene-check-wasm', config: () => ({ server: { hmr: false }, define: {
      __AGENT_WASM_COMMIT__: JSON.stringify(agent.commit),
      __AGENT_WASM_RELEASE__: JSON.stringify(agent.release),
    } }) }],
    middleware(req, res, next) {
      const path = req.url.split('?')[0]
      if (path === '/wasm/' + agent.commit + '/wotb_replay_wasm.js') {
        const module = resolveWasmDevFile(req.url.slice('/wasm'.length))
        assert(module.ok, 'Missing pinned replay module')
        res.setHeader('Content-Type', 'text/javascript')
        res.end(readFileSync(module.file))
      } else if (path === '/scene-check') {
        res.setHeader('Content-Type', 'text/html')
        res.end('<title>scene-check</title><main style="width:480px;height:270px"></main>')
      } else if (/^\/example\/[0-4]$/.test(path)) {
        res.end(readFileSync(resolve(import.meta.dirname, '../../common', examples[Number(path.at(-1))])))
      } else if (path.startsWith('/pack/') || path.startsWith('/prior/')) {
        const prefix = [...sources.keys()].reverse().find(key => path.startsWith(key))
        try {
          const file = decodeURIComponent(path.slice(prefix.length))
          const source = sources.get(prefix)
          if (!source.files.has(file)) {
            absent.add(path)
            res.writeHead(404).end()
            return
          }
          const data = source.verified(file)
          files.add(path)
          if (file.endsWith('.json')) res.setHeader('Content-Type', 'application/json')
          if (file.endsWith('.webp')) res.setHeader('Content-Type', 'image/webp')
          res.end(data)
        } catch {
          missing.add(path)
          res.writeHead(404).end()
        }
      } else next()
    },
  })
  let chrome, page
  try {
    chrome = await launchChromeForCdp(findChrome(), { gpu: true, extraArgs: ['--enable-unsafe-swiftshader'] })
    const { sessionId } = await chrome.openPage()
    page = new Page(chrome.client, sessionId)
    await page.enable()
    await chrome.client.send('Log.enable', {}, sessionId)
    chrome.client.on('Log.entryAdded', ({ entry }, id) => {
      if (id === sessionId && entry.source === 'rendering') console.error(entry.text.slice(0, 350))
    })
    await page.goto(origin + '/scene-check?q=' + quality + '&assets=' + encodeURIComponent(origin + '/pack'))
    const results = []
    const { invoke, tasks } = jobs(samples, cases, simultaneous, count)
    for (const { input, meta } of tasks) {
      const row = await callPageFunction(chrome.client, sessionId, invoke, input)
      console.error(meta?.file ?? input.path ?? input.tankId, row.issues ?? row.configs)
      results.push({ ...meta, ...row })
    }
    const released = await callPageFunction(chrome.client, sessionId, invoke, -1)
    return { release: version.release, client: version.client, prior: prior?.version.release, quality, results, released,
      errors: page.consoleErrors, verified: files.size,
      missing: [...missing], absent: [...absent] }
  } catch (error) {
    if (page?.consoleErrors.length) console.error(page.consoleErrors.slice(0, 4))
    if (missing.size) console.error('Unverified requests', [...missing])
    throw error
  } finally {
    await chrome?.close()
    await server.close()
  }
}

const [, , folder, mode = 'high', ...options] = process.argv
const maps = mode === '--maps'
const simultaneous = mode === '--isolation'
const armor = mode === '--armor' || simultaneous
const count = options[0] ?? '5'
assert(folder && (maps ? options.length > 0 : armor ? options.length >= 4 && options.slice(3).every(id => /^[1-9]\d*$/.test(id))
  : ['high', 'ultra', 'mid'].includes(mode) && /^[1-5]$/.test(count)),
  'Expected <map folder> --maps <source inventory> [IDs...] or <release> [high|ultra|mid] [count] or <release> --armor|--isolation <prior> <attachments> <camouflage> <tank IDs...>')
const report = await run(folder, maps ? 'scenery' : armor ? 'high' : mode, Number(count),
  armor ? options : null, simultaneous, maps ? options : null)
console.log(JSON.stringify(report, null, 2))
function needsReview(row) {
  if (row.degraded || row.issues?.length || row.partial) return true
  if (row.models !== row.vehicles || row.configs !== row.comparisons) return true
  return Object.keys(row.isolation?.status ?? {}).length > 0
}
if (report.missing.length || report.errors.length || report.results.some(needsReview)) process.exitCode = 2
