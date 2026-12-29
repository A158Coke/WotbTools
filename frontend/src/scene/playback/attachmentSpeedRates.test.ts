import * as THREE from 'three'
import { expect, it } from 'vitest'
import { speedWindows, type SpeedHistory } from './attachmentSpeedRates.js'
import { buildAmbientParticles, buildParticleGeometry } from './ambientParticles.js'
import { applyMapEffects } from './mapEffectClock.js'
import { disposeObject3D } from '../materialDispose.js'
import { setupParticleEffects } from '../tankViewer/cosmeticParticles.js'

const row = {
  shape: 'rect', position: [0, 0, 0], rectSize: [.2, .1, .6], texture: 0,
  frames: [[0, 0, 1, 1, 0, 0, 1, 1], [0, 0, 1, 1, 0, 0, 1, 1]], randomFrameOnStart: true,
  orientation: 15, count: 10, countVariation: 0, life: .1, lifeVariation: .1, duration: 1000, offset: 0,
  angleBase: 0, angleVariation: 0, radius: 0, innerRadius: 0, range: 0, speed: 0, speedVariation: 0,
  size: [1, 1], sizeVariation: [.1, .2], rotation: 0, rotationVariation: 6.28, spin: 0,
  blend: 'additive', alpha: 1, color: [1, 1, 1], alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
  birthWindow: [0, 1000], clearOnRestart: true,
  speedModifier: { keys: [[0, 0, 4 / 3, 4 / 3], [.75, 1, 0, 0]], hold: [0, 0] },
  countSegments: { keys: [[0, 10, 0, 0]], hold: [0] },
  countVariationSegments: { keys: [[0, 0, 0, 0]], hold: [0] },
}
const manifest = { schema: 1, layers: [row] }

function scene() {
  const root = new THREE.Group()
  root.userData.wotbSpeedRates = structuredClone(manifest)
  return { scene: root, parser: { getDependency: async () => new THREE.Texture() } }
}

it('requires actual inputs and refuses malformed, mixed and oversized schedules', async () => {
  const invalid: (SpeedHistory | undefined)[] = [undefined, [], [[1, 0]], [[0, Infinity]], [[0, 1], [0, 2]]]
  for (const history of invalid) {
    expect(speedWindows(manifest, history).size).toBe(0)
  }
  for (const bad of [
    { birthWindow: [-1, 1] }, { birthWindow: [1, 1001] }, { duration: 2000 }, { count: 61 },
    { count: 9 }, { speed: 1 }, { orientation: undefined }, { orientation: 16 }, { offset: 1 }, { clearOnRestart: false }, { prewarm: 1 },
    { repeatCount: 1 }, { frequencyWinds: [] }, { parentPath: [] }, { speedModifier: undefined },
    { speedModifier: { keys: [[0, 0, 1, 1], [.75, 1, 0, 0]], hold: [0, 0] } },
    { speedModifier: { ...row.speedModifier, hold: [1, 0] } }, { countSegments: {} },
    { birthWindow: [.1, .5], countSegments: { keys: [[0, 10, 0, 0], [.3, 5, 0, 0]], hold: [0, 0] } },
  ]) expect(speedWindows({ schema: 1, layers: [{ ...row, ...bad }] }, [[0, 20]]).size, JSON.stringify(bad)).toBe(0)
  expect(speedWindows({ schema: 1, layers: Array(17).fill(row) }, [[0, 10]]).size).toBe(0)
  const missing = await setupParticleEffects(scene().scene, scene().parser as never)
  expect(missing?.partial).toBe(true)
  expect(missing?.roots).toHaveLength(0)
})

it('never instantiates a speed envelope on a child or moving bone', async () => {
  const { scene: root, parser } = scene()
  const child = new THREE.Bone()
  child.userData.wotbSpeedRates = structuredClone(manifest)
  root.add(child)
  const fx = await setupParticleEffects(root, parser as never, false, 50)
  expect(fx?.partial).toBe(true)
  expect(fx?.roots.length).toBe(1)
  expect(child.children).toHaveLength(0)
  fx?.restart()
  disposeObject3D(root)
})

