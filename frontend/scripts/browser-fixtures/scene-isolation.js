import { parseAgentShotsFromBytes } from '../../src/api/agent-facets/shots.ts'
import { resolveExactMountedConfig } from '../../src/scene/reloadBar.ts'
import { installTimeScrubHandler } from '../../src/scene/viewer/shotReplayScrub.ts'
import { mirrorShotData } from '../../src/scene/viewer/viewerMath.ts'
import { armorComparisonChoices } from '../../src/scene/viewer/armorComparisonModel.ts'
import { disposeArmorComparisonModels, loadArmorComparisonModels } from '../../src/scene/viewer/armorComparisonLayer.ts'
import { exercise, pausedReplay } from './scene-playback.js'
import { comparison, configure, exerciseArmor, measure, renderConfig, source } from './scene-armor.js'

function check(value, label) {
  if (!value) throw new Error(label)
}

// The target must have a recorded pose and an unambiguous module configuration.
// The appearance is an explicit preview, never inferred from the replay.
function selectShot(shots, actors, cases) {
  for (const sample of cases.filter(item => item.hasPrior && item.attachment && item.paint)) {
    for (const shot of shots) {
      const target = actors.get(shot.target_eid), shooter = actors.get(shot.shooter_eid)
      if (target?.def.tank_id !== sample.tankId || !target.glb || !shooter?.glb
        || !(shot.target_render_timeline?.length > 1 && shot.shooter_render_timeline?.length > 1)) continue
      const gun = resolveExactMountedConfig(shooter.def, shooter.tankData)
      if (gun && resolveExactMountedConfig(target.def, target.tankData)) return { sample, shot, target, shooter, gun }
    }
  }
  throw new Error('No exact shot with both recorded tank poses and an appearance')
}

function freezeScene(scene) {
  function state() {
    const nodes = []
    scene.updateMatrixWorld(true)
    scene.traverse(node => {
      const uniforms = node.material?.uniforms
      nodes.push([node.uuid, node.visible, node.material?.opacity, uniforms?.uTime?.value, ...node.matrixWorld.elements])
    })
    return JSON.stringify(nodes)
  }
  const saved = state()
  return () => check(saved === state(), 'Shared scene poses or material time changed')
}

// The slider rounds to milliseconds. Interpolate the original, unmirrored
// replay data at that timestamp without using the viewer interpolator.
function sourcePosition(frames, t, origin) {
  const right = frames.find(frame => frame.dt >= t) ?? frames.at(-1)
  const left = frames.findLast(frame => frame.dt <= t) ?? frames[0]
  const w = right.dt > left.dt ? (t - left.dt) / (right.dt - left.dt) : 0
  return left.pos.map((v, i) => ((1 - w) * v + w * right.pos[i] - origin[i]) * (i ? 1 : -1))
}

