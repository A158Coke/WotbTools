import { describe, expect, it } from 'vitest'
import { buildParticleGeometry, type AmbientParticles } from './ambientParticles.js'
import { mapBurstBirths } from './attachmentParticleBirths.js'
import { particlesEntry } from './ambientParticleSchema.js'

function socket(): AmbientParticles {
  const half = Math.SQRT1_2
  return {
    texture: 0, shape: 'point', position: [0, 0, 0], frames: [[0, 0, 1, 1, 0, 0, 1, 1]],
    count: 121, countVariation: 0, life: .5, lifeVariation: .125, duration: 1, offset: 2,
    angleBase: 0, angleVariation: 0, radius: 0, innerRadius: 0, range: 0, speed: 2, speedVariation: 0,
    size: [1, 1], sizeVariation: [0, 0], rotation: 0, rotationVariation: 0, spin: 0,
    blend: 'alpha', alpha: 1, color: [1, 1, 1], alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
    orderedWorldForces: 1, mapSingleCycle: true, repeatCount: 1, birthWindow: [0, .04],
    frequencyWinds: [{ window: [0, 1], direction: [0, 1, 0], power: 0, frequency: 0, bias: 0,
      turbulence: .5, turbulenceFrequency: 25, velocityTurbulence: true, backward: 15 }],
    socketStepPoses: [[1, 0, 0, 0, 0, 0, 1], [2, 0, 0, 0, half, 0, half], [3, 0, 0, 0, 1, 0, 0]],
  }
}

