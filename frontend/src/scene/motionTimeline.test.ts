import * as THREE from 'three'
import { expect, it } from 'vitest'
import { relaySeconds } from './motionClock.js'
import { fragments } from './__tests__/motionEvidence.json'
import { judgePenetration } from './agentData.js'
import { penetrationChance } from './armorInspectorChance.js'
import { installMapMotion, mapMotionFor } from './playback/mapMotion.js'
import { setupAttachmentAnimation } from './tankViewer/cosmeticMotion.js'
import { setupCosmeticVisibility } from './tankViewer/cosmeticVisibility.js'
import { tagArmorPlates } from './viewer/armorPlateModel.js'
import { createJudgmentHits } from './viewer/judgmentHits.js'

function jointScene() {
  const scene = new THREE.Group()
  const joint = new THREE.Group()
  joint.name = 'hull_armor_7'
  joint.position.x = -1
  scene.add(joint)
  return { scene, joint }
}

function translation(duration: number) {
  return new THREE.AnimationClip('motion', duration, [
    new THREE.VectorKeyframeTrack('hull_armor_7.position', [0, duration], [0, 0, 0, 1, 0, 0]),
  ])
}

it('samples battle-relative motion without advancing on pause or switching without the battle anchor', () => {
  const { duration, rate, finish } = fragments[0]
  const { scene, joint } = jointScene()
  joint.userData = { mapMotionJoint: true, mapVisibilityTarget: true }
  scene.userData.mapMotions = [{ clip: 'motion', root: joint.name, startEvent: 'battleStart',
    delay: 0, duration, playbackRate: rate, repeats: 1, rewindOnFinish: true }]
  scene.userData.mapVisibility = [{ node: joint.name, at: finish, before: true, after: false }]
  installMapMotion(scene, { scene, animations: [translation(duration)] })
  const sample = mapMotionFor(scene)!
  sample(90)
  expect([joint.visible, joint.position.x]).toEqual([true, -1])
  for (const step of [1 / 60, 4 / 60, finish]) {
    for (let t = 0; t < finish; t += step) sample(90 + t, t)
    sample(90 + finish - 1e-5, finish - 1e-5)
    expect(joint.visible).toBe(true)
    expect(joint.position.x).toBeCloseTo(1)
    for (const t of [finish, finish, finish + 2]) {
      sample(90 + t, t)
      expect([joint.visible, joint.position.x]).toEqual([false, 0])
    }
    sample(90 + finish / 2, finish / 2)
    expect(joint.visible).toBe(true)
    expect(joint.position.x).toBeCloseTo(0.5)
  }
  sample(0)
  expect([joint.visible, joint.position.x]).toEqual([true, -1])
})

