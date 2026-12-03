import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { buildAmbientSprites } from './ambientSprites.js'

const sprite = {
  texture: 7, frames: [[0.1, 0.2, 0.3, 0.4, 0, 0, 1, 1]],
  position: [-738, -32, 22], size: [20, 11], axes: 'x',
  duration: 100, life: 2, start: 0, end: 100, fps: 15, loopFrames: true, blendFrames: true,
  blend: 'additive', color: [1, 0.8, 0.5], alpha: 0.4,
  lod: { distances: [50, 100, 200, 3.4e38], active: [false, true, true, true] },
}

it('only adds ambient layers for the active map variant', async () => {
  const scene = new THREE.Group()
  scene.userData.ambientSprites = [
    sprite, { ...sprite, mdVariant: 'md1', texture: 8 }, { ...sprite, mdVariant: 'md2', texture: 9 },
  ]
  const parser = { getDependency: vi.fn(async (_type: string, _index: number) => new THREE.Texture()) }
  expect((await buildAmbientSprites({ scene, parser }, 'md1')).materials).toHaveLength(2)
  expect(parser.getDependency.mock.calls.map(call => call[1])).toEqual([7, 8])
  expect((await buildAmbientSprites({ scene, parser })).materials).toHaveLength(1)
})

describe('scene-add sprite effects', () => {
  it('loads the authored atlas once and keeps world position, LOD and blend mode per layer', async () => {
    const scene = new THREE.Group()
    scene.userData.ambientSprites = [sprite, { ...sprite, blend: 'alpha' }, { ...sprite, duration: 0 }]
    const texture = new THREE.Texture()
    const getDependency = vi.fn(async () => texture)
    const loaded = await buildAmbientSprites({ scene, parser: { getDependency } })
    expect(getDependency).toHaveBeenCalledExactlyOnceWith('texture', 7)
    expect(loaded.materials).toHaveLength(2)
    expect(loaded.group.children[0].position.toArray()).toEqual(sprite.position)
    const [first, second] = loaded.materials
    expect(first.blending).toBe(THREE.AdditiveBlending)
    expect(second.blending).toBe(THREE.NormalBlending)
    expect(first.uniforms.uSprite.value).toBe(texture)
    expect(first.uniforms.uTime.value).toBe(0)
    expect(first.uniforms.uLodMask.value.toArray()).toEqual([0, 1, 1, 1])
    expect(first.uniforms.uBlendFrames.value).toBe(1)
  })
})