it('samples past writes at the authored tick and never backfills from the target speed', async () => {
  const input: [number, number][] = [[0, 0], [.5, -37.5], [.6, 0], [1, 18.75]]
  const fx = await buildAmbientParticles(scene(), null, { speedHistory: input })
  input[0][1] = 100
  expect(fx.materials.length).toBe(4)
  const geometry = (fx.group.children[0] as THREE.Mesh<THREE.InstancedBufferGeometry>).geometry
  const times = (t: number) => {
    applyMapEffects({ sceneSeconds: t, battleSeconds: -1 }, fx.materials, undefined, null)
    return Array.from({ length: geometry.instanceCount }, (_, i) => geometry.getAttribute('aState').getX(i))
  }
  expect(times(.55)).toEqual([])
  expect(times(35 / 60)).toEqual([Math.fround(35 / 60)])
  expect(times(1.18)).toHaveLength(1)
  expect(times(71 / 60)).toEqual([35 / 60, 71 / 60].map(Math.fround))
  expect(times(.25)).toEqual([])
  expect(times(71 / 60)).toEqual([35 / 60, 71 / 60].map(Math.fround))
  disposeObject3D(fx.group)
})

it.each([[25, .15], [1, 3.75], [-25, .15]])('does not drop the exact final birth at %i km/h', (kmh, end) => {
  const input = { ...row, birthWindow: [0, end] }
  const [[entry, plan]] = speedWindows({ schema: 1, layers: [input] }, [[0, kmh], [1 / 60, kmh], [2 / 60, kmh]])
  const built = buildParticleGeometry(entry, plan.initial)
  const sample = plan.bind(built.geometry, built.refill)
  sample(end - 1e-12)
  expect(built.geometry.instanceCount).toBe(0)
  sample(end)
  expect(built.geometry.instanceCount).toBe(1)
  expect(built.geometry.getAttribute('aState').getX(0)).toBe(Math.fround(end))
  sample(1000 + end)
  expect(built.geometry.instanceCount).toBe(1)
  sample(end - 1e-12)
  expect(built.geometry.instanceCount).toBe(0)
  built.geometry.dispose()
})

it('retains every active ordinal across long seeks, exact resets and shared orientations', async () => {
  const fx = await buildAmbientParticles(scene(), null, { speedHistory: [[0, 50]] })
  const geo = (fx.group.children[0] as THREE.Mesh<THREE.InstancedBufferGeometry>).geometry
  const state = geo.getAttribute('aState')
  expect(state.count).toBeLessThan(20)
  function sample(seconds: number) {
    applyMapEffects({ sceneSeconds: seconds, battleSeconds: -1 }, fx.materials, undefined, null)
    const times = fx.materials.map(m => m.uniforms.uTime.value)
    expect(new Set(times).size).toBe(1)
    const snapshots = Object.values(geo.attributes).map(a => [...a.array].slice(0, a.itemSize * geo.instanceCount))
    return { times, snapshots }
  }
  const before = sample(1000)
  expect(state.getX(geo.instanceCount - 1)).toBe(1000)
  expect(sample(1000.09999).snapshots.flat()).toEqual([])
  sample(1000.1)
  expect(geo.instanceCount).toBe(1)
  expect(state.getX(0)).toBe(Math.fround(.1))
  const mid = sample(7.5)
  const [entry] = speedWindows(manifest, [[0, 50]]).keys()
  const all = buildParticleGeometry(entry, Float32Array.from({ length: 75 }, (_, i) => (i + 1) / 10))
  for (const [key, attr] of Object.entries(geo.attributes)) {
    if (attr instanceof THREE.InstancedBufferAttribute) {
      expect([...attr.array]).toEqual([...all.geometry.getAttribute(key).array].slice(-attr.array.length))
    }
  }
  sample(.25)
  expect(sample(1000)).toEqual(before)
  expect(sample(7.5)).toEqual(mid)
  all.geometry.dispose()
  disposeObject3D(fx.group)
})

it('uses one component clock across non-grid layer windows, with independent remainders', () => {
  const late = { ...row, birthWindow: [7.263, 1000], count: 60, countSegments: { keys: [[0, 60, 0, 0]], hold: [0] } }
  const [[entry, plan]] = speedWindows({ schema: 1, layers: [late] }, [[0, -50]])
  const built = buildParticleGeometry(entry, plan.initial)
  const sample = plan.bind(built.geometry, built.refill)
  sample(7.263)
  expect(built.geometry.instanceCount).toBe(0)
  sample(436 / 60)
  expect(built.geometry.instanceCount).toBe(1)
  expect(built.geometry.getAttribute('aState').getX(0)).toBe(Math.fround(436 / 60))
  built.geometry.dispose()
})

