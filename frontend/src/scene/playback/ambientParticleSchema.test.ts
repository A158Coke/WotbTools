import { describe, expect, it } from 'vitest'
import { particlesEntry } from './ambientParticleSchema.js'

// Minimal row that satisfies every required field in the runtime contract.
const base = {
  shape: 'point',
  position: [0, 0, 0],
  frames: [[0, 0, 1, 1, 0, 0, 1, 1]],
  count: 1,
  life: 1,
  radius: 0,
  innerRadius: 0,
  angleBase: 0,
  angleVariation: 1,
  range: 0,
  speed: 0,
  speedVariation: 0,
  rotation: 0,
  rotationVariation: 0,
  spin: 0,
  alpha: 1,
  duration: 10,
  offset: 0,
  countVariation: 0,
  lifeVariation: 0,
  size: [1, 1],
  sizeVariation: [0, 0],
  blend: 'alpha',
  color: [1, 1, 1],
  alphaOverLife: [[0, 1]],
  sizeOverLife: [[0, 1]],
}

const force = { axes: [[[0, 0]], [[0, 0]], [[0, -1]]], world: true }

describe('map particle schema force/wind contract', () => {
  it('accepts the steady forced rows produced by the map exporter', () => {
    // Sentinel single-particle layers are recycled at 30 s so the bounded
    // force integration stays finite; the schema must allow that window.
    expect(particlesEntry({ ...base, life: 30, simpleForce: force })).toBe(true)
    expect(particlesEntry({ ...base, life: 30.1, simpleForce: force })).toBe(false)
    expect(particlesEntry({ ...base, life: 31, simpleForce: force })).toBe(false)
  })

  it('accepts wind and gravity on steady rows without mapSingleCycle', () => {
    const steady = { ...base, life: 5 }
    expect(particlesEntry({
      ...steady,
      frequencyWinds: [{ window: [0, 5], direction: [0, 0, 1], power: 1, frequency: 2, bias: 1 }],
    })).toBe(true)
    expect(particlesEntry({ ...steady, particleGravity: [[0, 1], [1, 2]] })).toBe(true)
    expect(particlesEntry({ ...steady, particleGravity: [[0, 1]] })).toBe(true)
    expect(particlesEntry({ ...steady, forceCycle: 5 })).toBe(true)
    expect(particlesEntry({ ...steady, forceCycle: 0 })).toBe(false)
    expect(particlesEntry({ ...steady, forceCycle: -1 })).toBe(false)
  })
})