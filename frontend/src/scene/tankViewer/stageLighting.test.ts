import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_STAGE_LIGHT, loadStageLighting, stageEnvironmentRadiance, stageGarageScene } from './stageLighting.js'

const anchor = { translation: [78, 3, -147], rotation: [0, -0.707, 0, 0.707], scale: [1, 1, 1] }
const lighting = {
  version: 1,
  direction: [-0.08, -0.99, -0.1],
  color: [1, 0.875, 0.742],
  intensity: 7,
  shadowRange: 15,
  environmentIntensity: 1.7,
  environmentGamma: 1,
  environmentGroundFactor: 0.6,
}

describe('stage garage lighting', () => {
  it('uses the main garage panorama even when another garage is the catalog default', () => {
    const scene = stageGarageScene({
      default: 'hangar',
      scenes: [
        { id: 'hangar', anchor, lighting: { ...lighting, intensity: 10 } },
        { id: 'hangar_main_2022', anchor, lighting, environmentFile: 'hangar_main_2022/environment.webp' },
      ],
    })
    expect(scene?.id).toBe('hangar_main_2022')
    expect(scene?.lighting.intensity).toBe(7)
    expect(scene?.environmentFile).toBe('hangar_main_2022/environment.webp')
  })

  it('falls back to the first scene that carries a light record', () => {
    const scene = stageGarageScene({
      default: 'missing',
      scenes: [{ id: 'no-light', anchor }, { id: 'hangar', anchor, lighting, environmentFile: 'hangar/environment.webp' }],
    })
    expect(scene?.id).toBe('hangar')
    expect(scene?.lighting.direction).toEqual(lighting.direction)
    expect(scene?.environmentFile).toBeUndefined()
  })

  it('rejects scenes without a usable light record', () => {
    expect(stageGarageScene(null)).toBeNull()
    expect(stageGarageScene({ default: 'x', scenes: [] })).toBeNull()
    expect(stageGarageScene({
      default: 'x',
      scenes: [{ id: 'x', anchor, lighting: { ...lighting, direction: [0, 0, 0] } }],
    })).toBeNull()
    expect(stageGarageScene({
      default: 'x',
      scenes: [{ id: 'x', anchor: { ...anchor, scale: [1, 0, 1] }, lighting }],
    })).toBeNull()
  })

  it('places the real directional shadow camera over the tank after garage alignment', async () => {
    const rig = await loadStageLighting({ id: 'main', anchor, lighting: DEFAULT_STAGE_LIGHT })
    const sun = rig.group.getObjectByName('Garage sunlight') as THREE.DirectionalLight
    const center = sun.target.getWorldPosition(new THREE.Vector3())
    expect(center.length()).toBeLessThan(0.000001)
    expect(sun.castShadow).toBe(true)
    expect(rig.rig.environment).toBeNull()
    rig.dispose()
  })

  it('loads and disposes the main garage panorama with the same mapping and rotation', async () => {
    const file = 'hangar_main_2022/environment.webp'
    const texture = new THREE.Texture()
    const dispose = vi.spyOn(texture, 'dispose')
    const load = vi.fn(async () => texture)
    const scene = await loadStageLighting({ id: 'hangar_main_2022', anchor, lighting: DEFAULT_STAGE_LIGHT, environmentFile: file }, load)
    expect(load).toHaveBeenCalledExactlyOnceWith(file)
    expect(scene.rig.environment).toBe(texture)
    expect(texture.flipY).toBe(false)
    expect(texture.colorSpace).toBe(THREE.SRGBColorSpace)
    expect(texture.mapping).toBe(THREE.EquirectangularReflectionMapping)
    expect(scene.rig.environmentRotation.y).toBeCloseTo(Math.PI / 2)
    scene.dispose()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('keeps the authored sun when the standalone environment file fails', async () => {
    const scene = await loadStageLighting({ id: 'hangar_main_2022', anchor, lighting: DEFAULT_STAGE_LIGHT,
      environmentFile: 'hangar_main_2022/environment.webp' }, async () => { throw new Error('missing texture') })
    expect(scene.rig.environment).toBeNull()
    expect(scene.group.getObjectByName('Garage sunlight')).toBeInstanceOf(THREE.DirectionalLight)
    scene.dispose()
  })

  it('keeps overhead irradiance neutral and attenuates light from below', () => {
    expect(stageEnvironmentRadiance(1, 0.6)).toBe(1)
    expect(stageEnvironmentRadiance(0, 0.6)).toBe(1)
    expect(stageEnvironmentRadiance(-0.5, 0.6)).toBeCloseTo(0.7)
    expect(stageEnvironmentRadiance(-1, 0.6)).toBeCloseTo(0.2)
    expect(stageEnvironmentRadiance(-1, 1)).toBe(1)
  })

  it('keeps the authored default garage as the fallback light', () => {
    expect(DEFAULT_STAGE_LIGHT.intensity).toBe(7)
    expect(DEFAULT_STAGE_LIGHT.color).toEqual([1, 0.875, 0.7419999837875366])
  })
})