function adjacent(x: number, delta: bigint) {
  const value = new Float64Array([x])
  const bits = new BigUint64Array(value.buffer)
  bits[0] += delta
  return value[0]
}

it('keeps the exact cross-speed remainder on either side of the last tick', () => {
  for (const end of [1, 1.5]) for (const delta of [-1n, 0n, 1n]) {
    const history: SpeedHistory = [[0, 10], [56 / 60, adjacent(25, delta)]]
    const [[entry, plan]] = speedWindows({ schema: 1, layers: [{ ...row, birthWindow: [0, end] }] }, history)
    const built = buildParticleGeometry(entry, plan.initial)
    const sample = plan.bind(built.geometry, built.refill)
    const births = (t: number) => {
      sample(t)
      return Array.from({ length: built.geometry.instanceCount }, (_, i) =>
        Math.round(built.geometry.getAttribute('aState').getX(i) * 60))
    }
    const expected = delta < 0n ? [23, 45] : [23, 45, 60]
    expect(births(adjacent(1, -1n))).toEqual([23, 45])
    expect(births(1)).toEqual(expected)
    expect(births(61 / 60)).toEqual(delta < 0n && end > 1 ? [23, 45, 61] : expected)
    expect(births(1)).toEqual(expected)
    expect(births(.25)).toEqual([])
    expect(births(1)).toEqual(expected)
    // On restart the last written speed persists, the fractional balance does not.
    expect(births(1000.1)).toEqual([])
    expect(births(1)).toEqual(expected)
    built.geometry.dispose()
  }
})

it('keeps the same credit across modifier segments, stops and saturated reverse speeds', () => {
  const slope = .5 / .75
  const speedModifier = { keys: [[0, 0, 2, 2], [.25, .5, slope, slope], [1, 1, 0, 0]], hold: [0, 0, 0] }
  // At 10, 25 and >=50 km/h, the exact gains are 6/15, 10/15 and 15/15.
  const inputs = [[10, 6], [25, 10], [0, 0], [-100, 15], [-25, 10], [-10, 6]]
  const history: [number, number][] = [[0, 0]]
  const expected: number[] = []
  let credit = 0
  for (let i = 1; i <= 600; i++) {
    const [kmh, gain] = inputs[i % inputs.length]
    history.push([i / 60, kmh])
    credit += gain
    if (credit >= 90) {
      expected.push(i)
      credit -= 90
    }
  }
  const [[entry, plan]] = speedWindows({ schema: 1, layers: [{ ...row, speedModifier }] }, history)
  const built = buildParticleGeometry(entry, plan.initial)
  const sample = plan.bind(built.geometry, built.refill)
  const state = built.geometry.getAttribute('aState')
  for (const tick of [600, 99, 455, 1, 599, 600]) {
    sample(tick / 60)
    const actual = Array.from({ length: built.geometry.instanceCount }, (_, i) => Math.round(state.getX(i) * 60))
    expect(actual).toEqual(expected.filter(t => t <= tick).slice(-state.count))
  }
  built.geometry.dispose()
})

it('does not round the modifier stop to km/h before testing a boundary', () => {
  const input = {
    ...row, count: 60, countSegments: { keys: [[0, 60, 0, 0]], hold: [0] },
    speedModifier: { keys: [[0, 0, 5, 5], [.2, 1, 0, 0]], hold: [0, 0] },
  }
  // The stored binary64 value of .2 times 50 exceeds 10 by 5 / 2**53.
  // Rounding that product first treats a 4 + 6 sum as a full birth.
  for (const delta of [-1n, 0n, 1n]) {
    const [[entry, plan]] = speedWindows({ schema: 1, layers: [input] }, [[0, 4], [2 / 60, adjacent(6, delta)]])
    const built = buildParticleGeometry(entry, plan.initial)
    const sample = plan.bind(built.geometry, built.refill)
    sample(2 / 60)
    expect(built.geometry.instanceCount).toBe(delta > 0n ? 1 : 0)
    sample(3 / 60)
    expect(built.geometry.instanceCount).toBe(1)
    sample(2 / 60)
    expect(built.geometry.instanceCount).toBe(delta > 0n ? 1 : 0)
    built.geometry.dispose()
  }
})
