import { expect, it } from 'vitest'
import * as THREE from 'three'
import { buildJointBursts, jointBirthTicks, validJointBurst } from '../src/scene/playback/jointBursts.ts'
import { applyMapEffects } from '../src/scene/playback/mapEffectClock.ts'
import { isSoftParticleActive } from '../src/scene/particleDepth.ts'
import { disposeObject3D } from '../src/scene/materialDispose.ts'
import { jointLayer } from './browser-fixtures/attachment-joint-burst.js'

function neighbor(n, delta) {
  const v = new Float64Array([n])
  new BigUint64Array(v.buffer)[0] += BigInt(delta)
  return v[0]
}

it('keeps the first step strictly past the start and includes the exact end', () => {
  const p = jointLayer()
  const expected = []
  let carry = 0
  for (let t = 1; t <= 135; t++) {
    if (t / 60 <= Math.fround(.65)) continue
    carry += 50
    if (carry >= 60) { carry -= 60; expected.push(t) }
  }
  expect(jointBirthTicks(p)).toEqual(expected)
  expect([expected.length, expected[0], expected.at(-1)]).toEqual([80, 40, 134])
  for (const [start, end, ticks] of [[.65, .7, [40, 41, 42]], [neighbor(.65, -1), neighbor(.7, -1), [39, 40, 41]]]) {
    expect(jointBirthTicks({ ...p, count: 60, birthWindow: [start, end] })).toEqual(ticks)
  }
})

it('does not silently adapt other clocks, atlas layouts or rotation axes', () => {
  const p = jointLayer()
  expect(validJointBurst(p)).toBe(true)
  for (const patch of [
    { count: 0 }, { count: 61 }, { count: .5 }, { speed: 0 }, { speed: NaN }, { range: 4 },
    { duration: 2.5 }, { birthWindow: [0, 1] }, { birthWindow: [1, 1.01] }, { offset: 0 }, { prewarm: 1 },
    { frames: [[.9, 0, .2, 1, 0, 0, 1, 1]] }, { frames: [[0, 0, 1, 1, 0, 0, 1, .5]] },
    { spinYZ: [1, 2, 3] }, { variationYZ: [0, Infinity] }, { pivot: [0, -2] }, { spin: 0 },
    { direction: [0, 0, 0] }, { basis: [0, 0, 0, 2] }, { size: [0, 1] }, { softDepthSlope: -1 },
  ]) expect(validJointBurst({ ...p, ...patch }), JSON.stringify(patch)).toBe(false)
})

async function build(p, allowed = true, wrap = THREE.ClampToEdgeWrapping) {
  const joint = new THREE.Bone()
  const texture = new THREE.Texture()
  texture.minFilter = THREE.LinearFilter
  texture.wrapS = texture.wrapT = wrap
  joint.userData.wotbJointBursts = { schema: 1, jointUid: 'test', layers: [p] }
  const result = await buildJointBursts(joint, { getDependency: async () => texture }, allowed)
  joint.add(result.group)
  return { joint, ...result }
}

it('keeps a delayed tail and independent signed Y and Z draws under seeks', async () => {
  const p = { ...jointLayer(), spinYZ: [.2, .2], variationYZ: [-.4, -.4] }
  const a = await build(p), b = await build(p)
  const state = (view, time) => {
    applyMapEffects({ sceneSeconds: time, battleSeconds: -1 }, view.materials, undefined, null)
    const { aJointAge, aJointSpin } = view.group.children[0].geometry.attributes
    return [isSoftParticleActive(view.materials[0]), aJointAge.getX(0), ...aJointSpin.array.slice(0, 4)]
  }
  try {
    expect(state(a, neighbor(40 / 60, -1))[0]).toBe(false)
    expect(state(a, 40 / 60)[1]).toBe(0)
    const shot = state(a, .9)
    expect(shot[2]).not.toBe(shot[3])
    expect(state(b, 2.5)[0]).toBe(true)
    expect(state(a, .9)).toEqual(shot)
    expect(state(a, 164 / 60)[0]).toBe(false)
    expect(state(a, .9)).toEqual(shot)
  } finally { disposeObject3D(a.joint); disposeObject3D(b.joint) }
})

it('marks an unbound joint or a repeating sampler partial', async () => {
  for (const result of [await build(jointLayer(), false), await build(jointLayer(), true, THREE.RepeatWrapping)]) {
    expect(result.partial).toBe(true)
    expect(result.group.children).toHaveLength(0)
    disposeObject3D(result.joint)
  }
})
