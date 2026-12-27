import { applyMapEffects, replayMapTime } from './mapEffectClock.js'
import { installMapMotion, mapMotionFor } from './mapMotion.js'
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { makeWindNoiseTexture } from '../particleWindNoise.js'
import { disposeObject3D } from '../materialDispose.js'
import { bucketForceSteps, makeParticleMaterial } from './ambientParticleShaders.js'
import { buildAmbientParticles, buildParticleGeometry, particleCycle, particleInstanceCount } from './ambientParticles.js'
import { setupParticleEffects } from '../tankViewer/cosmeticParticles.js'
import { nestedRateCounts, particlesEntry } from './ambientParticleSchema.js'

type Entry = Parameters<typeof buildParticleGeometry>[0]
const entry = (value: object) => value as Entry

const base = {
  texture: 7, shape: 'disc', position: [-738, -32, 22],
  frames: [[0.1, 0.2, 0.3, 0.4, 0, 0.05, 0.9, 0.85]],
  count: 60, countVariation: 0, life: 0.5, lifeVariation: 1,
  radius: 4, innerRadius: 0, angleBase: 0, angleVariation: 2.6, range: 6.1,
  speed: 0.8, speedVariation: 0.4, size: [1, 1], sizeVariation: [1, 1],
  rotation: 0, rotationVariation: 6.2, spin: -0.14,
  wind: { direction: [1, 0, 1], power: 1, scale: 100, window: 15, step: 1 / 60 },
  blend: 'alpha', color: [0.9, 0.85, 0.8], alpha: 0.6,
  alphaOverLife: [[0, 0], [0.3, 0.4], [1, 0]], sizeOverLife: [[0, 0.5], [0.99, 1.5]],
  duration: 1000, offset: 0,
  lod: { distances: [5, 80, 200, 3.4e38], active: [false, true, true, false] },
}