function scrubShot(view, selected) {
  const { shot, shooter, gun } = selected
  const s = structuredClone(shot)
  mirrorShotData(s)
  s.shooter_config_idx = shooter.tankData.configs.indexOf(gun)
  const before = JSON.stringify(s)
  const slider = document.createElement('input')
  slider.id = 'time-scrub'
  slider.type = 'range'
  slider.min = '-20000'
  slider.max = '20000'
  document.body.append(slider)
  const [cx, cy, cz] = s.target_pos
  let active = true
  const refresh = installTimeScrubHandler({
    s, cx, cy, cz, tPos: s.target_pos, ...view.models, rig: view.rig, currentShot: () => active,
  })
  const { tankModel, armorModel } = view.models
  const frames = shot.target_render_timeline
  check(frames.length >= 2 && refresh, 'Shot needs recorded endpoints')
  const move = t => {
    slider.value = String(Math.round(t * 1000))
    slider.dispatchEvent(new Event('input'))
  }
  try {
    // A real input arrives before the shooter's model, then the late model
    // must pick up that input without advancing any other clock.
    move(frames.at(-1).dt)
    window.__shooterData = shooter.tankData
    const model = window.__shooterModel = shooter.glb.clone(true)
    model.matrixAutoUpdate = true
    view.scene.add(model)
    refresh()
    const position = sourcePosition(shot.shooter_render_timeline, Number(slider.value) / 1000, shot.target_pos)
    check(model.position.toArray().every((v, i) => Math.abs(v - position[i]) < 1e-5), 'Late shooter pose')
    const first = freezeScene(view.scene)
    move(frames[0].dt - .1)
    check(!tankModel.visible && !armorModel.visible, 'Target visible outside recorded range')
    for (const frame of frames) {
      move(frame.dt)
      const delta = sourcePosition(frames, Number(slider.value) / 1000, shot.target_pos)
      check(tankModel.visible && armorModel.visible && tankModel.position.toArray().every((v, i) => Math.abs(v - delta[i]) < 1e-5),
        'Target keyframe differs from source at ' + frame.dt + ' expected ' + delta + ' got ' + tankModel.position.toArray())
      check(armorModel.position.equals(tankModel.position) && armorModel.quaternion.equals(tankModel.quaternion),
        'Collision and appearance separated while scrubbing')
    }
    first()
    active = false
    move(frames[0].dt)
    refresh()
    first()
    check(JSON.stringify(s) === before, 'Shot timeline mutated')
    renderConfig(view, tankModel.position)
    return frames.length
  } finally {
    slider.remove()
    delete window.__shooterModel
    delete window.__shooterData
  }
}

async function concurrentViews(selected, replay, sources, templates) {
  const { sample, target, shot } = selected
  const [from, to] = sources.map(item => item.tank)
  const cfg = resolveExactMountedConfig(target.def, to)
  const match = armorComparisonChoices(from, to, {}).find(row => row.configs[1] === cfg)
  check(match, 'Missing matching old and new configuration')
  const preview = configure(to, templates[1], cfg)
  const local = configure(to, templates[1], cfg)
  const pair = comparison(sources, templates, match)
  try {
    const status = await preview.appearance.select({ tankId: to.tank_id, attachment: sample.attachment,
      paint: sample.paint, paintState: 'shoot', attachmentState: 'shoot', garage: null })
    check(!Object.values(status).includes('error'), 'Concurrent appearance failed')
    preview.appearance.show(.25)
    renderConfig(preview)
    const armor = JSON.stringify(await measure(preview))
    const unchanged = freezeScene(preview.scene)
    const frames = scrubShot(local, selected)
    unchanged()
    pair.verify()
    replay.verify()
    const frozenShot = freezeScene(local.scene)
    preview.appearance.show(6.5)
    renderConfig(preview)
    frozenShot()
    await replay.move()
    frozenShot()
    pair.verify()
    check(armor === JSON.stringify(await measure(preview)), 'Local shot changed preview armor')
    return { tankId: sample.tankId, config: cfg.id, shot: shot.index, frames, status }
  } finally {
    pair.dispose()
    local.dispose()
    preview.dispose()
  }
}

export async function exerciseIsolation(input) {
  if (input === -1) return { replay: await exercise(-1), armor: await exerciseArmor(-1) }
  const { index, cases } = input
  const report = await exercise(index)
  const bytes = await (await fetch('/example/' + index)).arrayBuffer()
  const { shots } = await parseAgentShotsFromBytes(new Uint8Array(bytes))
  if (!shots.length) return { ...report, isolation: { shots: 0 } }
  const replay = pausedReplay()
  const selected = selectShot(shots, replay.actors, cases)
  const sources = await Promise.all(['/prior', '/pack'].map(prefix => source(prefix, selected.sample.tankId)))
  const templates = await loadArmorComparisonModels(sources, new AbortController().signal)
  try {
    const isolation = await concurrentViews(selected, replay, sources, templates)
    return { ...report, isolation }
  } finally {
    disposeArmorComparisonModels(templates)
  }
}
