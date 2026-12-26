import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { findChrome, launchChromeForCdp } from './browser-chrome.mjs'
import { startFixtureServer } from './browser-fixtures/fixture-server.mjs'
import { callPageFunction, Page } from './browser-page.mjs'
import { cosmeticPath } from '../src/scene/tankViewer/appearance.ts'

async function draw(samples) {
  const { renderPreviews } = await import('/scripts/browser-fixtures/attachment-rollout.js')
  return renderPreviews(samples)
}

async function probe(origin, samples) {
  const chrome = await launchChromeForCdp(findChrome(), {
    gpu: process.env.WOTB_BROWSER_GPU === '1', extraArgs: ['--enable-unsafe-swiftshader'],
  })
  try {
    const { sessionId } = await chrome.openPage()
    const page = new Page(chrome.client, sessionId)
    await page.enable()
    const url = origin + '/attachment-rollout?assets=' + encodeURIComponent(origin)
    await chrome.client.send('Page.navigate', { url }, sessionId)
    await page.waitForValue('document.title', value => value === 'attachment-rollout')
    const results = []
    // Bound the lifetime of a WebGL context and the size of each CDP message.
    const size = samples[0]?.garage ? 1 : 6
    for (let i = 0; i < samples.length; i += size) {
      const batch = await callPageFunction(chrome.client, sessionId, draw, samples.slice(i, i + size))
      results.push(...batch)
      if (results.length % 120 === 0) console.error('已核对 %d / %d 个预览场景', results.length, samples.length)
    }
    assert.deepEqual(page.consoleErrors, [])
    assert.equal(results.length, samples.length)
    function totals(kind, keys = ['expected', 'built', 'hidden', 'submitted']) {
      return Object.fromEntries(keys.map(key => [key, results.reduce((total, row) => total + row[kind][key], 0)]))
    }
    function missing(counts) {
      return counts.built !== counts.expected || counts.built !== counts.hidden + counts.submitted
    }
    const partialScenes = results.filter(row => row.partial).map(({ file, scene, state }) => ({ file, scene, state }))
    return {
      checked: results.length,
      partial: partialScenes.length,
      partialScenes,
      draws: results.reduce((total, row) => total + row.draws, 0),
      rates: totals('rates', ['expected', 'built', 'hidden', 'submitted', 'nested', 'children', 'invalid']),
      meshes: totals('meshes'), sprites: totals('sprites'),
      missingRates: results.filter(({ rates }) => rates.invalid > 0 || missing(rates)),
      missingLayers: results.filter(row => missing(row.sprites) || missing(row.meshes))
        .map(({ file, scene, state, sprites, meshes }) => ({ file, scene, state, sprites, meshes })),
      pulses: results.flatMap(row => row.pulseReads),
      motionPoses: results.flatMap(row => row.motionPoses ?? []),
      effectCues: results.flatMap(row => row.effectCues ?? []),
      meshBirths: results.flatMap(row => row.meshBirths ?? []),
      spriteBirths: results.flatMap(row => row.spriteBirths ?? []),
      fades: results.flatMap(row => row.fades ?? []),
      switches: results.flatMap(row => row.switches ?? []),
      garages: results.flatMap(row => row.garage ?? []),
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
  const assets = new Map(samples.flatMap(({ file, preset, files, garage }) =>
    (files ?? [file]).map(path => [cosmeticPath(garage ? 'garage' : preset ? 'camouflage' : 'attachments', path), path])))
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

if (import.meta.main) {
  const manifest = process.argv[2]
  assert(manifest, 'Expected an exported camouflage sample.json')
  const { preview } = JSON.parse(readFileSync(manifest))
  assert.equal(preview.model, 'model.glb')
  const preset = { file: preview.model, states: preview.previewStates }
  const states = preset.states ? Object.entries(preset.states) : [[undefined, { scene: 0 }]]
  const samples = states.map(([state, entry]) => ({
    file: preset.file, scene: entry.scene, state, preset,
  }))
  assert(samples.length)
  const model = readFileSync(join(dirname(manifest), preset.file))
  console.log(JSON.stringify(await renderAttachments(samples, () => model), null, 2))
}