describe('scene-add particle effects', () => {
  it('loops only explicitly cleared rate curves with no surviving particles', () => {
    const row = entry({ ...base, wind: undefined, clearOnRestart: true, duration: 2, birthWindow: [0, .5],
      constantForces: [{ mode: 1, power: [1, 1, 1], window: [0, 2] }],
      countSegments: { keys: [[0, 60, 0, 0]], hold: [0] },
      countVariationSegments: { keys: [[0, 0, 0, 0]], hold: [0] } })
    expect(particlesEntry(row)).toBe(true)
    const texture = new THREE.Texture()
    const mat = makeParticleMaterial(row, texture, row.duration)
    expect(mat.uniforms.uAuthoredBirths.value).toBe(2)
    expect(mat.uniforms.uMapSingleCycle.value).toBe(1)
    expect(mat.uniforms.uRepeatCount.value).toBe(0)
    mat.uniforms.uFrameRects.value.dispose()
    mat.dispose()
    texture.dispose()
    for (const bad of [{ life: .51 }, { repeatCount: 1 }, { clearOnRestart: undefined },
      { prewarm: 1 }, { wind: base.wind }, { constantForces: [] }, { forceCycle: 2 }]) {
      expect(particlesEntry({ ...row, ...bad })).toBe(false)
    }
  })

  it('samples authored birth speeds, rejects incomplete stacks and preserves legacy opt-in', () => {
    const force = { mode: 1, power: [.2, 1, 1], window: [0, 15] }
    const signed = { keys: [[0, 1, 0, 0], [.5, -1, 0, 0]], hold: [1, 0] }
    const gravity = { mode: 2, power: [0, 0, 0], window: [0, 15], gravitySegments: signed }
    const wind = { window: [0, 15], direction: [.1, .1, .5], power: 0, frequency: 0, bias: 0,
      turbulence: 0, turbulenceFrequency: 2, backward: 15, velocityTurbulence: true,
      turbulenceSegments: { keys: [[0, .16, -4.4, -4.4], [.032, .016, 0, 0], [1, 0, 0, 0]], hold: [0, 0, 0] } }
    const row = entry({ ...base, wind: undefined, orderedWorldForces: 1, frequencyWinds: [wind],
      constantForces: [force, gravity], birthSpeed: [[0, 2], [.25, 1]], speed: 2, speedVariation: 0,
      velocitySegments: signed, repeatCount: 1, birthWindow: [0, .25], duration: 2,
      countSegments: { keys: [[0, 60, 0, 0]], hold: [0] },
      countVariationSegments: { keys: [[0, 0, 0, 0]], hold: [0] } })
    expect(particlesEntry(row)).toBe(true)
    const { geometry } = buildParticleGeometry(row)
    const motion = geometry.getAttribute('aMotion')
    expect(motion.getW(0)).toBeCloseTo(2 - 4 / 60)
    expect(motion.getW(motion.count - 1)).toBeCloseTo(1)
    geometry.dispose()
    const negative = { keys: [[0, .1, -2, 0], [1, 0, 0, 0]], hold: [0, 0] }
    for (const invalid of [
      { orderedWorldForces: undefined }, { orderedWorldForces: true }, { forceCycle: 2 },
      { frequencyWinds: [wind, wind] }, { frequencyWinds: [{ ...wind, turbulenceSegments: negative }] },
      { frequencyWinds: [{ ...wind, frequency: -1 }] }, { constantForces: [gravity, gravity] },
      { constantForces: [{ ...force, window: [0, 1] }] }, { constantForces: [{ ...gravity, mode: 1 }] },
      { constantForces: [{ ...gravity, power: [1, 0, 0] }] }, { simpleForce: {} },
      { birthSpeed: [[.1, 2]] }, { birthSpeed: [[0, 3]] }, { birthSpeed: [[0, 2], [.35, 1]] },
      { velocityOverLife: [[0, 1]] }, { velocitySegments: { keys: [[2, 0, 0, 0]], hold: [0] } },
      { birthWindow: {} }, { duration: 1.5 }, { wind: base.wind },
    ]) expect(particlesEntry({ ...row, ...invalid }), JSON.stringify(invalid)).toBe(false)
    const cycle = { ...row, countSegments: undefined, countVariationSegments: undefined,
      birthSpeed: undefined, repeatCount: undefined, forceCycle: 2,
      layerLoop: { finish: .25, gap: 0, gapVariation: 0, activeVariation: 0 } }
    expect(particlesEntry(cycle)).toBe(true)
    expect(particlesEntry({ ...cycle, birthSpeed: row.birthSpeed })).toBe(false)

    // Percentiles on both sides of the 15% threshold for one fixed column.
    const instances = new Float32Array(8192)
    const first = buildParticleGeometry(row, instances).geometry
    const again = buildParticleGeometry(row, instances).geometry
    const percent = first.getAttribute('aWindPercent')
    expect(percent.array).toEqual(again.getAttribute('aWindPercent').array)
    expect(new Set(percent.array)).toEqual(new Set(Array.from({ length: 100 }, (_, i) => i)))
    const sameColumn = Array.from(percent.array).filter((_, i) => first.getAttribute('aWindColumn').getX(i) === 7)
    expect(sameColumn.some(n => n >= 85)).toBe(true)
    expect(sameColumn.some(n => n < 85)).toBe(true)
    first.dispose()
    again.dispose()
  })

  it('integrates paired rate curves on completed emitter ticks and keeps the burst finite', async () => {
    const end = 0.3499999940395355
    const row = entry({ ...base, birthTint: Array.from({ length: 4 }, () => [[0, 1]]), repeatCount: 1, offset: 7.267, birthWindow: [0, end], count: 70, countVariation: 30,
      countSegments: { keys: [[0, 70, -619.8377075195312, 0], [end, 0, 0, 0]], hold: [0, 0] },
      countVariationSegments: { keys: [[0, 30, -290.0545959472656, -.03429095819592476], [end, 0, 0, 0]], hold: [0, 0] },
    })
    expect(particlesEntry(row)).toBe(true)
    expect(particleInstanceCount(row)).toBe(6)
    expect(particleInstanceCount(row, 4)).toBeGreaterThan(4)
    const scene = new THREE.Group()
    scene.userData.ambientParticles = [row]
    const fx = await buildAmbientParticles({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(fx.builtEntries).toBe(1)
    const mesh = fx.group.children[0] as THREE.Mesh
    const states = mesh.geometry.getAttribute('aState')
    const times = () => Array.from({ length: states.count }, (_, i) => states.getX(i))
    expect(mesh.geometry.getAttribute('aBirthTint').count).toBe(6)
    const expected = [1, 2, 3, 5, 7, 11].map(step => Math.fround(step / 60))
    expect(times()).toEqual(expected)
    const u = fx.materials[0].uniforms
    expect(u.uMapSingleCycle.value).toBe(1)
    expect(u.uRepeatCount.value).toBe(1)
    expect(u.uOffset.value).toBe(row.offset)
    for (const time of [0, 7.3, 11, 7.3]) {
      u.uTime.value = time
      expect(times()).toEqual(expected)
    }
    disposeObject3D(fx.group)
    for (const invalid of [
      { countSegments: undefined }, { countVariationSegments: undefined }, { count: 69 },
      { countSegments: { keys: [[0, 0, 1000, 0], [.3, 0, 0, 0]], hold: [0, 0] } },
      { countVariationSegments: { keys: [[0, -1, 0, 0]], hold: [0] } },
      { prewarm: .1 }, { repeatCount: 2 }, { birthWindow: [.1, end] }, { birthWindow: [0, 100] },
      { count: Infinity }, { countSegments: null }, { countVariationSegments: {} },
    ]) expect(particlesEntry({ ...row, ...invalid })).toBe(false)
  })

  it('keeps wind-layer birth colours deterministic across geometry rebuilds', () => {
    const row = entry({ ...base, wind: undefined, prewarm: 15, forceCycle: base.duration,
      frequencyWinds: [{ window: [0, 15], direction: [0, 0, .3], power: 15, frequency: 5, bias: 1 }],
      birthTint: [[[0, 1]], [[0, .25], [1, 1]], [[0, 0]], [[0, 1]]],
    })
    expect(particlesEntry(row)).toBe(true)
    for (const change of [{ forceCycle: 1 }, { frequencyWinds: [] }, { repeatCount: 2 },
      { birthWindow: [0, .4] }, { birthTint: [] }]) expect(particlesEntry({ ...row, ...change })).toBe(false)
    const layerLoop = { finish: 3, gap: 0, gapVariation: 0, activeVariation: 0 }
    const finite = { ...row, prewarm: 0, birthWindow: [0, 3], layerLoop }
    expect(particlesEntry(finite)).toBe(true)
    expect(particleInstanceCount(entry(finite))).toBe(180)
    for (const change of [{ layerLoop: { ...layerLoop, gap: 2 } }, { countVariation: .2 }, { prewarm: 1 },
      { birthWindow: [0, 2] }, { duration: 4, forceCycle: 4 }]) expect(particlesEntry({ ...finite, ...change })).toBe(false)
    const first = buildParticleGeometry(row).geometry
    const again = buildParticleGeometry(row).geometry
    expect(first.getAttribute('aBirthTint').array).toEqual(again.getAttribute('aBirthTint').array)
    first.dispose()
    again.dispose()
  })

  it('preserves signed emission remainder, clipped end times and held rate segments', () => {
    const rates = (end: number, values: number[]) => entry({ ...base, duration: 1,
      count: 120, repeatCount: 1, birthWindow: [0, end],
      countSegments: { keys: values.map((value, i) => [(i + 1) / 60, value, 0, 0]), hold: values.map(() => 1) },
      countVariationSegments: { keys: [[0, 0, 0, 0]], hold: [0] },
    })
    const gap = rates(3 / 60, [60, 0, 120])
    expect(particleInstanceCount(gap)).toBe(3)
    expect(particleInstanceCount(rates(3 / 60 - 2 ** -57, [60, 0, 120]))).toBe(1)
    // A cubic can cross below zero between nonnegative keys. The negative
    // fraction spent at tick 1 carries over into tick 2.
    const signed = { ...gap, countSegments: {
      keys: [[0, 0, -10800, 1800], [2 / 60, 60, 0, 0]], hold: [0, 0],
    } }
    expect(particlesEntry(signed)).toBe(true)
    expect(particleInstanceCount(entry(signed))).toBe(1)
  })

  it('lets aim rays reach a gun behind inactive and visible effect geometry', async () => {
    const model = new THREE.Group()
    const gun = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial())
    gun.name = 'gun_01'
    model.add(gun)
    const effect = {
      texture: 1, frames: [[0, 0, 1, 1, 0, 0, 1, 1]], blend: 'alpha',
      duration: 10, life: 1, start: 0, end: 4, offset: .5, color: [1, 1, 1],
    }
    model.userData.ambientSprites = [{ ...effect, position: [0, 0, 1], size: [1, 1], alpha: 1, axes: 'camera',
      fps: 0, loopFrames: false, blendFrames: false }]
    model.userData.ambientMeshParticles = [{ ...effect, frames: [[0, 0, 1, 1]], name: 'spark', mesh: 3,
      matrix: new THREE.Matrix4().makeTranslation(0, 0, 2).toArray(), rect: [0, 0, 1, 1],
      rate: 1, single: true, playOnce: false, alphaRamp: [[0, 1, 0, 0]], alphaSteps: 0 }]
    const dependency = async (kind: string) => kind === 'mesh' ? new THREE.Mesh(new THREE.PlaneGeometry()) : new THREE.Texture()
    const effects = await setupParticleEffects(model, { getDependency: dependency } as never)
    expect(effects?.roots).toHaveLength(2)
    const ray = new THREE.Raycaster(new THREE.Vector3(.1, 0, 4), new THREE.Vector3(0, 0, -1))
    for (const t of [0, 1, 8, 1]) {
      effects!.update(t)
      model.updateMatrixWorld(true)
      expect(ray.intersectObject(model).map(hit => hit.object.name)).toEqual(['gun_01'])
    }
    disposeObject3D(model)
  })

  it('samples a rotating source force on the common tick grid and releases its GPU table', async () => {
    const scene = new THREE.Group()
    const force = { world: false, axes: [[[0, 1]], [[0, 2]], [[0, 0]]] }
    const values = Array.from({ length: 67 }, (_, tick) => [tick, 0, 3])
    const socketForces = { frequency: 60, values }
    const row = {
      ...base, shape: 'point', count: 2, life: .1, lifeVariation: 0,
      spawnWindow: [0, 1], duration: 2, simpleForce: force, socketForces, repeatCount: 1,
      socketBirthPoses: [[1, 2, 3, 0, 0, 0, 1], [4, 5, 6, 0, 0, 0, 1]],
    }
    const steady = { ...row, repeatCount: undefined, clearOnRestart: true }
    for (const bad of [{ socketForces: { ...socketForces, values: values.slice(1) } },
      { socketForces: { ...socketForces, frequency: 55 } }, { countVariation: 1 }, { prewarm: .1 },
      { simpleForce: { ...force, world: true } }, { socketBirthPoses: undefined }, { orientation: 2 }]) {
      expect(particlesEntry({ ...row, ...bad })).toBe(false)
    }
    expect(particlesEntry(steady)).toBe(true)
    expect(particlesEntry({ ...steady, duration: 1 })).toBe(false)
    scene.userData.ambientParticles = [row, steady]
    const { group, materials } = await buildAmbientParticles({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(materials).toHaveLength(2)
    const disposals = materials.map(material => {
      const table = material.uniforms.uSocketForces.value as THREE.DataTexture
      expect(material.defines.SOCKET_FORCE).toBe(1)
      expect(material.uniforms.uSocketFrequency.value).toBe(60)
      expect(table.image.width).toBe(67)
      expect(table.image.data?.[4 * 31]).toBe(31)
      return vi.spyOn(table, 'dispose')
    })
    disposeObject3D(group)
    for (const spy of disposals) expect(spy).toHaveBeenCalledOnce()
  })

  it('carries authored pivot and velocity stretch through steady and recurring births', () => {
    const row = { ...base, stretchVelocity: [1, 2], pivot: [.5, -.25] }
    expect(particlesEntry(row)).toBe(true)
    expect(particlesEntry({ ...row, spawnWindow: [0, .1] })).toBe(true)
    expect(particlesEntry({ ...row, pivot: [0, 0, 1] })).toBe(false)
    expect(particlesEntry({ ...row, stretchVelocity: [null, 1] })).toBe(false)
  })

  it('clears short garage bursts on effect restart without treating a long life as a continuous stream', async () => {
    const glow = entry({ ...base, shape: 'point', count: 15, life: 10000, lifeVariation: 0,
      duration: 10000, spawnWindow: [0, .1], clearOnRestart: true, wind: undefined })
    expect(particlesEntry(glow)).toBe(true)
    expect(particleInstanceCount(glow)).toBe(1)
    expect(particlesEntry({ ...glow, spawnWindow: undefined })).toBe(false)
    expect(particlesEntry({ ...glow, clearOnRestart: 1 })).toBe(false)
    const scene = new THREE.Group()
    scene.userData.ambientParticles = [{ ...glow, count: -1 }, glow, { ...glow, orientation: 3, startEvent: 'battleStart' }]
    const parser = { getDependency: async () => new THREE.Texture() }
    const effects = await setupParticleEffects(scene, parser as never, true)
    expect(effects?.partial).toBe(true)
    const meshes = effects!.roots[0].children as THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>[]
    expect(meshes).toHaveLength(3)
    expect(meshes[0].geometry.attributes.aState.getX(0)).toBeCloseTo(1 / 15)
    expect(meshes[0].material.uniforms.uAuthoredBirths.value).toBe(1)
    effects!.update(10)
    effects!.update(15)
    expect(meshes.map(mesh => mesh.material.uniforms.uTime.value)).toEqual([5, -1, -1])
    const table = vi.spyOn(meshes[0].material.uniforms.uFrameRects.value, 'dispose')
    disposeObject3D(scene)
    expect(table).toHaveBeenCalledOnce()
  })

  it('preserves every live fixed birth through rewind while bounding GPU slots across a whole map', async () => {
    const scene = new THREE.Group()
    const row = entry({ ...base, shape: 'point', range: 0, speed: 0, speedVariation: 0, life: 2, lifeVariation: 0,
      count: 3, offset: .25, prewarm: .125, wind: undefined, duration: 1000, mapSingleCycle: true,
      birthWindow: [0, 1000], rotationVariation: 0, spin: 0, sizeVariation: [0, 0], orientation: 6 })
    const full = buildParticleGeometry(row)
    expect(full.instances).toBe(3000)
    scene.userData.ambientParticles = Array.from({ length: 120 }, () => row)
    const texture = new THREE.Texture()
    const { group, materials } = await buildAmbientParticles({ scene, parser: { getDependency: async () => texture } },
      null, { mapParticles: true })
    expect(materials).toHaveLength(240)
    const mesh = group.children[0] as THREE.Mesh<THREE.InstancedBufferGeometry>
    const state = mesh.geometry.getAttribute('aState')
    expect(state.count).toBe(7)
    function live(geometry: THREE.BufferGeometry, t: number) {
      const samples = geometry.getAttribute('aState')
      const result = []
      const elapsed = Math.fround(Math.max(0, Math.fround(Math.fround(t) - .25)) + .125)
      for (let i = 0; i < samples.count; i++) {
        const age = Math.fround(elapsed - samples.getX(i))
        if (age >= 0 && age < samples.getY(i)) result.push(samples.getX(i))
      }
      return result
    }
    for (const t of [0, 1 / 3, 7 / 3, 15.125, 500, 999.9, 1000, 1002, 1003, 600, 42, 0]) {
      for (const edge of [t - .0001, t, t + .0001]) {
        applyMapEffects({ sceneSeconds: edge, battleSeconds: -1 }, materials, undefined, null)
        expect(live(mesh.geometry, edge)).toEqual(live(full.geometry, edge))
      }
    }
    full.geometry.dispose()
    disposeObject3D(group)
  })

  it('keeps the expanded reference for non-map effects, variable births and history-dependent motion', async () => {
    const scene = new THREE.Group()
    const row = { ...base, shape: 'point', range: 0, speedVariation: 0, life: 1, lifeVariation: 0,
      count: 3, wind: undefined, duration: 10, mapSingleCycle: true, birthWindow: [0, 10],
      rotationVariation: 0, spin: 0, sizeVariation: [0, 0] }
    const texture = new THREE.Texture()
    const parser = { getDependency: async () => texture }
    scene.userData.ambientParticles = [row]
    const ordinary = await buildAmbientParticles({ scene, parser })
    expect((ordinary.group.children[0] as THREE.Mesh).geometry.getAttribute('aState').count).toBe(30)
    scene.userData.ambientParticles = [{ ...row, destructibleId: 2 }, { ...row, rotationVariation: 1 },
      { ...row, randomFrameOnStart: true }, { ...row, countVariation: 1 }, { ...row, lifeVariation: 1 },
      { ...row, sizeVariation: [1, 0] }, { ...row, range: 1 }, { ...row, count: 1000 }]
    const expanded = await buildAmbientParticles({ scene, parser }, null, { mapParticles: true })
    expect(expanded.group.children).toHaveLength(7)
    for (const mesh of expanded.group.children) {
      expect((mesh as THREE.Mesh).geometry.getAttribute('aState').count).toBeGreaterThanOrEqual(30)
    }
    const released = new Set<object>()
    disposeObject3D(ordinary.group, released)
    disposeObject3D(expanded.group, released)
  })

  it('uses the parent birth size on the first inner update and samples each later birth independently', () => {
    const scale = { keys: [[0, 0, 1, 1], [1, 1, 0, 0]], hold: [0, 0] }
    const parent = { at: 0, life: .1, position: [1, 2, 3], velocity: [0, 0, 0], size: [3, 4], basis: [0, 0, 0, 1] }
    const burst = { sameTick: true, parents: [parent], forces: [], scale: [scale, scale] }
    const row = entry({ ...base, shape: 'point', position: parent.position, count: 60, size: [2, 3], sizeVariation: [0, 0],
      duration: .1, birthWindow: [0, .1], mapSingleCycle: true, parentBurst: burst })
    expect(particlesEntry(row)).toBe(true)
    const { geometry } = buildParticleGeometry(row)
    const state = geometry.getAttribute('aState')
    expect(state.count).toBe(6)
    for (let i = 0; i < 6; i++) {
      expect(state.getX(i)).toBeCloseTo(i / 60)
      expect(state.getZ(i)).toBeCloseTo(i)
    }
    expect(particlesEntry({ ...row, birthWindow: [.01, .1] })).toBe(false)
    expect(particlesEntry({ ...row, parentBurst: { ...burst, parents: [{ ...parent, velocity: [0, 1, 0] }] } })).toBe(false)
    geometry.dispose()
  })

  it('sizes a short recurring burst by its birth window even with a long particle life', () => {
    const input = entry({ ...base, shape: 'point', count: 22, life: 10000, lifeVariation: 0,
      duration: 10000, spawnWindow: [0, .1], orientation: 4, wind: undefined })
    expect(particleInstanceCount(input)).toBe(2)
    const { geometry, instances } = buildParticleGeometry(input)
    expect(geometry.attributes.aState.getX(0)).toBeCloseTo(1 / 22)
    expect(geometry.attributes.aState.getX(1)).toBeCloseTo(2 / 22)
    expect(particleCycle(input, instances)).toBe(10000)
    geometry.dispose()
  })

  it('emits by distance with a carried fractional remainder and no births at rest', () => {
    const points = [0, .25, .25, .625, 1.25, 2]
    const row = entry({ ...base, shape: 'sphere', radius: 0, mapSingleCycle: true, count: 0, duration: .1,
      life: 1., birthWindow: [0, .1], distanceRate: 2, parentPath: points.map(x => [x, 0, 0]) })
    expect(particleInstanceCount(row)).toBe(4)
    const { geometry } = buildParticleGeometry(row)
    const { aSpawn } = geometry.attributes
    expect(aSpawn.getX(0)).toBeCloseTo(.625)
    expect(aSpawn.getX(1)).toBeCloseTo(1.25)
    expect(aSpawn.getX(2)).toBeCloseTo(1.625)
    expect(aSpawn.getX(3)).toBeCloseTo(2.)
    expect(particleInstanceCount({ ...row, distanceRate: 1e9 }, 100)).toBeGreaterThan(100)
    expect(particleInstanceCount({ ...row, parentPath: points.map(() => [0, 0, 0]) })).toBe(0)
    for (const change of [{ count: 2 }, { distanceRate: -1 }, { parentPath: undefined }, { turbulenceCurve: {} }]) {
      expect(nestedRateCounts({ schema: 1, layers: [{ ...row, ...change }] }).invalid).toBe(1)
    }
    geometry.dispose()
  })

  it('batches free children with different parent lives, forces, sizes and joint rotations', () => {
    const first = { at: .5, position: [0, 0, 0], velocity: [60, 0, 0], life: 2/60, size: [2, 1], basis: [0, 1, 0, 0] }
    const second = { ...first, at: 1, life: .5, size: [1, 1], basis: [0, 0, 0, 1] }
    const row = entry({ ...base, position: [0, 0, 0], shape: 'point', radius: 0, speed: 1, range: 0, wind: undefined,
      sizeVariation: [0, 0], mapSingleCycle: true, birthWindow: [0, 3/60], duration: 2, life: .5, lifeVariation: 0,
      parentBurst: { parents: [first, second], forces: [{ kind: 'grav', window: [0, 3], power: [60, 0, 0] }] } })
    const { geometry, instances } = buildParticleGeometry(row)
    expect(instances).toBe(6)
    const { aSpawn, aState, aMotion } = geometry.attributes
    expect([0, 1, 2, 3, 4, 5].map(i => aSpawn.getX(i))).toEqual([1, 1, 1, 1, 2, 3])
    expect(aSpawn.getZ(4)).toBeCloseTo(-1/60)
    expect(aMotion.getZ(0)).toBe(-1)
    expect(aMotion.getZ(3)).toBe(1)
    expect(aState.getX(0)).toBeCloseTo(.5 + 1/60)
    expect(aState.getX(5)).toBeCloseTo(1.05)
    expect(aState.getZ(0)).toBe(2)
    expect(aState.getZ(3)).toBe(1)
    const counts = (parentBurst: unknown) => nestedRateCounts({ schema: 1, layers: [{ ...row, parentBurst }] })
    expect(counts(row.parentBurst)).toEqual({ expected: 1, invalid: 0 })
    for (const parents of [[], [second, first], [{ ...first, life: Infinity }], [null], Array(129).fill(first)]) {
      expect(counts({ parents, forces: [] })).toEqual({ expected: 0, invalid: 1 })
    }
    geometry.dispose()
  })

  it.each([0, 16, 1.5, null])('keeps a valid sibling but reports invalid nested orientation %s', async orientation => {
    const scene = new THREE.Group()
    const row = { ...base, shape: 'sphere', mapSingleCycle: true, duration: 1,
      birthWindow: [0, 1], parentPath: Array.from({ length: 60 }, () => [0, 0, 0]) }
    const parser = { getDependency: async () => new THREE.Texture() }
    scene.userData.wotbNestedRates = { schema: 1, layers: [{ ...row, orientation: 1 }, { ...row, orientation }] }
    const effect = await setupParticleEffects(scene, parser as never)
    expect(effect?.roots[0].children).toHaveLength(1)
    expect(effect?.partial).toBe(true)
    expect(nestedRateCounts(scene.userData.wotbNestedRates)).toEqual({ expected: 1, invalid: 1 })
    expect(nestedRateCounts({ schema: 1, layers: [{ ...row, orientation: 3 }] })).toEqual({ expected: 2, invalid: 0 })
    disposeObject3D(scene)
  })

  it('freezes a spherical child at the parent birth position, then outlives the parent', async () => {
    const scene = new THREE.Group()
    const child = { ...base, shape: 'sphere', radius: 0, count: 4, speed: 0, speedVariation: 0,
      life: 1, lifeVariation: 0, offset: 2, duration: 1, mapSingleCycle: true, birthWindow: [0, 1],
      parentPath: Array.from({ length: 60 }, (_, i) => [i, 0, -i]) }
    const parser = { getDependency: vi.fn(async () => new THREE.Texture()) }
    scene.userData.wotbNestedRates = { schema: 1, layers: [child] }
    const { group, materials } = await buildAmbientParticles({ scene, parser } as never)
    expect(materials).toHaveLength(1)
    const mesh = group.children[0] as THREE.Mesh
    const spawn = mesh.geometry.getAttribute('aSpawn')
    expect(Array.from(spawn.array)).toEqual([15, 0, -15, 30, 0, -30, 45, 0, -45, 59, 0, -59])
    expect(materials[0].uniforms.uOffset.value).toBe(2)
    expect(materials[0].uniforms.uMapSingleCycle.value).toBe(1)
    expect(materials[0].uniforms.uRepeatCount.value).toBe(0)
    disposeObject3D(group)
    for (const bad of [{ schema: 2, layers: [child] },
      { schema: 1, layers: [{ ...child, parentPath: [[0, 0, 0]] }] },
      { schema: 1, layers: [{ ...child, nestedSource: {} }] }]) {
      scene.userData.wotbNestedRates = bad
      const result = await buildAmbientParticles({ scene, parser } as never)
      expect(result.materials).toHaveLength(0)
    }
    expect(parser.getDependency).toHaveBeenCalledTimes(1)
    const parserArg = parser as never
    scene.userData.ambientParticles = [base]
    const limited = await setupParticleEffects(scene, parserArg)
    expect(limited?.partial).toBe(true)
    expect(limited?.roots[0].children).toHaveLength(1)
    disposeObject3D(scene)
    const fresh = new THREE.Group()
    fresh.userData.wotbNestedRates = { schema: 1, layers: [child] }
    const supported = await setupParticleEffects(fresh, parserArg)
    expect(supported?.partial).toBe(false)
    expect(supported?.roots[0].children).toHaveLength(1)
    disposeObject3D(fresh)
  })
  it('uses the socket position and rotation at each finite birth', async () => {
    const scene = new THREE.Group()
    const half = Math.SQRT1_2
    const moving = { ...base, shape: 'point', count: 2, range: 0, duration: 2, repeatCount: 1,
      life: 0.1, lifeVariation: 0, spawnWindow: [0, 1],
      socketBirthPoses: [[1, 2, 3, 0, 0, 0, 1], [4, 5, 6, 0, half, 0, half]],
      velocityOverLife: [[0, 1], [1, -0.2]],
    }
    scene.userData.ambientParticles = [moving, { ...moving, socketBirthPoses: moving.socketBirthPoses.slice(0, 1) }]
    const { group, materials } = await buildAmbientParticles({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(group.children).toHaveLength(1)
    const geometry = (group.children[0] as THREE.Mesh).geometry
    const spawn = geometry.getAttribute('aSpawn')
    const direction = geometry.getAttribute('aMotion')
    expect(Array.from(spawn.array)).toEqual([1, 2, 3, 4, 5, 6])
    expect([direction.getX(0), direction.getY(0), direction.getZ(0)]).toEqual([0, 0, 1])
    expect(direction.getX(1)).toBeCloseTo(1)
    expect(direction.getZ(1)).toBeCloseTo(0)
    expect(materials[0].uniforms.uVelocityCurve.value[1].y).toBe(-0.2)
  })

  it('shares each moving socket step across variable births and samples the final fraction', () => {
    const poses = [1, 2, 3].map(x => [x, 0, 0, 0, 0, 0, 1])
    const row = { ...base, shape: 'point', count: 120, countVariation: 60, duration: 2, repeatCount: 1,
      birthWindow: [0, 1 / 24], mapSingleCycle: true, socketStepPoses: poses }
    expect(particlesEntry(row)).toBe(true)
    const build = () => {
      const g = buildParticleGeometry(entry(row)).geometry
      const time = g.getAttribute('aState'), spawn = g.getAttribute('aSpawn')
      const pairs = Array.from({ length: time.count }, (_, i) => [time.getX(i), spawn.getX(i)])
      g.dispose()
      return pairs
    }
    const births = build()
    expect(births.length).toBeGreaterThanOrEqual(5)
    expect(births.at(-1)).toEqual([Math.fround(1 / 24), 3])
    for (const [t, x] of births) expect(t).toBe(Math.fround(Math.min(x / 60, 1 / 24)))
    expect(build()).toEqual(births)
    for (const bad of [{ socketStepPoses: poses.slice(1) }, { socketStepPoses: [poses[0], Array(7).fill(0), poses[2]] },
      { singleParticle: true }, { repeatCount: 2 }, { countVariation: 0 }, { mapSingleCycle: undefined },
      { birthWindow: undefined }, { prewarm: 1 }, { socketBirthPoses: poses }]) {
      expect(particlesEntry({ ...row, ...bad })).toBe(false)
    }
  })

  it('repeats steady map force windows on the effect cycle', async () => {
    const steady = entry({ ...base, wind: undefined, countVariation: 0, lifeVariation: 0,
      constantForces: [{ mode: 2, power: [2, 0, 0], window: [0, 5] }] })
    const build = async (row: Entry, mapParticles = true) => {
      const scene = new THREE.Scene()
      scene.userData.ambientParticles = [row]
      return buildAmbientParticles({ scene, parser: { getDependency: async () => new THREE.Texture() } },
        null, { mapParticles })
    }
    const mapped = await build(steady)
    expect(mapped.materials[0].uniforms.uForceCycle.value).toBe(1000)
    expect(mapped.materials[0].vertexShader).toContain('mod(layerTime, uForceCycle)')
    // Attachment particle paths do not opt into the map forcing clock.
    const attachment = await build(steady, false)
    expect(attachment.materials[0].uniforms.uForceCycle.value).toBe(0)
    const explicit = await build(entry({ ...steady, forceCycle: 12 }))
    expect(explicit.materials[0].uniforms.uForceCycle.value).toBe(12)
    const finite = await build(entry({ ...steady, mapSingleCycle: true, birthWindow: [0, 1] }))
    expect(finite.materials[0].uniforms.uForceCycle.value).toBe(0)
  })

  it('uses finite deterministic births for a map burst and keeps the interval until a native restart', () => {
    const burst = entry({ ...base, wind: undefined, mapSingleCycle: true, birthWindow: [0.25, 0.5],
      startEvent: 'battleStart', offset: 12.125, stopAt: 12.25, stretchVelocity: [1, 0.8] })
    const { geometry } = buildParticleGeometry(burst)
    expect(geometry.instanceCount).toBe(15)
    expect(geometry.getAttribute('aState').getX(0)).toBeCloseTo(0.25 + 1 / 60)
    expect(geometry.getAttribute('aState').getX(14)).toBeCloseTo(0.5)
    expect(particleInstanceCount(burst, 14)).toBe(15)
    const varied = entry({ ...burst, countVariation: 100 })
    expect(particleInstanceCount(varied)).toBeGreaterThan(15)
    expect(buildParticleGeometry(varied).geometry.getAttribute('aState').array)
      .toEqual(buildParticleGeometry(varied).geometry.getAttribute('aState').array)
    const material = makeParticleMaterial(burst, new THREE.Texture(), particleCycle(burst, 15))
    expect(material.uniforms.uStopAt.value).toBe(12.25)
    expect(material.uniforms.uMapSingleCycle.value).toBe(1)
    expect(material.uniforms.uRepeatCount.value).toBe(0)
    expect(material.defines.STRETCH_VELOCITY).toBe(1)
  })

  it('integrates authored drag before a velocity-stretched spark quad', () => {
    const spark = entry({ ...base, wind: undefined, count: 200, life: .08, lifeVariation: .05,
      size: [.18, .09], sizeVariation: [.07, .05], mapSingleCycle: true, birthWindow: [0, .1],
      stretchVelocity: [1, 0], constantForces: [{ mode: 1, power: [1, 1, 1], window: [0, 15] }] })
    const { geometry } = buildParticleGeometry(spark)
    const material = makeParticleMaterial(spark, new THREE.Texture(), particleCycle(spark, geometry.instanceCount))
    expect(geometry.instanceCount).toBeGreaterThan(0)
    expect(material.defines.FORCE_COUNT).toBe(1)
    expect(material.defines.STRETCH_VELOCITY).toBe(1)
  })

  it('replenishes a short fixed-life muzzle flash only inside its authored birth window', () => {
    const late = entry({ ...base, wind: undefined, mapSingleCycle: true, singleParticle: true,
      singleReplenish: true, life: .05, lifeVariation: 0, birthWindow: [0, .1] })
    const { geometry } = buildParticleGeometry(late)
    expect(geometry.instanceCount).toBe(2)
    expect(geometry.getAttribute('aState').getX(0)).toBeCloseTo(1 / 60)
    expect(geometry.getAttribute('aState').getX(1)).toBeCloseTo(4 / 60)
  })

  it('leaves unmatched impact layers dormant and generates one simulated particle at the matching event', async () => {
    const scene = new THREE.Group()
    const impact = { ...base, mapSingleCycle: true, singleParticle: true,
      birthWindow: [0, .1], offset: .25, wind: undefined, destructibleId: 8011 }
    scene.userData.ambientParticles = [impact, { ...impact, destructibleId: 8014 }]
    const built = await buildAmbientParticles({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(built.materials).toHaveLength(2)
    const clocks = () => built.materials.map(mat => mat.uniforms.uTime.value)
    expect(clocks()).toEqual([-1, -1])
    installMapMotion(scene, { scene }, new Map([['8014', 13]]), built.materials)
    const sample = (time: number) => applyMapEffects(replayMapTime(time, []), built.materials, mapMotionFor(scene), null)
    sample(13.25)
    expect(clocks()).toEqual([-1, 0.25])
    expect(built.materials.map(mat => mat.uniforms.uOffset.value)).toEqual([0.25, 0.25])
    sample(12)
    expect(clocks()).toEqual([-1, -1])
    installMapMotion(scene, { scene }, new Map(), built.materials)
    sample(14)
    expect(clocks()).toEqual([-1, -1])
    const particle = buildParticleGeometry(entry(impact)).geometry
    expect(particle.instanceCount).toBe(1)
    expect(particle.getAttribute('aState').getX(0)).toBeCloseTo(1 / 60)
  })

  it('carries births across native local-loop restarts and caps them at the complete effect end', () => {
    const loop = entry({ ...base, duration: .2, count: 60, countVariation: 0,
      birthWindow: [0, 2 / 60], layerLoop: { finish: 10 / 60, gap: 2 / 60, gapVariation: 0, activeVariation: 0 } })
    const { geometry } = buildParticleGeometry(loop)
    expect(geometry.instanceCount).toBe(4)
    const state = geometry.getAttribute('aState')
    expect([0, 1, 2, 3].map(index => Math.round(state.getX(index) * 60))).toEqual([1, 2, 6, 7])
    expect(particleInstanceCount(loop, 3)).toBe(4)
    const material = makeParticleMaterial(loop, new THREE.Texture(), particleCycle(loop, 4))
    expect(material.uniforms.uAuthoredBirths.value).toBe(2)
    expect(material.uniforms.uMapSingleCycle.value).toBe(1)
    expect(material.uniforms.uDuration.value).toBe(13 / 60)
    expect(material.uniforms.uBirthEnd.value).toBe(10 / 60)
    const varying = entry({ ...loop, layerLoop: { ...loop.layerLoop, gapVariation: .02 }, countVariation: 15 })
    expect(buildParticleGeometry(varying).geometry.getAttribute('aState').array)
      .toEqual(buildParticleGeometry(varying).geometry.getAttribute('aState').array)
  })

  it('uses a single stable authored-delay draw for all layers of an effect', async () => {
    const scene = new THREE.Group()
    const loop = { ...base, duration: 3, offset: .25, orientation: 2,
      birthWindow: [0, 1], layerLoop: { finish: 3, gap: 0, gapVariation: 0, activeVariation: 0, startJitter: [5, 5] } }
    scene.userData.ambientParticles = [loop, { ...loop, orientation: 4 }]
    const first = await buildAmbientParticles({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    const second = await buildAmbientParticles({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    const offsets = first.materials.map(material => material.uniforms.uOffset.value)
    expect(offsets).toHaveLength(2)
    expect(offsets[0]).toBeGreaterThan(.25)
    expect(offsets[0]).toBeLessThan(5.25)
    expect(offsets[1]).toBe(offsets[0])
    expect(second.materials.map(material => material.uniforms.uOffset.value)).toEqual(offsets)
  })

  it('spawns each inner emitter at its own parent birth and clamps that source at death', () => {
    const row = entry({ ...base, wind: undefined, mapSingleCycle: true, birthWindow: [0, 0.1],
      count: 150, countVariation: 0, basis: undefined,
      nestedSource: { inheritPosition: true, source: {
        shape: 'point', count: 120, life: 0.1, birthWindow: [0, 0.05], size: [2, 3], sizeVariation: [0, 0],
        radius: 0, innerRadius: 0, angleBase: 0, angleVariation: 0, range: 0,
        speed: 2, speedVariation: 0, velocity: [[0, 1]], forces: [],
      } },
    })
    expect(particlesEntry(row)).toBe(true)
    const nested = row.nestedSource!
    const boundary = buildParticleGeometry({ ...row, nestedSource: {
      ...nested, source: { ...nested.source, life: 23 / 60 },
    } })
    expect(boundary.nestedPaths!.samples).toBe(23)
    boundary.geometry.dispose()
    const wind = { kind: 'wind', direction: [0, 0, 1], power: 1, frequency: 1, bias: 1, window: [0, 1] }
    const withSource = (overrides: object) => particlesEntry({
      ...row, nestedSource: { ...nested, source: { ...nested.source, ...overrides } },
    })
    expect(withSource({ forces: [wind, { kind: 'grav', power: [1, 0, 0], window: [0, 1] }] })).toBe(true)
    for (const invalid of [{ count: 2000 }, { life: 0 }, { velocity: [[0, 1], [0, 0]] },
      { forces: [{ ...wind, frequency: 0 }] }, { forces: [null] }, { shape: 'unknown' }]) {
      expect(withSource(invalid)).toBe(false)
    }
    const result = buildParticleGeometry(row)
    expect(result.instances).toBe(90)
    expect(particleInstanceCount(row, 80)).toBe(81)
    const states = result.geometry.getAttribute('aState')
    expect(states.getX(0)).toBeCloseTo(2 / 60)
    expect(states.getX(30)).toBeCloseTo(3 / 60)
    expect(result.geometry.getAttribute('aNestedParent').getX(30)).toBe(2)
    const { data, samples } = result.nestedPaths!
    expect(samples).toBe(6)
    expect(data[2]).toBe(0)
    expect(data[samples * 4 - 2]).toBeCloseTo(2 * 5 / 60)
    const rotatedChild = buildParticleGeometry({ ...row,
      basis: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
      nestedSource: { ...row.nestedSource!, basis: [0, 0, 0, 1] },
    })
    expect(rotatedChild.nestedPaths!.data).toEqual(data)
    const material = makeParticleMaterial(row, new THREE.Texture(), 1, result.nestedPaths)
    expect(material.defines.NESTED_PARTICLES).toBe(1)
    expect(material.uniforms.uNestedInheritPosition.value).toBe(true)
    expect(material.uniforms.uBirthEnd.value).toBeCloseTo(0.15)
    const detached = makeParticleMaterial({ ...row, nestedSource: { ...row.nestedSource!, inheritPosition: false } },
      new THREE.Texture(), 1, result.nestedPaths)
    expect(detached.uniforms.uNestedInheritPosition.value).toBe(false)
    expect(detached.vertexShader).toContain('effectTime - aNestedParent.y : aNestedParent.z')
  })

  it('seeds birth tint and native wind columns reproducibly for a finite spark', () => {
    const burst = entry({ ...base, wind: undefined, mapSingleCycle: true, birthWindow: [0, 0.2],
      frequencyWinds: [{ window: [0, 15], direction: [0, 0, 0.3], power: 15, frequency: 5, bias: 1 }],
      birthTint: [[[0, 1]], [[0, 0.25], [1, 1]], [[0, 0]], [[0, 1]]],
    })
    const first = buildParticleGeometry(burst).geometry
    const second = buildParticleGeometry(burst).geometry
    const columns = first.getAttribute('aWindColumn')
    expect(first.getAttribute('aWindPercent')).toBeUndefined()
    const tint = first.getAttribute('aBirthTint')
    expect(columns.array).toEqual(second.getAttribute('aWindColumn').array)
    expect(tint.array).toEqual(second.getAttribute('aBirthTint').array)
    expect(Array.from(columns.array).every(c => Number.isInteger(c) && c >= 0 && c < 59)).toBe(true)
    expect([tint.getX(0), tint.getZ(0), tint.getW(0)]).toEqual([1, 0, 1])
    expect(tint.getY(0)).toBeGreaterThanOrEqual(0.24)
    const material = makeParticleMaterial(burst, new THREE.Texture(), 1)
    expect(material.defines).toMatchObject({ FREQUENCY_WINDS: 1, BIRTH_TINT: 1 })
    expect(material.uniforms.uWindNoise.value.image).toMatchObject({ width: 59, height: 59 })
  })

  it('accepts an authored turbulence-only wind and keeps its noise axes', () => {
    const burst = entry({ ...base, wind: undefined, mapSingleCycle: true, birthWindow: [0, 0.1],
      life: 0.08, lifeVariation: 0.05,
      frequencyWinds: [{ window: [0, 15], direction: [0, 1, 0], power: 0, frequency: 0, bias: 1,
        turbulence: 1, turbulenceFrequency: 0, backward: 50, velocityTurbulence: false }],
    })
    const { geometry } = buildParticleGeometry(burst)
    const material = makeParticleMaterial(burst, new THREE.Texture(), geometry.instanceCount)
    expect(material.defines.FREQUENCY_WINDS).toBe(1)
    const value = material.uniforms.uFrequencyWindTurbulence.value[0]
    expect([value.x, value.y, value.z, value.w]).toEqual([1, 0, 50, 0])
    expect(material.uniforms.uWindNoise.value.image).toMatchObject({ width: 59, height: 59 })
    expect(material.vertexShader).toContain('float windSeed = fract(sin(')
    expect(material.vertexShader).not.toContain('mod(aWindColumn, 100.0)')
  })

  it('requests only shared and matching map-variant atlases', async () => {
    const scene = new THREE.Group()
    scene.userData.ambientParticles = [
      base, { ...base, texture: 8, mdVariant: 'day' }, { ...base, texture: 9, mdVariant: 'night' },
    ]
    const getDependency = vi.fn(async () => new THREE.Texture())
    const gltf = { scene, parser: { getDependency } }
    const active = await buildAmbientParticles(gltf, 'day')
    expect(active.materials).toHaveLength(2)
    expect(getDependency.mock.calls).toEqual([['texture', 7], ['texture', 8]])
    getDependency.mockClear()
    const unknown = await buildAmbientParticles(gltf, null)
    expect(unknown.materials).toHaveLength(1)
    expect(getDependency).toHaveBeenCalledExactlyOnceWith('texture', 7)
  })

  it('builds analytic instances per layer and loads the atlas once', async () => {
    const scene = new THREE.Group()
    scene.userData.ambientParticles = [base, { ...base, blend: 'additive' }, { ...base, shape: 'ellipse' }]
    const texture = new THREE.Texture()
    const getDependency = vi.fn(async () => texture)
    const loaded = await buildAmbientParticles({ scene, parser: { getDependency } })
    expect(getDependency).toHaveBeenCalledExactlyOnceWith('texture', 7)
    // instances = ceil(count * (life + lifeVariation)); the malformed entry is dropped
    expect(loaded.materials).toHaveLength(2)
    expect(loaded.group.children).toHaveLength(2)
    const mesh = loaded.group.children[0] as THREE.Mesh
    expect(mesh.position.toArray()).toEqual(base.position)
    const geometry = mesh.geometry as THREE.InstancedBufferGeometry
    expect(geometry.instanceCount).toBe(90)
    expect(geometry.getAttribute('aSpawn').count).toBe(90)
    const material = loaded.materials[0]
    expect(material.uniforms.uCycle.value).toBeCloseTo(1.5)
    expect(material.uniforms.uWindGain.value).toEqual([100 / 60, 0, 0, 0])
    expect(material.uniforms.uWindEnd.value).toEqual([15, -1, -1, -1])
    expect(material.uniforms.uLodMask.value.toArray()).toEqual([0, 1, 1, 0])
    expect(loaded.materials[1].blending).toBe(THREE.AdditiveBlending)
  })

  it('isolates oversized emitters and a failed atlas from the rest of the scene', async () => {
    const scene = new THREE.Group()
    const oversized = { ...base, count: Number.MAX_VALUE, texture: 10 }
    scene.userData.ambientParticles = [oversized, { ...base, texture: 8 }, base]
    const getDependency = vi.fn((_kind: string, id: number) => {
      if (id === 8) throw new Error('unavailable texture')
      return Promise.resolve(new THREE.Texture())
    })
    expect(() => buildParticleGeometry(entry(oversized))).toThrow(RangeError)
    const result = await buildAmbientParticles({ scene, parser: { getDependency } })
    expect(getDependency.mock.calls.map(([, id]) => id)).toEqual([8, 7])
    expect(result.group.children).toHaveLength(1)
  })

  it('keeps both authored orientation entries for the velocity-facing muzzle flash', async () => {
    const scene = new THREE.Group()
    scene.userData.ambientParticles = [{ ...base, wind: undefined, orientation: 6,
      mapSingleCycle: true, birthWindow: [0, 0.1], startEvent: 'battleStart', offset: 2.19,
      blend: 'additive', fresnel: [0, 1], stretchVelocity: [1, 2] }]
    const result = await buildAmbientParticles({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(result.group.children).toHaveLength(2)
    expect(result.materials.map(({ uniforms }) => uniforms.uPlaneAxis.value)).toEqual([2, 4])
    for (const material of result.materials) {
      expect(material.defines).toMatchObject({ RATE_FRESNEL: 1, STRETCH_VELOCITY: 1 })
      expect(material.uniforms.uRateFresnel.value.toArray()).toEqual([0, 1])
      expect(material.uniforms.uStretchVelocity.value.toArray()).toEqual([1, 2])
      expect(material.vertexShader).toContain('facing = abs(cross(across, along).z)')
    }
  })

  it('shares a bounded instance budget across emitters and orientation planes', async () => {
    const scene = new THREE.Group()
    const directional = { ...base, count: 4096, life: 1, lifeVariation: 0, orientation: 15 }
    scene.userData.ambientParticles = Array.from({ length: 5 }, () => directional)
    const loaded = await buildAmbientParticles({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(loaded.materials).toHaveLength(16)
  })

  it('keeps spawn placement deterministic and inside the authored disc', () => {
    const { geometry } = buildParticleGeometry(entry(base))
    const spawn = geometry.getAttribute('aSpawn')
    const state = geometry.getAttribute('aState')
    for (let i = 0; i < spawn.count; i++) {
      const r = Math.hypot(spawn.getX(i), spawn.getY(i))
      expect(r).toBeGreaterThanOrEqual(0)
      expect(r).toBeLessThanOrEqual(base.radius + 1e-3)
      expect(spawn.getZ(i)).toBe(0)
      // Spawn phases stride 1/rate through the cycle; first particle starts at 0.
      expect(state.getX(i)).toBeCloseTo(i / base.count, 6)
      expect(state.getY(i)).toBeGreaterThanOrEqual(base.life)
      expect(state.getY(i)).toBeLessThanOrEqual(base.life + base.lifeVariation)
    }
    // Same seed in, same layout out (rewind replays identical frames).
    const again = buildParticleGeometry(entry(base)).geometry.getAttribute('aSpawn')
    expect(again.array).toEqual(spawn.array)
  })

  it('rotates radial velocity and position through the emitter and attachment bases', () => {
    const radians = Math.PI / 2
    const emitter = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -radians)
    const mount = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), radians)
    const { geometry } = buildParticleGeometry(entry({
      ...base, shape: 'ring', angleBase: 0, angleVariation: 0, velocityDirection: 'radial',
      basis: mount.toArray(), emissionBasis: emitter.toArray(),
    }))
    const spawn = geometry.getAttribute('aSpawn')
    const motion = geometry.getAttribute('aMotion')
    expect(spawn.getX(0)).toBeCloseTo(0)
    expect(spawn.getY(0)).toBeCloseTo(-base.radius)
    expect(spawn.getZ(0)).toBeCloseTo(0)
    expect(motion.getY(0)).toBeCloseTo(-1)
    expect(motion.getZ(0)).toBeCloseTo(0)
  })

  it('samples the full sphere for map and attachment emitters', () => {
    const sphere = entry({ ...base, shape: 'sphere', radius: 3, innerRadius: 0, sphereSurface: true,
      emissionBasis: [0, 0, 0, 1] })
    const positions = buildParticleGeometry(sphere).geometry.getAttribute('aSpawn')
    const z = Array.from({ length: positions.count }, (_, i) => positions.getZ(i))
    expect(z[0]).toBeCloseTo(-3)
    expect(z[1]).toBeCloseTo(3 * (2 / 5 - 1))
    expect(Math.min(...z)).toBeLessThan(0)
    expect(Math.max(...z)).toBeGreaterThan(0)
    const world = buildParticleGeometry(entry({ ...base, shape: 'sphere', radius: 3 })).geometry.getAttribute('aSpawn')
    const xy = Array.from({ length: world.count }, (_, i) => [world.getX(i), world.getY(i)])
    for (const axis of [0, 1]) {
      const values = xy.map(point => point[axis])
      expect(Math.min(...values)).toBeLessThan(0)
      expect(Math.max(...values)).toBeGreaterThan(0)
    }
  })

  it('uses the native square-root radius interpolation for volumetric spheres', () => {
    const sphere = entry({ ...base, shape: 'sphere', radius: 4, innerRadius: 1,
      sphereSurface: false, life: 2, lifeVariation: 1 })
    const { geometry } = buildParticleGeometry(sphere)
    const spawn = geometry.getAttribute('aSpawn')
    const state = geometry.getAttribute('aState')
    for (const i of [0, 1, 2, 3]) {
      const random = state.getY(i) - sphere.life
      expect(Math.hypot(spawn.getX(i), spawn.getY(i), spawn.getZ(i)))
        .toBeCloseTo(sphere.innerRadius + (sphere.radius - sphere.innerRadius) * Math.sqrt(random), 5)
    }
  })

  it('retains each frame trim and hides an emitter before the authored offset', () => {
    const material = makeParticleMaterial(entry(base), new THREE.Texture(), 1.5)
    const atlas = material.uniforms.uFrameRects.value.image
    expect(atlas.height).toBe(2)
    Array.from(atlas.data).forEach((value, i) => expect(value).toBeCloseTo(base.frames[0][i]))
    expect(material.fragmentShader).toMatch(/sampleFrame\(vNextFrame\)/)
    expect(material.vertexShader).toMatch(/uTime < uOffset/)
  })

  it('keeps the independent Y size and spin of attachment smoke without postponing the start', () => {
    const smoke = entry({ ...base, size: [1, 2], sizeVariation: [0, 0], prewarm: 5,
      sizeOverLifeY: [[0, 0], [1, 2]], spinOverLife: [[0, 0.375]] })
    const { geometry } = buildParticleGeometry(smoke)
    expect(geometry.getAttribute('aSizeY').getX(0)).toBe(2)
    const material = makeParticleMaterial(smoke, new THREE.Texture(), 1.5)
    expect(material.defines.PARTICLE_SPIN_CURVE).toBe(1)
    expect(material.uniforms.uPrewarm.value).toBe(5)
    expect(material.uniforms.uOffset.value).toBe(0)
    expect(material.uniforms.uSpinCurve.value[0].toArray()).toEqual([0, 0.375])
    // A dedicated Y curve keeps its own keys on uSizeCurveY.
    expect(material.uniforms.uSizeCurveY.value[1].toArray()).toEqual([1, 2])
    expect(material.vertexShader).toMatch(/vec2\(size, sizeY\)/)
    expect(material.vertexShader).not.toMatch(/uBaseSize/)
  })

  it('applies the authored count variation once per 1 s emission window', () => {
    // windows = ceil(life + lifeVariation) = 2; each window draws
    // round(count + countVariation × hash) ∈ [count, count + countVariation].
    const jittered = entry({ ...base, countVariation: 3 })
    const windows = Math.ceil(base.life + base.lifeVariation)
    const instances = particleInstanceCount(jittered)
    expect(instances).toBeGreaterThanOrEqual(windows * jittered.count)
    expect(instances).toBeLessThanOrEqual(windows * (jittered.count + jittered.countVariation))
    // Budget and geometry must agree on the same pool (allocation consistency).
    expect(buildParticleGeometry(jittered).geometry.getAttribute('aSpawn').count).toBe(instances)
    // Deterministic per-window draw: a rebuild produces the identical pool.
    const first = buildParticleGeometry(jittered)
    const second = buildParticleGeometry(jittered)
    expect(second.geometry.getAttribute('aState').array).toEqual(first.geometry.getAttribute('aState').array)
    // Birth phases group inside their own 1 s window and stride 1/window count.
    const state = first.geometry.getAttribute('aState')
    const perWindow: number[] = []
    for (let i = 0; i < instances; i++) {
      const phase = state.getX(i)
      const window = Math.floor(phase)
      expect(phase).toBeGreaterThanOrEqual(window)
      expect(phase).toBeLessThan(window + 1)
      perWindow[window] = (perWindow[window] ?? 0) + 1
    }
    expect(perWindow).toHaveLength(windows)
    for (const count of perWindow) {
      expect(count).toBeGreaterThanOrEqual(jittered.count)
      expect(count).toBeLessThanOrEqual(jittered.count + jittered.countVariation)
    }
    // The pool wraps over the full window span.
    const material = makeParticleMaterial(jittered, new THREE.Texture(), particleCycle(jittered, instances))
    expect(material.uniforms.uCycle.value).toBe(windows)
    // Zero variation keeps the analytic pool and phase stride.
    const steady = entry({ ...base, countVariation: 0 })
    expect(particleInstanceCount(steady)).toBe(90)
    const steadyState = buildParticleGeometry(steady).geometry.getAttribute('aState')
    expect(steadyState.getX(7)).toBeCloseTo(7 / base.count, 6)
  })

  it('keeps authored birth-window budgets, cycle and births at the same fixed rate', () => {
    const fixed = entry({ ...base, birthWindow: [0.25, 2], repeatCount: 2, countVariation: 300 })
    const count = Math.ceil(fixed.count * (fixed.life + fixed.lifeVariation))
    expect(particleInstanceCount(fixed)).toBe(count)
    expect(particleCycle(fixed, count)).toBe(count / fixed.count)
    const state = buildParticleGeometry(fixed).geometry.getAttribute('aState')
    expect(state.count).toBe(count)
    expect(state.getX(0)).toBeCloseTo(0.25 + 1 / fixed.count, 6)
    expect(state.getX(count - 1)).toBeCloseTo(0.25 + count / fixed.count, 6)
  })

  it('stops jittered emission counting as soon as the active instance budget is exceeded', () => {
    const finite = entry({ ...base, count: 4, countVariation: 3, life: 2, lifeVariation: 0 })
    const count = particleInstanceCount(finite)
    expect(particleInstanceCount(finite, count)).toBe(count)
    expect(particleInstanceCount(finite, 4)).toBe(5)
    const huge = entry({ ...finite, life: 1e12 })
    expect(particleInstanceCount(huge, 8)).toBe(9)
    expect(() => buildParticleGeometry(huge)).toThrow('instance budget exceeded')
  })

  it('sizes the Y axis from its own variation once, never through the base width twice', () => {
    const wide = entry({ ...base, size: [2, 3], sizeVariation: [0.5, 0.7] })
    const sizeY = buildParticleGeometry(wide).geometry.getAttribute('aSizeY')
    for (let i = 0; i < sizeY.count; i++) {
      expect(sizeY.getX(i)).toBeGreaterThanOrEqual(wide.size[1])
      expect(sizeY.getX(i)).toBeLessThanOrEqual(wide.size[1] + wide.sizeVariation[1])
    }
    const fixed = entry({ ...base, size: [2, 3], sizeVariation: [0, 0] })
    const fixedY = buildParticleGeometry(fixed).geometry.getAttribute('aSizeY')
    for (let i = 0; i < fixedY.count; i++) expect(fixedY.getX(i)).toBe(3)
    // Without a dedicated Y curve the Y axis follows the X over-life curve.
    const material = makeParticleMaterial(wide, new THREE.Texture(), 1.5)
    expect(material.uniforms.uSizeCurveY.value.map((key: THREE.Vector2) => key.toArray()))
      .toEqual(material.uniforms.uSizeCurve.value.map((key: THREE.Vector2) => key.toArray()))
  })

  it('supports point / rect / sphere emitters, frame animation, color curves and wind stacks', () => {
    const frames = Array.from({ length: 4 }, (_, i) => [i / 4, 0, 0.25, 1, 0, 0, 0.25, 1])
    const rect = entry({
      ...base, shape: 'rect', rectSize: [8, 4, 2],
      frames, frameFPS: 30, loopFrames: false, blendFrames: true, randomFrameOnStart: true,
      colorOverLife: [[[0, 0.2], [1, 1]], [[0, 0.4], [1, 1]], [[0, 0.6], [1, 1]]],
      velocityOverLife: [[0, 0.5], [1, 1.5]],
      winds: [base.wind, { direction: [0, 1, 0], power: 1, scale: 100, window: 8, step: 1 / 60 }],
      spinVariation: 0.2, randomSpinDirection: true,
    })
    const { geometry } = buildParticleGeometry(rect)
    const spawn = geometry.getAttribute('aSpawn')
    for (let i = 0; i < spawn.count; i++) {
      expect(Math.abs(spawn.getX(i))).toBeLessThanOrEqual(4 + 1e-3)
      expect(Math.abs(spawn.getY(i))).toBeLessThanOrEqual(2 + 1e-3)
      expect(Math.abs(spawn.getZ(i))).toBeLessThanOrEqual(1 + 1e-3)
    }
    const frame = geometry.getAttribute('aFrame')
    for (let i = 0; i < frame.count; i++) {
      expect(frame.getX(i)).toBeGreaterThanOrEqual(0)
      expect(frame.getX(i)).toBeLessThanOrEqual(3)
    }
    const material = makeParticleMaterial(rect, new THREE.Texture(), 1.5)
    expect(material.uniforms.uHasFrameAnim.value).toBe(1)
    expect(material.uniforms.uFrameCount.value).toBe(4)
    expect(material.uniforms.uHasBlendFrames.value).toBe(1)
    expect(material.uniforms.uHasColorCurve.value).toBe(1)
    expect(material.uniforms.uWindCount.value).toBe(2)
    expect(material.uniforms.uWindGain.value).toEqual([100 / 60, 100 / 60, 0, 0])

    const sphere = entry({ ...base, shape: 'sphere', radius: 3, innerRadius: 1, sphereSurface: true })
    const sphereSpawn = buildParticleGeometry(sphere).geometry.getAttribute('aSpawn')
    for (let i = 0; i < sphereSpawn.count; i++) {
      expect(Math.hypot(sphereSpawn.getX(i), sphereSpawn.getY(i), sphereSpawn.getZ(i))).toBeCloseTo(3, 4)
    }
    const point = entry({ ...base, shape: 'point' })
    const pointSpawn = buildParticleGeometry(point).geometry.getAttribute('aSpawn')
    for (let i = 0; i < pointSpawn.count; i++) {
      expect([pointSpawn.getX(i), pointSpawn.getY(i), pointSpawn.getZ(i)]).toEqual([0, 0, 0])
    }
  })

  it('accepts ring shapes without wind and rejects malformed payloads', () => {
    const ring = { ...base, shape: 'ring', wind: null, basis: [0, 0, 0.1564, 0.9877] }
    const { geometry } = buildParticleGeometry(entry(ring))
    const spawn = geometry.getAttribute('aSpawn')
    for (let i = 0; i < spawn.count; i++) {
      expect(Math.hypot(spawn.getX(i), spawn.getY(i))).toBeCloseTo(base.radius, 3)
    }
    const material = makeParticleMaterial(entry(ring), new THREE.Texture(), 1.5)
    expect(material.uniforms.uWindGain.value).toEqual([0, 0, 0, 0])
    const rejected = [
      { ...base, lifeVariation: -1 },
      { ...base, alphaOverLife: [[0.2, 0.5], [0.1, 0.6]] },
      { ...base, alphaOverLife: [[0, 1.4], [1, 0]] },
      { ...base, wind: { direction: [1, 0, 1], power: -1, scale: 100, window: 15, step: 1 / 60 } },
      { ...base, frames: [[0.1, 0.2, 0.3, 0.4]] },
    ]
    expect(rejected.map((entry) => (entry as typeof base).shape)).toHaveLength(5)
    const scene = new THREE.Group()
    scene.userData.ambientParticles = rejected
    const loaded = buildAmbientParticles({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    return expect(loaded.then(l => l.materials)).resolves.toHaveLength(0)
  })

  it('buckets FORCE_STEPS into fixed tiers and collapses non-force emitters to 0', () => {
    expect(bucketForceSteps(0)).toBe(0)
    expect(bucketForceSteps(12)).toBe(32)
    expect(bucketForceSteps(64)).toBe(64)
    expect(bucketForceSteps(100)).toBe(128)
    expect(bucketForceSteps(200)).toBe(256)
    expect(bucketForceSteps(350)).toBe(360)
    expect(bucketForceSteps(500)).toBe(512)
    const plain = makeParticleMaterial(entry(base), new THREE.Texture(), 1.5)
    expect(plain.defines.FORCE_STEPS).toBe(0)
    expect(plain.uniforms.uForceSteps.value).toBe(0)
    const f1 = makeParticleMaterial(entry({ ...base, life: 0.25, lifeVariation: 0,
      constantForces: [{ mode: 1, power: [1, 1, 1], window: [0, 5] }] }), new THREE.Texture(), 1)
    const f2 = makeParticleMaterial(entry({ ...base, life: 0.5, lifeVariation: 0,
      constantForces: [{ mode: 1, power: [1, 1, 1], window: [0, 5] }] }), new THREE.Texture(), 1)
    expect(f1.defines.FORCE_STEPS).toBe(32)
    expect(f2.defines.FORCE_STEPS).toBe(32)
    expect(f1.uniforms.uForceSteps.value).toBe(15)
    expect(f2.uniforms.uForceSteps.value).toBe(30)
    expect(f1.vertexShader).toContain('if (step >= uForceSteps) break;')
  })

  it('gives each built geometry independent quad BufferAttributes so disposing one preserves others', () => {
    const a = buildParticleGeometry(entry(base)).geometry
    const b = buildParticleGeometry(entry(base)).geometry
    expect(a.getAttribute('position')).not.toBe(b.getAttribute('position'))
    expect(a.getAttribute('uv')).not.toBe(b.getAttribute('uv'))
    expect(a.index).not.toBe(b.index)
    expect(a.getAttribute('position').array).toBe(b.getAttribute('position').array)
    a.dispose()
    expect(b.getAttribute('uv').count).toBe(4)
    b.dispose()
  })

  it('registers fetched textures, supports stale cancellation, and disposes built data textures on failure', async () => {
    const scene = new THREE.Group()
    const wind = makeWindNoiseTexture()
    const disposeWind = vi.spyOn(wind, 'dispose')
    scene.userData.ambientParticles = [{ ...base, wind: undefined, frequencyWinds: [
      { window: [0, 15], direction: [0, 0, .3], power: 15, frequency: 5, bias: 1 },
    ] }, { ...base, texture: 8 }]
    const tex7 = new THREE.Texture()
    const tex8 = new THREE.Texture()
    const dispose7 = vi.spyOn(tex7, 'dispose')
    let release8!: (t: THREE.Texture) => void
    const pending8 = new Promise<THREE.Texture>(resolve => { release8 = resolve })
    const getDependency = vi.fn((_k: string, id: number) => id === 7 ? Promise.resolve(tex7) : pending8)
    let cancelled = false
    const onProgress = vi.fn(() => { cancelled = true })
    const task = buildAmbientParticles({ scene, parser: { getDependency } }, null, { stale: () => cancelled, onProgress })
    await Promise.resolve()
    // Both unique textures are prefetched concurrently before awaiting the pending second texture.
    expect(getDependency.mock.calls).toEqual([['texture', 7], ['texture', 8]])
    release8(tex8)
    const built = await task
    expect(onProgress).toHaveBeenCalledTimes(1)
    expect(built.materials).toHaveLength(0)
    expect(built.group.children).toHaveLength(0)
    // Cancelling a partially built layer may drop its frame table, but
    // neither the root-owned atlas nor the renderer-owned wind table.
    expect(dispose7).not.toHaveBeenCalled()
    expect(disposeWind).not.toHaveBeenCalled()
    disposeObject3D(scene)
    expect(dispose7).toHaveBeenCalledTimes(1)
    expect(disposeWind).not.toHaveBeenCalled()
    disposeWind.mockRestore()
  })
})

it('samples signed rotation variation independently from the birth multiplier and preserves legacy draws', async () => {
  const { hash } = await import('./attachmentParticleBirths.js')
  const jitter = 35 * Math.PI / 180
  const row = entry({ ...base, count: 10, life: 1, lifeVariation: 0, wind: undefined,
    spawnWindow: [0, 0.4], repeatCount: 1, rotationVariation: 0, rotationVariationJitter: jitter })
  expect(particlesEntry(row)).toBe(true)
  for (const invalid of [-1, '35', null, NaN, Infinity, Number.MAX_VALUE]) {
    expect(particlesEntry({ ...row, rotationVariationJitter: invalid })).toBe(false)
  }
  function rotations(p: Entry) {
    const { geometry } = buildParticleGeometry(p)
    const state = geometry.getAttribute('aState')
    const values = Array.from({ length: state.count }, (_, i) => state.getW(i))
    geometry.dispose()
    return values
  }
  const expected = [0, 1, 2, 3].map(i => Math.fround((2 * hash(i + 0.125) - 1) * jitter * hash(i)))
  expect(rotations(row)).toEqual(expected)
  expect(rotations({ ...row })).toEqual(expected)
  const legacy = { ...row, rotation: 0.2, rotationVariation: -0.3, rotationVariationJitter: undefined }
  expect(rotations(legacy)).toEqual([0, 1, 2, 3].map(i => Math.fround(0.2 - 0.3 * hash(i))))
  expect(rotations({ ...legacy, rotationVariationJitter: jitter })).toEqual([0, 1, 2, 3]
    .map(i => Math.fround(0.2 + (-0.3 + (2 * hash(i + 0.125) - 1) * jitter) * hash(i))))
})
