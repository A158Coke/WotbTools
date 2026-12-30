import * as THREE from 'three'
import { expect, it, vi } from 'vitest'
import { detachedMeshLayer } from './browser-fixtures/attachment-detached-mesh.js'
import { validDetachedMesh } from '../src/scene/tankViewer/detachedMeshSchema.ts'
import { setupParticleEffects } from '../src/scene/tankViewer/cosmeticParticles.ts'
import { buildAttachmentMeshParticles } from '../src/scene/tankViewer/attachmentMeshParticles.ts'
import { disposeObject3D } from '../src/scene/materialDispose.ts'
import { isSoftParticleActive } from '../src/scene/particleDepth.ts'

function fixture() {
  const scene = new THREE.Group()
  const row = detachedMeshLayer()
  scene.userData.wotbDetachedMeshes = { schema: 1, layers: [row] }
  const source = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial())
  const textures = [0, 1, 2].map(() => {
    const t = new THREE.Texture()
    t.minFilter = THREE.LinearFilter
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    return t
  })
  const getDependency = vi.fn(async (kind, index) => kind === 'mesh' ? source : textures[index])
  return { scene, parser: { getDependency }, source, row, textures }
}

it('keeps the three samplers and geometry shared but clocks and uniforms instance-local', async () => {
  const { scene, parser, textures, source, row } = fixture()
  const dispose = [source.geometry, source.material, ...textures].map(r => vi.spyOn(r, 'dispose'))
  const fx = await setupParticleEffects(scene, parser)
  try {
    expect(fx.partial).toBe(false)
    expect(fx.requiresFogProfile).toBe(true)
    expect(fx.roots).toHaveLength(1)
    const meshes = fx.roots[0].children
    expect(meshes).toHaveLength(3)
    const [a, b] = meshes.map(mesh => mesh.material)
    expect(a.uniforms.uMotionBasis.value).not.toBe(b.uniforms.uMotionBasis.value)
    for (const mesh of meshes) {
      expect(mesh.frustumCulled).toBe(false)
      expect(mesh.geometry).toBe(source.geometry)
      expect(mesh.material.defines.MESH_DETACHED_BURST).toBe(1)
      const { uSprite, uMask, uVertexTexture } = mesh.material.uniforms
      expect([uSprite.value, uMask.value, uVertexTexture.value]).toEqual(textures)
    }
    fx.update(5)
    const target = 5 + row.offset + .375
    fx.update(target)
    expect(isSoftParticleActive(a)).toBe(true)
    expect(isSoftParticleActive(b)).toBe(false)
    const basis = a.uniforms.uMotionBasis.value.clone()
    fx.update(5 + row.offset + row.duration)
    expect(isSoftParticleActive(a)).toBe(false)
    fx.update(target)
    expect(a.uniforms.uMotionBasis.value.equals(basis)).toBe(true)
    fx.restart()
    fx.update(target)
    expect(isSoftParticleActive(a)).toBe(false)
  } finally { disposeObject3D(scene) }
  for (const spy of dispose) expect(spy).toHaveBeenCalledTimes(1)
})

it('requires a standalone root scene with a complete timeline', async () => {
  for (const key of ['wotbAttachmentParticleLoop', 'wotbAttachmentHideAt', 'wotbAttachmentRelayPeriod', 'gunEffectEnd']) {
    const x = fixture()
    x.scene.userData[key] = 4
    const fx = await setupParticleEffects(x.scene, x.parser)
    expect(fx.partial).toBe(true)
    expect(fx.roots).toHaveLength(0)
    expect(x.parser.getDependency).not.toHaveBeenCalled()
  }
  const { scene, parser } = fixture()
  expect((await buildAttachmentMeshParticles({ scene, parser })).materials).toHaveLength(0)
  expect((await setupParticleEffects(scene, parser, true)).roots).toHaveLength(0)
  const root = new THREE.Group().add(scene)
  expect((await setupParticleEffects(root, parser)).roots).toHaveLength(0)
  expect(parser.getDependency).not.toHaveBeenCalled()
})

it('rejects a sampler mismatch, missing UVs or normals, or an out-of-range triangle', async () => {
  for (const change of [
    x => { x.textures[0].wrapS = THREE.ClampToEdgeWrapping },
    x => { x.textures[1].magFilter = THREE.NearestFilter },
    x => { x.textures[2].colorSpace = THREE.SRGBColorSpace },
    x => { x.source.geometry.deleteAttribute('uv') }, x => { x.source.geometry.deleteAttribute('normal') },
    x => { x.source.geometry.index.array[0] = 8 },
  ]) {
    const x = fixture()
    change(x)
    const dispose = vi.spyOn(x.source.geometry, 'dispose')
    const fx = await setupParticleEffects(x.scene, x.parser)
    expect(fx.partial).toBe(true)
    expect(fx.roots).toHaveLength(0)
    disposeObject3D(x.scene)
    expect(dispose).toHaveBeenCalledTimes(1)
  }
})

it('rejects conflicting emitters and malformed motion before loading dependencies', () => {
  for (const change of [
    { velocityOverLife: [[0, -1]] }, { sizeOverLife: [[0, 1e6 + 1]] }, { sizeVariation: [.1, .2, .1] },
    { size: [0, 0, 0] }, { angleVariation: [1, 0, Infinity] }, { radius: 0 }, { count: .1 },
    { innerRadius: -1 }, { position: [0, 1, 0] }, { orientation: 4 }, { repeatCount: 3 },
    { matrix: [] }, { motion: {} }, { prewarm: 2 }, { blend: 'alpha' }, { uvSpeed: [.5, 0] },
    { texture: 1 }, { emissionBasis: [0, 0, 0, 2] }, { effectCues: {} }, { alphaSegments: null },
    { startEvent: 'battleStart' }, { mdVariant: 'day' }, { detachedBurst: null }, { mask: null },
  ]) expect(validDetachedMesh({ ...detachedMeshLayer(), ...change }), JSON.stringify(change)).toBe(false)
})
