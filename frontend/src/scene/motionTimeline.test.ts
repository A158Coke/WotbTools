import * as THREE from 'three'
import { expect, it } from 'vitest'
import { relayCycle } from './motionClock.js'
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
    expect(relayCycle(t, 0, period)).toBe(n)
    expect(relayCycle(t - step, 0, period)).toBe(n - 1)
    expect(relayCycle(t + step, 0, period)).toBe(n)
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

it('selects delayed relay events in the host clock at both adjacent doubles and on rewind', () => {
  for (const [period, delay, origin] of [[18.5, .1, 0], [.3, .01, 0], [.7, .15, 16.5], [18.5, .1, 123.25]]) {
    const { scene, joint } = jointScene()
    const clip = translation(100)
    const again = period + delay
    scene.userData.wotbAttachmentRelayPeriod = period
    scene.userData.wotbAttachmentMotion = { motion: [{ at: delay, repeats: -1 }, { at: again, repeats: -1 }] }
    joint.userData.wotbAttachmentVisibility = [[0, false], [delay, true], [period, false], [again, true]]
    const motion = setupAttachmentAnimation(scene, [clip])!
    const show = setupCosmeticVisibility(scene)
    motion.update(origin)
    const checks = []
    for (const n of [4, 8, 2, 1, 0, 4]) {
      const deadline = origin + (n * period + delay)
      const bits = new Float64Array([deadline])
      const raw = new BigUint64Array(bits.buffer)
      const exact = raw[0]
      for (const step of [-1n, 0n, 1n, 0n, -1n]) {
        raw[0] = exact + step
        const t = bits[0]
        motion.update(t)
        show(t, origin)
        checks.push([joint.visible, Math.abs(joint.position.x) < 1e-9])
      }
    }
    expect(checks).toEqual(Array.from({ length: 6 }, () => [
      [false, false], [true, true], [true, true], [true, true], [false, false],
    ]).flat())
    motion.dispose()
  }
})
