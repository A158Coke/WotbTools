import * as THREE from 'three'
import { expect, it } from 'vitest'
import { disposeObject3D } from '../materialDispose.js'
import { setupParticleEffects } from '../tankViewer/cosmeticParticles.js'

function layer() {
  return {
    texture: 0, frames: [[.125, .25, .5, .25, 0, 0, 1, 1]],
    position: [1, 0, 0], emitterOffset: [.1, .2, .3], sortOrigin: [1, 0, 0], size: [1, 2],
    axes: 'x', duration: 10000, prewarm: 5, life: 1, start: 0, end: 100000, fps: 0,
    loopFrames: false, blendFrames: false, blend: 'additive', color: [1, 1, 1], alpha: [[0, .75]],
    lod: { distances: [2, 35, 75, 150], active: [false, true, true, false] },
    basis: [0, 0, 0, 1], ignoreWorldScale: true, nativeLife: true, nativeRotation: [0, 0, 90],
    fresnel: [0, 2], softDepthSlope: 2,
    gradient: { black: [0, 0, 0, 1], middle: [1, .4, 0, 1], white: [1, 128/255, 0, 1], midpoint: .5 },
  }
}

function gradientTexture() {
  const texture = new THREE.Texture()
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping
  texture.minFilter = texture.magFilter = THREE.LinearFilter
  texture.colorSpace = THREE.NoColorSpace
  return texture
}

async function setup(envelope: unknown, legacy = false, texture = gradientTexture()) {
  const root = new THREE.Group(), socket = new THREE.Bone()
  root.add(socket)
  socket.userData.wotbGradientSprites = envelope
  if (legacy) {
    const { gradient: _, ...ordinary } = layer()
    socket.userData.ambientSprites = [ordinary]
  }
  const effects = await setupParticleEffects(root, { getDependency: async () => texture } as never)
  const meshes = effects?.roots.flatMap(group => group.children) ?? []
  const materials = meshes.map(mesh => (mesh as THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>).material)
  return { root, socket, effects, meshes, materials }
}

it('keeps the three-point ramp on its own sprite and follows an actual bone without losing its clock', async () => {
  const x = layer(), z = { ...layer(), axes: 'z' }
  const { root, socket, effects, meshes, materials } = await setup({ schema: 1, layers: [x, z] }, true)
  try {
    expect(effects?.partial).toBe(false)
    expect(materials).toHaveLength(3)
    expect(materials[0].defines.SPRITE_GRADIENT).toBe(0)
    expect(materials[0].uniforms.uGradientBlack).toBeUndefined()
    for (const material of materials.slice(1)) {
      expect(material.defines).toMatchObject({ SPRITE_GRADIENT: 1, FRESNEL_ALPHA: 1, SOFT_PARTICLES: 1 })
      expect(material.uniforms.uGradientMiddle.value.toArray()).toEqual(x.gradient.middle)
      expect(material.uniforms.uGradientMidpoint.value).toBe(.5)
    }
    x.gradient.middle[0] = .25
    expect(materials[1].uniforms.uGradientMiddle.value.x).toBe(1)
    expect(materials[1].uniforms.uGradientMiddle.value).not.toBe(materials[2].uniforms.uGradientMiddle.value)
    for (const time of [0, 3, 6, 3]) {
      effects!.update(time)
      socket.position.y = time
      root.updateMatrixWorld(true)
      expect(meshes[1].getWorldPosition(new THREE.Vector3()).y).toBe(time)
      expect(materials.map(m => m.uniforms.uTime.value)).toEqual([time, time, time])
    }
    effects!.restart()
    effects!.update(33)
    expect(materials[1].uniforms.uTime.value).toBe(0)
  } finally { disposeObject3D(root) }
})

const rate = {
  texture: 0, shape: 'disc', position: [0, 0, 0], frames: [[0, 0, 1, 1, 0, 0, 1, 1]],
  count: 60, countVariation: 0, life: .5, lifeVariation: 1,
  radius: 4, innerRadius: 0, angleBase: 0, angleVariation: 2.6, range: 6.1,
  speed: .8, speedVariation: .4, size: [1, 1], sizeVariation: [1, 1],
  rotation: 0, rotationVariation: 6.2, spin: -.14, blend: 'alpha', color: [1, 1, 1], alpha: .6,
  alphaOverLife: [[0, 0], [.3, 1], [1, 0]], sizeOverLife: [[0, .5], [.99, 1.5]], duration: 1000, offset: 0,
}