describe('ordered wind bursts on moving sockets', () => {
  it('detaches all births at their source tick, excluding the fractional tail', () => {
    const first = socket(), next = socket()
    next.offset++
    next.socketStepPoses![0][0] = 12
    next.constantForces = [{ mode: 1, power: [1, 1, 1], window: [0, 2] }]
    for (const row of [first, next, first]) {
      expect(particlesEntry(row)).toBe(true)
      const { geometry, instances } = buildParticleGeometry(row)
      expect(instances).toBe(4)
      const values = (name: string, component: number) => Array.from({ length: instances },
        (_, i) => geometry.getAttribute(name).getComponent(i, component))
      const head = row === first ? 1 : 12
      expect(values('aSpawn', 0)).toEqual([head, head, 2, 2])
      expect(values('aState', 0)).toEqual([1 / 60, 1 / 60, 2 / 60, 2 / 60].map(Math.fround))
      expect(values('aMotion', 0)[2]).toBeCloseTo(1)
      expect(values('aMotion', 2)[0]).toBeCloseTo(1)
      geometry.dispose()
    }
  })

  it('does not round a nearly complete particle up to the preceding pose', () => {
    const row = { ...socket(), count: 60 - 1e-9, birthWindow: [0, 2 / 60] as [number, number], socketStepPoses: socket().socketStepPoses!.slice(0, 2) }
    expect(particlesEntry(row)).toBe(true)
    const { geometry, instances } = buildParticleGeometry(row)
    expect(instances).toBe(1)
    expect(geometry.getAttribute('aSpawn').getX(0)).toBe(2)
    geometry.dispose()
  })

  it('compares the final tick in seconds even if end * 60 rounds down', () => {
    const row = socket()
    row.count = 60
    row.duration = 3
    row.frequencyWinds![0].window = [0, 3]
    row.socketStepPoses = Array.from({ length: 123 }, (_, i) => [i, 0, 0, 0, 0, 0, 1])
    for (const end of [2.05, 2.05 - 2 ** -51]) {
      row.birthWindow = [0, end]
      expect(particlesEntry(row)).toBe(true)
      const { geometry, instances } = buildParticleGeometry(row)
      expect(instances).toBe(end === 2.05 ? 123 : 122)
      expect(geometry.getAttribute('aSpawn').getX(instances - 1)).toBe(instances - 1)
      geometry.dispose()
    }
  })

  it('rejects missing, mixed, stale and unbounded clocks', () => {
    const row = socket(), w = row.frequencyWinds![0]
    const invalid = [
      { orderedWorldForces: undefined }, { frequencyWinds: [] }, { socketStepPoses: undefined },
      { socketStepPoses: row.socketStepPoses!.slice(1) }, { birthWindow: [.01, .05] },
      { birthWindow: [0, .01] }, { repeatCount: 2 }, { mapSingleCycle: undefined },
      { forceCycle: 1 }, { prewarm: .5 }, { clearOnRestart: true }, { layerLoop: {} },
      { countVariation: 1 }, { birthWindow: [0, 1 / 24] }, { count: 23 }, { count: 200000 }, { duration: .6 },
      { birthSpeed: [[0, 2]] }, { socketBirthPoses: row.socketStepPoses },
      { countSegments: {} }, { frequencyWinds: [{ ...w, window: [0, .5] }] },
      { frequencyWinds: [w, w] }, { frequencyWinds: [{ ...w, velocityTurbulence: false }] },
      { frequencyWinds: [{ ...w, turbulence: 0 }] },
    ]
    for (const change of invalid) expect(particlesEntry({ ...row, ...change }), JSON.stringify(change)).toBe(false)
  })

  it.each([[10, .1, 1], [10, .2, 2], [10, .3, 3], [40, .5, 20]])('keeps %i/s births on the same ticks with and without a socket', (count, end, total) => {
    const row = socket()
    row.count = count
    row.birthWindow = [0, end]
    row.duration = 2
    row.frequencyWinds![0].window = [0, 2]
    row.socketStepPoses = Array.from({ length: end * 60 }, () => [0, 0, 0, 0, 0, 0, 1])
    const still: AmbientParticles = { ...row, mapSingleCycle: undefined, socketStepPoses: undefined,
      countSegments: { keys: [[0, count, 0, 0]], hold: [0] },
      countVariationSegments: { keys: [[0, 0, 0, 0]], hold: [0] } }
    expect(particlesEntry(still) && particlesEntry(row)).toBe(true)
    const births = mapBurstBirths(row, total)
    expect(births).toHaveLength(total)
    expect(births!.at(-1)).toBe(end)
    expect(mapBurstBirths(still, total)).toEqual(births)
    expect(mapBurstBirths(still, total - 1)).toBeNull()
    const constantForces = [{ mode: 1, power: [1, 1, 1] as [number, number, number], window: [0, 2] as [number, number] }]
    const mixed = { ...still, constantForces }
    expect(particlesEntry(mixed)).toBe(true)
    expect(mapBurstBirths(mixed, total)).toEqual(births)
    const movingMixed = { ...row, constantForces }
    expect(particlesEntry(movingMixed)).toBe(true)
    expect(mapBurstBirths(movingMixed, total)).toEqual(births)
    const { geometry } = buildParticleGeometry(mixed)
    expect(geometry.instanceCount).toBe(total)
    expect(geometry.getAttribute('aState').getX(total - 1)).toBe(Math.fround(end))
    geometry.dispose()
  })

  it('binds stationary stretches to the full effect period without allocating every birth', () => {
    const row: AmbientParticles = { ...socket(), duration: 10000, offset: 0, count: 2, life: 2.5, lifeVariation: .6,
      birthWindow: [0, 10000], clearOnRestart: true, stretchVelocity: [1, 0], speed: .0001,
      orderedWorldForces: undefined, frequencyWinds: undefined, socketStepPoses: undefined,
      mapSingleCycle: undefined, repeatCount: undefined }
    expect(particlesEntry(row)).toBe(true)
    const { geometry, instances } = buildParticleGeometry(row)
    expect(instances).toBe(7)
    expect(geometry.getAttribute('aState').getX(0)).toBe(.5)
    geometry.dispose()
    for (const bad of [{ stretchVelocity: undefined }, { countVariation: 1 }, { prewarm: 1 },
      { repeatCount: 1 }, { birthWindow: [0, 1] }, { count: 9000 }, { mapSingleCycle: true }]) {
      expect(particlesEntry({ ...row, ...bad })).toBe(false)
    }
  })

  it('also accepts a single velocity gust on an explicit one-shot curve, never on a steady loop', () => {
    const row = { ...socket(), socketStepPoses: undefined, mapSingleCycle: undefined,
      countSegments: { keys: [[0, 121, 0, 0]], hold: [0] },
      countVariationSegments: { keys: [[0, 0, 0, 0]], hold: [0] } }
    expect(particlesEntry(row)).toBe(true)
    expect(particlesEntry({ ...row, repeatCount: undefined, forceCycle: 1, countSegments: undefined,
      countVariationSegments: undefined, layerLoop: { finish: .04, gap: 0, gapVariation: 0, activeVariation: 0 } })).toBe(false)
  })
})
