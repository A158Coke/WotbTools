import * as THREE from 'three'
import { judgePenetration } from '../../src/scene/agentData.ts'
import { penetrationChance } from '../../src/scene/armorInspectorChance.ts'
import { sampleHeSplash } from '../../src/scene/heSplash.ts'
import { updatePackMatrices } from '../../src/scene/armorCollisionPack.ts'
import { createAppearanceScene } from '../../src/scene/tankViewer/appearanceScene.ts'
import { createTurretRig } from '../../src/scene/viewer/turretRig.ts'
import { createModelLifecycle } from '../../src/scene/viewer/modelLifecycle.ts'
import { createJudgmentHits } from '../../src/scene/viewer/judgmentHits.ts'
import { createHeatmapRicochet } from '../../src/scene/viewer/heatmapRicochet.ts'
import { applyArmorConfigVisible, plateThickness, useFaceNormals } from '../../src/scene/viewer/armorPlateModel.ts'
import { armorComparisonChoices } from '../../src/scene/viewer/armorComparisonModel.ts'
import {
  createArmorThicknessScene, disposeArmorComparisonModels, loadArmorComparisonModels,
} from '../../src/scene/viewer/armorComparisonLayer.ts'

const renderer = new THREE.WebGLRenderer()
const camera = new THREE.PerspectiveCamera(42, 1, .05, 100)
renderer.setSize(192, 192)
camera.position.set(5, 4, 9)
camera.lookAt(0, 1, 0)

function check(value, label) {
  if (!value) throw new Error(label)
}

async function source(base, tankId) {
  const tank = await (await fetch(base + '/tank/' + tankId + '.json')).json()
  check(tank.tank_id === tankId, 'Tank metadata mismatch')
  const root = base + '/glb/' + tankId
  return { tank, collision: root + '/collision.glb', chassis: root + '/model.glb' }
}

function configure(tank, template, cfg) {
  const scene = new THREE.Scene()
  const tankModel = template.chassis.clone(true), armorModel = template.collision.clone(true)
  const models = { tankModel, armorModel }
  const update = () => scene.updateMatrixWorld(true)
  const rig = createTurretRig({
    getTankModel: () => tankModel, getArmorModel: () => armorModel, getTankData: () => tank, getConfig: () => cfg,
    getCollisionMode: () => false, updateCollisionWorldMatrices: update,
  })
  const getPlateThickness = (section, plate) => plateThickness(tank, cfg, section, plate)
  const ml = createModelLifecycle({ rig, getTankData: () => tank, getCurrentConfig: () => cfg, getPlateThickness })
  Object.assign(ml.models, models)
  ml.applyModelTransforms(tankModel)
  ml.tagArmorPlates(armorModel)
  // The comparison and configuration instances retain their own face normals.
  armorModel.traverse(mesh => {
    if (!mesh.isMesh) return
    mesh.geometry = mesh.geometry.clone()
    if (mesh.userData.armorSection === 'deco') mesh.visible = false
  })
  useFaceNormals(armorModel)
  ml.tagModuleMeshes(tankModel)
  scene.add(armorModel, tankModel, new THREE.HemisphereLight(0xffffff, 0x888888, 2))
  ml.syncTransforms()
  rig.applyConfigVisible(tankModel, cfg)
  applyArmorConfigVisible(armorModel, cfg, rig.collectArmorPrefixes(), tank.tank_id)
  rig.collectTurretGunNodes()
  rig.collectArmorNodes()
  const judge = createJudgmentHits({ models, getPlateThickness, hm: { getGunClipPlane: () => null } })
  const heatmap = createHeatmapRicochet({
    models, getModuleMeshes: ml.getModuleMeshes, getActiveGunNumber: () => cfg.gun_node, getCurrentConfig: () => cfg,
  }, {})
  const appearance = createAppearanceScene({
    getScene: () => scene, getTank: () => tankModel, getTankId: () => tank.tank_id,
    paintAllowed: () => true, garageAllowed: () => false, disposeDetachedModel: ml.disposeDetachedModel,
  })
  armorModel.visible = false
  return {
    rig, judge, heatmap, models, scene, appearance,
    dispose() {
      appearance.dispose()
      armorModel.traverse(node => { if (node.isMesh) node.geometry.dispose() })
      scene.clear()
    },
  }
}

function rayBundle(pack) {
  updatePackMatrices(pack)
  const box = new THREE.Box3(new THREE.Vector3(...pack.worldMin), new THREE.Vector3(...pack.worldMax))
  const center = box.getCenter(new THREE.Vector3())
  const span = box.getSize(new THREE.Vector3())
  const offsets = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [.5, .1, 1], [.1, 1, .1]]
  return offsets.flatMap(offset => [-.15, .1].map(y => {
    const point = center.clone().add(new THREE.Vector3(0, span.y * y, 0))
    const direction = new THREE.Vector3(...offset).normalize()
    return new THREE.Raycaster(point.addScaledVector(direction, -span.length()), direction)
  }))
}

