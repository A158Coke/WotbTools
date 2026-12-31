import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { findChrome, launchChromeForCdp } from './browser-chrome.mjs'
import { startFixtureServer } from './browser-fixtures/fixture-server.mjs'
import { callPageFunction, Page } from './browser-page.mjs'
import { NodeIO } from '@gltf-transform/core'
import { motionPoseSamples } from './verify-motion-cues.mjs'
import { openRelease, verifySceneBindings } from './verify-scene-assets.mjs'
import { cosmeticPath } from '../src/scene/tankViewer/appearance.ts'

async function draw(samples) {
  const { renderPreviews } = await import('/scripts/browser-fixtures/attachment-rollout.js')
  return renderPreviews(samples)
}

async function drawMuzzles(files) {
  const { verifyMuzzles } = await import('/scripts/browser-fixtures/authored-muzzle.js')
  return verifyMuzzles(files)
}

async function probe(origin, samples, render) {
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
      const batch = await callPageFunction(chrome.client, sessionId, render, samples.slice(i, i + size))
      results.push(...batch)
      if (results.length % 120 === 0) console.error('已核对 %d / %d 个预览场景', results.length, samples.length)
    }
    assert.deepEqual(page.consoleErrors, [])
    assert.equal(results.length, samples.length)
    if (render !== draw) return results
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
      droppedCurves: results.filter(row => row.droppedCurves?.length)
        .map(({ file, scene, state, droppedCurves }) => ({ file, scene, state, droppedCurves })),
      draws: results.reduce((total, row) => total + row.draws, 0),
      rates: totals('rates', ['expected', 'built', 'hidden', 'submitted', 'nested', 'children', 'invalid']),
      meshes: totals('meshes'), sprites: totals('sprites'),
      missingRates: results.filter(({ rates }) => rates.invalid > 0 || missing(rates)),
      missingLayers: results.filter(row => missing(row.sprites) || missing(row.meshes))
        .map(({ file, scene, state, sprites, meshes }) => ({ file, scene, state, sprites, meshes })),
      pulses: results.flatMap(row => row.pulseReads),
      motionPoses: results.flatMap(row => row.motionPoses ?? []),
      effectCues: results.flatMap(row => row.effectCues ?? []),
      rateBirths: results.flatMap(row => row.rateBirths ?? []),
      gradients: results.flatMap(row => row.gradients ?? []),
      destroyedIdle: results.flatMap(row => row.destroyedIdle ?? []),
      speedPreviews: results.flatMap(row => row.speedPreview ?? []),
      idlePreviews: results.flatMap(row => row.idlePreview ?? []),
      restPreviews: results.flatMap(row => row.restPreview ?? []),
      meshBirths: results.flatMap(row => row.meshBirths ?? []),
      spriteBirths: results.flatMap(row => row.spriteBirths ?? []),
      fades: results.flatMap(row => row.fades ?? []),
      switches: results.flatMap(row => row.switches ?? []),
      branches: results.flatMap(row => row.branches ?? []),
      socketBursts: results.flatMap(row => row.socketBursts ?? []),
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
  return renderLocal(samples, assets, verified, draw)
}

export async function renderLocal(samples, assets, verified, render) {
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
    return await probe(origin, samples, render)
  } finally {
    await server.close()
  }
}

async function muzzleReport(root) {
  const { previous, version } = openRelease(root)
  const index = JSON.parse(previous.verified('gun-effects/index.json'))
  assert(index.schema === 1 && Object.keys(index.vehicles).length)
  const files = [...new Set(Object.values(index.effects).flatMap(row => Object.values(row)))]
  assert(files.length && files.every(file => typeof file === 'string' && file.endsWith('.glb')))
  const assets = new Map(files.map(file => [cosmeticPath('gun-effects', file), 'gun-effects/' + file]))
  for (const path of assets.values()) previous.verified(path)
  const results = await renderLocal(files, assets, previous.verified, drawMuzzles)
  const review = results.some(row => !row.complete || !row.visible)
  return { status: review ? 'review' : 'verified', release: version.release, results }
}

if (import.meta.main && process.argv[2] === '--muzzles') {
  assert(process.argv.length === 4, 'Expected --muzzles <release root>')
  const report = await muzzleReport(process.argv[3])
  console.log(JSON.stringify(report, null, 2))
  if (report.status === 'review') process.exitCode = 2
} else if (import.meta.main) {
  const manifest = process.argv[2]
  assert(manifest, 'Expected an exported camouflage sample.json')
  const { preview } = JSON.parse(readFileSync(manifest))
  assert.equal(preview.model, 'model.glb')
  const preset = { file: preview.model, states: preview.previewStates }
  const states = preset.states ? Object.entries(preset.states) : [[undefined, { scene: 0 }]]
  const model = readFileSync(join(dirname(manifest), preset.file))
  const doc = await new NodeIO().binaryToJSON(model)
  verifySceneBindings(doc.json, states.map(([, row]) => row.scene))
  const samples = states.map(([state, entry]) => ({
    file: preset.file, scene: entry.scene, state, preset,
    motionPoses: motionPoseSamples(doc, doc.json.scenes[entry.scene]),
  }))
  assert(samples.length)
  console.log(JSON.stringify(await renderAttachments(samples, () => model), null, 2))
}
