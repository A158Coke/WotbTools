import * as THREE from 'three'
import { expect, it } from 'vitest'
import { disposeObject3D } from '../materialDispose.js'
import { isSoftParticleActive } from '../particleDepth.js'
import { buildAmbientSprites } from './ambientSprites.js'
import { type AlphaSegments } from './attachmentAlphaCurve.js'
import { type SpriteMotion, validSpriteMotion } from './singleSpriteMotion.js'

const constant = (v: number): AlphaSegments => ({ keys: [[0, v, 0, 0]], hold: [0] })
const follow: SpriteMotion = {
  schema: 2, seed: 0, lifeSpread: 0, drag: [3], emission: [0, 0, 0, 1],
  speed: 2, speedSpread: 0, velocity: constant(.5), cone: 0, randomSpin: true,
  spin: { base: [1, 0, 0] }, angle: { base: [0, 0, 0] }, sizeSpread: [2, 1],
  tint: [constant(.2), constant(.5), constant(.6)],
}
const sprite = {
  follow, frames: [[0, 0, 1, 1, 0, 0, 1, 1]], position: [0, 0, 0], size: [1, 2] as [number, number],
  axes: 'x' as const, blend: 'alpha', texture: 1, fps: 0, loopFrames: false, blendFrames: false,
  nativeRotation: [0, 0, 0], start: 0, end: .1, duration: 3, life: .8, alpha: 1, color: [1, 1, 1],
  nativeLife: true, softDepthSlope: 1, offset: .2,
}

it('updates quad position before drag, shares plane draws and rewinds through the end of emission', async () => {
  const scene = new THREE.Scene()
  scene.userData.ambientSprites = [sprite, { ...sprite, axes: 'y' }, { ...sprite, nativeLife: false },
    { ...sprite, follow: { ...follow, schema: 3 } }, { ...sprite, follow: { ...follow, drag: [NaN] } }]
  const { group, materials } = await buildAmbientSprites({ scene, parser: { getDependency: async () => new THREE.Texture() } })
  expect(materials).toHaveLength(2)
  function sample(index: number, phase: number) {
    const mesh = group.children[index] as THREE.Mesh
    const mat = materials[index], u = mat.uniforms
    u.uTime.value = phase + sprite.offset
    const active = isSoftParticleActive(mat)
    mesh.onBeforeRender({} as THREE.WebGLRenderer, scene, new THREE.Camera(), mesh.geometry, mat, group)
    return { active, age: u.uSpriteBirth.value.x, position: u.uFollowOffset.value.toArray(),
      color: u.uColor.value.toArray(), size: u.uSize.value.toArray(), basis: u.uNativeBasis.value.toArray() }
  }
  expect(sample(0, .01)).toMatchObject({ active: false, age: -1 })
  const early = sample(0, 3 / 60)
  expect(early.age).toBeCloseTo(2 / 60)
  expect(early.position[2]).toBeCloseTo((1 + .95) / 60)
  expect(early.color).toEqual([.2, 127 / 255, .6])
  expect(early.size[0] - 1).toBeCloseTo(2 * (early.size[1] - 2))
  const other = sample(1, 3 / 60)
  expect(other.position).toEqual(early.position)
  expect(other.size).toEqual(early.size)
  expect(other.basis).not.toEqual(early.basis)
  expect(sample(0, .5).active).toBe(true)
  expect(sample(0, .9)).toMatchObject({ active: false, age: -1 })
  expect(sample(0, 3 / 60)).toEqual(early)
  disposeObject3D(group)
})

it('rejects invalid simulation budgets, non-unit emission, bad color and malformed force inputs', () => {
  for (const bad of [{ emission: [0, 0, 0, 0] }, { cone: 7 }, { tint: [] }, { velocity: {} }, { speed: Infinity },
    { lifeSpread: 6 }, { birthTick: 1 }, { sizeSpread: [-2, 1] }, { drag: [-1] }, { drag: [0, 0, 0, 0, 1] },
    { loop: { gap: .2, finish: 2, gapSpread: 1 } }]) {
    expect(validSpriteMotion({ ...follow, ...bad } as SpriteMotion, sprite)).toBe(false)
  }
})