async function measure(view) {
  view.scene.updateMatrixWorld(true)
  const { pack, grid } = view.heatmap.buildSplashGeometry()
  check(pack.ok && grid.ok, 'Collision grid ' + (pack.reason ?? grid.reason))
  const rays = []
  let splash
  for (const ray of rayBundle(pack)) {
    const triangles = view.judge.intersectArmorDoubleSidedSpaced([view.models.armorModel], ray)
    const { hits } = view.judge.collectJudgmentHits(triangles, ray.ray.direction)
    if (!hits.length) continue
    const layers = hits.map(hit => ({
      section: hit.section, plate_id: hit.plateId, thickness: hit.thickness, normal: hit.normal.toArray(),
      point: hit.point.toArray(), part_name: hit.partName,
    }))
    // Controlled shells are the same across all presentation choices.
    const ap = await judgePenetration({
      shell_type: 'ap', penetration: 200, caliber: 100, damage: 320,
      hits: layers, view_dir: ray.ray.direction.toArray(),
    })
    const chance = penetrationChance(ap.probability_penetration, ap.probability_layers)
    const faces = triangles.map(hit => [hit.object.name, hit.faceIndex])
    rays.push({ faces, layers, result: ap.result, effective: ap.total_effective, chance, ricochet: ap.ricochet })
    if (splash === undefined) {
      const he = sampleHeSplash(pack, hits[0].point, {
        normal: hits[0].normal, damage: 400, explosionRadius: 3, grid,
      })
      check(he && Number.isFinite(he.avg), 'HE splash')
      splash = [he.min, he.max, he.avg, he.samples, he.sampleStats]
    }
  }
  check(rays.length > 0 && rays.every(row => Number.isFinite(row.effective) && Number.isFinite(row.chance)), 'Armor hit')
  return { rays, splash, poses: Array.from(pack.matsData), triangles: pack.triTotal }
}

function comparison(sources, templates, choice) {
  const sides = templates.map((model, i) => createArmorThicknessScene(sources[i], model, choice, i))
  check(sides.every(layer => layer.plates.length && !layer.bounds.isEmpty()), 'Version comparison missing geometry')
  const signature = () => sides.map(layer => layer.plates.map(p =>
    [p.userData.armorKey, p.userData.armorThickness, ...p.matrix.elements]))
  const snapshot = JSON.stringify(signature())
  return {
    verify() { check(snapshot === JSON.stringify(signature()), 'Shared comparison state changed') },
    dispose() { sides.forEach(layer => layer.dispose()) },
  }
}

async function exerciseConfig(sample, sources, templates, cfg, result) {
  const { tankId, attachment, paint } = sample
  const [from, to] = sources.map(s => s.tank)
  const view = configure(to, templates[1], cfg)
  const match = armorComparisonChoices(from, to, {}).find(row => row.configs[1] === cfg)
  const pair = match ? comparison(sources, templates, match) : null
  try {
    const poses = [[0, 0], [31, -4]]
    const references = []
    for (const pose of poses) {
      view.rig.updateTurretGun(...pose)
      const data = await measure(view)
      references.push(JSON.stringify(data))
      result.rays += data.rays.length
      result.ricochets += data.rays.filter(row => row.ricochet).length
      result.he++
    }
    const request = { tankId, garage: null, paint, attachment, paintState: 'shoot', attachmentState: 'shoot' }
    const status = await view.appearance.select(request)
    check(!Object.values(status).includes('error'), 'Failed visual layer')
    const base = view.models.tankModel
    let pass = 0
    for (const time of [0, .25, 6.5, .25]) {
      const i = pass++ % poses.length
      view.rig.updateTurretGun(...poses[i])
      view.appearance.show(time)
      if (paint) check(view.appearance.getVisualModel() !== base, 'Paint did not replace the visible model')
      renderConfig(view)
      check(JSON.stringify(await measure(view)) === references[i], 'Appearance changed armor ' + cfg.id + ' @ ' + time)
      pair?.verify()
      result.checks++
    }
    if (pair) result.comparisons++
    result.configs++
    result.partial += Number(Object.keys(status).length > 0)
  } finally {
    pair?.dispose()
    view.dispose()
  }
}

export async function exerciseArmor(sample) {
  if (sample === -1) {
    const memory = { ...renderer.info.memory }
    renderer.dispose()
    renderer.forceContextLoss()
    return memory
  }
  const { tankId, attachment, paint, hasPrior } = sample
  check(hasPrior, 'Comparison requires a published prior model')
  const sources = await Promise.all(['/prior', '/pack'].map(prefix => source(prefix, tankId)))
  const templates = await loadArmorComparisonModels(sources, new AbortController().signal)
  const result = { tankId, paint: paint?.key, attachment: attachment?.key, configs: 0, comparisons: 0,
    rays: 0, ricochets: 0, he: 0, checks: 0, partial: 0 }
  try {
    for (const cfg of sources[1].tank.configs) await exerciseConfig(sample, sources, templates, cfg, result)
    check(result.configs > 0, 'No current configurations')
    return result
  } finally {
    disposeArmorComparisonModels(templates)
    renderer.renderLists.dispose()
  }
}

export { source, configure, comparison, measure }

export function renderConfig(view, center) {
  const eye = center ? camera.clone() : camera
  if (center) eye.position.add(center)
  view.appearance.renderScene(renderer, eye)
  const error = renderer.getContext().getError()
  check(!error, 'WebGL error in armor draw ' + error)
  check(renderer.info.render.calls, 'No armor draw near ' + eye.position.toArray())
}