it.each(['same node', 'sibling nodes', 'separate scenes'])('isolates a shared rate atlas on %s', async scope => {
  for (const valid of [false, true]) {
    const atlas = gradientTexture()
    if (!valid) atlas.colorSpace = THREE.SRGBColorSpace
    const parser = { getDependency: async () => atlas } as never
    const rates = new THREE.Bone(), sprites = scope === 'same node' ? rates : new THREE.Bone()
    rates.userData.ambientParticles = [rate]
    sprites.userData.wotbGradientSprites = { schema: 1, layers: [layer(), { ...layer(), axes: 'z' }] }
    const first = new THREE.Group().add(rates)
    const second = scope === 'separate scenes' ? new THREE.Group() : first
    if (sprites !== rates) second.add(sprites)
    try {
      const a = await setupParticleEffects(first, parser)
      const b = first === second ? a : await setupParticleEffects(second, parser)
      const meshes = (name: string) => [...new Set([a, b])].flatMap(result =>
        result?.roots.filter(group => group.name === name).flatMap(group => group.children) ?? [])
      const particles = meshes('AmbientParticles')
      expect(particles).toHaveLength(1)
      expect(b?.partial).toBe(!valid)
      expect(meshes('AmbientSprites')).toHaveLength(valid ? 2 : 0)
      const view = (particles[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material.uniforms.uSprite.value
      expect(view.colorSpace).toBe(THREE.NoColorSpace)
      expect(view === atlas).toBe(valid)
      expect(atlas.colorSpace).toBe(valid ? THREE.NoColorSpace : THREE.SRGBColorSpace)
    } finally {
      const released = new Set<object>()
      disposeObject3D(first, released)
      if (first !== second) disposeObject3D(second, released)
    }
  }
})

it('shares one raw view per build and releases both textures once with the scene', async () => {
  const atlas = gradientTexture()
  atlas.colorSpace = THREE.SRGBColorSpace
  const root = new THREE.Group()
  root.userData.ambientParticles = [rate, { ...rate, offset: 1 }]
  const effects = await setupParticleEffects(root, { getDependency: async () => atlas } as never)
  const views = effects!.roots.flatMap(group => group.children)
    .map(mesh => (mesh as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material.uniforms.uSprite.value)
  expect(views).toHaveLength(2)
  expect(views[0]).not.toBe(atlas)
  expect(views[1]).toBe(views[0])
  let sourceDisposed = 0, viewDisposed = 0
  atlas.addEventListener('dispose', () => sourceDisposed++)
  views[0].addEventListener('dispose', () => viewDisposed++)
  disposeObject3D(root)
  expect([sourceDisposed, viewDisposed]).toEqual([1, 1])
})

it('keeps unrelated sprites on invalid envelopes and never silently builds a non-gradient fallback', async () => {
  for (const envelope of [null, { schema: 2, layers: [layer()] }, { schema: 1, layers: [] },
    ...[{ prewarm: 0 }, { prewarm: 10000 }, { gradient: { ...layer().gradient, black: [.125, 0, 0, 1] } }]
      .map(change => ({ schema: 1, layers: [{ ...layer(), ...change }, { ...layer(), ...change, axes: 'z' }] })),
    { schema: 1, layers: [layer()] }, { schema: 1, layers: [layer(), layer()] },
    ...[{ gradient: undefined }, { gradient: null }, { gradient: { ...layer().gradient, white: [1, 2, 3] } },
      { gradient: { ...layer().gradient, black: [0, -1, 0, 1] } },
      { gradient: { ...layer().gradient, middle: Array(4) } },
      { gradient: { ...layer().gradient, midpoint: NaN } }, { gradient: { ...layer().gradient, midpoint: 2 } },
      { frames: Array(1) }, { texture: 1 }, { gradient: { ...layer().gradient, midpoint: .6 } },
      { mask: {} }, { flow: {} }, { noise: {} }, { frames: [[.75, 0, .5, 1, 0, 0, 1, 1]] },
    ].map(change => ({ schema: 1, layers: [{ ...layer(), ...change }, { ...layer(), axes: 'z' }] }))]) {
    const { root, effects, materials } = await setup(envelope, true)
    try {
      expect(effects?.partial).toBe(true)
      expect(materials).toHaveLength(1)
    } finally { disposeObject3D(root) }
  }
})

it.each([
  ['nearest minification', { minFilter: THREE.NearestFilter }],
  ['nearest magnification', { magFilter: THREE.NearestFilter }],
  ['repeated U', { wrapS: THREE.RepeatWrapping }],
  ['repeated V', { wrapT: THREE.RepeatWrapping }],
  ['sRGB', { colorSpace: THREE.SRGBColorSpace }],
] as const)('rejects %s for the gradient pair but keeps the ordinary sprite using the same atlas', async (_, change) => {
  const texture = Object.assign(gradientTexture(), change)
  const colorSpace = texture.colorSpace
  const x = layer(), z = { ...layer(), axes: 'z' }
  const { root, effects, materials } = await setup({ schema: 1, layers: [x, z] }, true, texture)
  try {
    expect(effects?.partial).toBe(true)
    expect(materials.map(m => m.defines.SPRITE_GRADIENT)).toEqual([0])
    expect(materials[0].uniforms.uSprite.value.colorSpace).toBe(THREE.NoColorSpace)
    expect(texture.colorSpace).toBe(colorSpace)
    if (colorSpace === THREE.NoColorSpace) expect(materials[0].uniforms.uSprite.value).toBe(texture)
  } finally { disposeObject3D(root) }
})