it('isolates shared clips, visual branches and a same-named armor plate across seeks and disposal', async () => {
  const { duration, finish } = fragments[1]
  const clip = translation(duration)
  function preview() {
    const { scene, joint } = jointScene()
    scene.userData.wotbAttachmentMotion = { motion: [{ at: 0, repeats: 1 }] }
    joint.userData.wotbAttachmentVisibility = [[0, true], [finish, false]]
    const visibility = setupCosmeticVisibility(scene)
    const motion = setupAttachmentAnimation(scene, [clip])!
    motion.update(0)
    return { scene, joint, motion, sample(t: number) { motion.update(t); visibility(t) } }
  }
  const a = preview()
  const b = preview()
  const armorModel = new THREE.Group()
  const plate = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
  plate.name = a.joint.name
  armorModel.add(plate)
  const world = new THREE.Group()
  world.add(armorModel, a.scene, b.scene)
  tagArmorPlates(armorModel, () => 85)
  const { collectJudgmentHits } = createJudgmentHits({
    models: { armorModel, tankModel: a.scene },
    hm: { getGunClipPlane: () => null },
    getPlateThickness: () => 85,
  } as unknown as Parameters<typeof createJudgmentHits>[0])
  const ray = new THREE.Raycaster(new THREE.Vector3(0.1, 0.2, 2), new THREE.Vector3(0, 0, -1))
  async function analyze() {
    world.updateMatrixWorld(true)
    const intersections = ray.intersectObject(armorModel)
    const { hits } = collectJudgmentHits(intersections, ray.ray.direction)
    const layers = hits.map(hit => ({
      section: hit.section, plate_id: hit.plateId, thickness: hit.thickness,
      normal: hit.normal.toArray(), point: hit.point.toArray(), part_name: hit.partName,
    }))
    const result = await judgePenetration({
      shell_type: 'ap', penetration: 86, caliber: 90, damage: 400, hits: layers, view_dir: ray.ray.direction.toArray(),
    })
    return { triangle: intersections[0].faceIndex, matrix: plate.matrixWorld.toArray(), layers,
      result, chance: penetrationChance(result.probability_penetration, result.probability_layers) }
  }
  const before = await analyze()
  expect(before.layers).toMatchObject([{ section: 'hull', plate_id: '7', thickness: 85 }])
  expect(before.result.result).toBe('PENETRATION')
  expect(before.chance).toBeGreaterThan(0)
  b.sample(finish / 4)
  for (const t of [finish - 1e-5, finish, finish + 1, 0, finish, finish / 2]) {
    a.sample(t)
    expect(a.joint.visible).toBe(t < finish)
    expect(a.joint.position.x).toBeCloseTo(Math.min(1, t / finish))
    expect(b.joint.position.x).toBeCloseTo(0.25)
    expect(b.joint.visible).toBe(true)
    expect(await analyze()).toEqual(before)
  }
  a.motion.dispose()
  expect(a.joint.position.x).toBe(-1)
  expect(b.joint.position.x).toBeCloseTo(0.25)
  b.motion.dispose()
  plate.geometry.dispose()
  plate.material.dispose()
})

it('maps a non-binary relay period at, before and after a later restart', () => {
  for (const [period, n] of [[.1, 5], [.3, 3], [.7, 7], [18.5, 4]]) {
    const t = period * n
    const step = 2 ** (Math.floor(Math.log2(t)) - 52)
    expect(relaySeconds(t, period)).toBe(period)
    expect(relaySeconds(t - step, period)).toBeGreaterThan(1.9 * period)
    expect(relaySeconds(t + step, period)).toBeGreaterThan(period)
    expect(relaySeconds(t, null)).toBe(t)
  }
})

it('repeats a closed relay without resetting an Added-only branch or a neighbouring model', () => {
  const clip = translation(8)
  function instance(period?: number) {
    const { scene, joint } = jointScene()
    const child = new THREE.Group()
    child.userData.wotbAttachmentVisibility = [[0, false], [1.05, true]]
    joint.add(child)
    joint.userData.wotbAttachmentVisibility = [[0, true], [1.5, false], [18.5, true], [20, false]]
    scene.userData.wotbAttachmentMotion = { motion: [{ at: 0, repeats: -1 }, { at: 18.5, repeats: -1 }] }
    scene.userData.wotbAttachmentRelayPeriod = period
    const visibility = setupCosmeticVisibility(scene)
    const motion = setupAttachmentAnimation(scene, [clip])!
    motion.update(0)
    return { joint, child, motion, show(t: number) { motion.update(t); visibility(t) } }
  }
  const loop = instance(18.5)
  const other = instance()
  expect(loop.motion.partial).toBe(false)
  for (const t of [0, 1.05, 1.5, 18.5, 20, 37 - 2 ** -47, 37, 37.5, 38.5, 74, 74.5, 37, 18.5, 0]) {
    loop.show(t)
    other.show(t)
    const phase = t % 18.5
    expect(loop.joint.visible).toBe(phase < 1.5)
    expect(loop.joint.position.x).toBeCloseTo((phase % 8) / 8)
    expect(loop.child.visible).toBe(t >= 1.05)
    if (t >= 37) {
      expect(other.joint.visible).toBe(false)
      expect(other.joint.position.x).toBeCloseTo(((t - 18.5) % 8) / 8)
    }
  }
  for (const bad of [0, -1, NaN, Infinity, 17]) {
    const view = instance(bad)
    expect(view.motion.partial).toBe(true)
    view.show(37)
    expect(view.joint.visible).toBe(false)
    view.motion.dispose()
  }
  loop.motion.dispose()
  other.motion.dispose()
})
