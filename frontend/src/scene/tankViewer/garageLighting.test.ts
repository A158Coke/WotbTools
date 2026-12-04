import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { garageExposure, loadGarageLightRig } from './garageLighting.js'

describe('garage light exposure', () => {
  it('normalizes the authored sun intensity to the replay baseline', () => {
    expect(garageExposure(3)).toBeCloseTo(1, 6)
    expect(garageExposure(7)).toBeCloseTo(3 / 7, 6)
    expect(garageExposure(10)).toBeCloseTo(0.3, 6)
  })

  it('clamps and rejects invalid intensities', () => {
    expect(garageExposure(0.5)).toBe(4)
    expect(garageExposure(100)).toBe(0.05)
    expect(() => garageExposure(0)).toThrow()
    expect(() => garageExposure(Number.NaN)).toThrow()
  })
})

describe('garage light rig', () => {
  it('keeps the authored sun and exposes the normalized exposure', async () => {
    const model = new THREE.Object3D()
    const rig = await loadGarageLightRig(model, {
      version: 1,
      direction: [0, -1, 0],
      color: [0.55, 0.54, 0.5],
      intensity: 7,
      shadowRange: 15,
    }, async () => { throw new Error('no texture expected') }, [0, 0, 0],
    new THREE.Matrix4(), false)
    expect(rig?.exposure).toBeCloseTo(3 / 7, 6)
    expect(rig?.environment).toBeNull()
    const sun = model.children.find(child => child.name === 'Garage sunlight') as THREE.DirectionalLight
    expect(sun).toBeInstanceOf(THREE.DirectionalLight)
    expect(sun.intensity).toBe(7)
    expect(sun.color.r).toBeCloseTo(0.55, 6)
    // The propagation direction points from the light position toward the target.
    expect(sun.position.y).toBeGreaterThan(0)
  })

  it('fails closed for malformed records', async () => {
    const model = new THREE.Object3D()
    await expect(loadGarageLightRig(model, {
      version: 1,
      direction: [0, 0, 0],
      color: [1, 1, 1],
      intensity: 1,
      shadowRange: 1,
    }, async () => { throw new Error('no texture expected') }, [0, 0, 0], new THREE.Matrix4(), false))
      .rejects.toThrow('Invalid garage lighting')
  })
})