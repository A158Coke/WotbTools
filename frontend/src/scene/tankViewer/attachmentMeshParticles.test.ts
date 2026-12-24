import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { disposeObject3D } from '../materialDispose.js'
import { isSoftParticleActive } from '../particleDepth.js'
import { buildAttachmentMeshParticles, sampleMeshVertexAnimation } from './attachmentMeshParticles.js'
import type { AlphaSegments } from '../playback/attachmentAlphaCurve.js'

describe('mesh particle vertex animation', () => {
  const curve: AlphaSegments = {
    keys: [[0, 1, 0, 0], [0.25, 0, 0, 0], [0.5, -1, 0, 0]],
    hold: [1, 0, 0],
  }

  it('preserves stepped and signed amplitude while advancing the synchronized atlas', () => {
    expect(sampleMeshVertexAnimation(curve, 0, 2, 64, 16, 14, true)).toEqual({ amplitude: 1, frame: 14 })
    expect(sampleMeshVertexAnimation(curve, 0.125, 2, 64, 16, 14, true)).toEqual({ amplitude: 1, frame: 5 })
    expect(sampleMeshVertexAnimation(curve, 0.126, 2, 64, 16, 14, true)).toEqual({ amplitude: 1, frame: 6 })
    expect(sampleMeshVertexAnimation(curve, 0.5, 2, 64, 16, 14, true)).toEqual({ amplitude: 0, frame: 13 })
    expect(sampleMeshVertexAnimation(curve, 0.75, 2, 64, 16, 14, false)).toEqual({ amplitude: -0.5, frame: 15 })
  })
})

it('loads only selected flow mesh assets and budgets actual births in a short window', async () => {
  const scene = new THREE.Group()
  const row = {
    name: 'flow', mesh: 2, texture: 3, matrix: new THREE.Matrix4().toArray(), rect: [0, 0, 1, 1],
    color: [1, 1, 1], blend: 'additive', alphaRamp: [[0, 1, 0, 0]], alphaSteps: 0,
    single: false, life: 1000, lifeVariation: 1, rate: 20, start: 0, end: 0.1, duration: 1000,
    offset: 3, stopAt: 6, startEvent: 'battleStart', playOnce: false, mdVariant: 'normal',
    flow: { texture: 4, rect: [0, 0, 1, 1], speed: 0.1, strength: -71, uvScale: [1, 1], uvSpeed: [0, 0] },
  }
  scene.userData.ambientMeshParticles = [row, { ...row, mesh: 99, mdVariant: 'other' }]
  const dependency = vi.fn(async (kind: string) => kind === 'mesh'
    ? new THREE.Mesh(new THREE.PlaneGeometry())
    : new THREE.Texture())
  const result = await buildAttachmentMeshParticles(
    { scene, parser: { getDependency: dependency } as never },
    item => (item as { mdVariant: string }).mdVariant === 'normal',
  )
  expect(dependency.mock.calls).toEqual([['mesh', 2], ['texture', 3], ['texture', 4]])
  expect(result.materials).toHaveLength(2)
  expect(result.materials.map(mat => mat.uniforms.uMeshBirth.value.toArray())).toEqual([[0, 2, 1], [1, 2, 1]])
  expect(result.materials.every(mat => mat.userData.startEvent === 'battleStart' && mat.uniforms.uStopAt.value === 6)).toBe(true)
})

it('renders authored 64-key mesh opacity curves and preserves hold bits beyond 32 bits', async () => {
  const scene = new THREE.Group()
  const alphaRamp = Array.from({ length: 64 }, (_, i) => [i / 63, i % 2, 0, 0])
  const row = {
    name: 'long opacity', mesh: 2, texture: 3, matrix: new THREE.Matrix4().toArray(), rect: [0, 0, 1, 1],
    color: [1, 1, 1], blend: 'additive', alphaRamp, alphaSteps: 1 + 2 ** 39,
    single: true, life: 1, rate: 1, start: 0, end: 1, duration: 1, offset: 0, playOnce: true,
  }
  const hold = alphaRamp.map((_, i) => Number(i === 62))
  scene.userData.ambientMeshParticles = [
    row,
    { ...row, mesh: 4, alphaRamp: [[0, 1, 0, 0]], alphaSteps: 0, alphaSegments: { keys: alphaRamp, hold } },
    { ...row, mesh: 98, alphaSteps: 2 ** 53 },
    { ...row, mesh: 99, alphaRamp: [...alphaRamp, [2, 1, 0, 0]] },
  ]
  const dependency = vi.fn(async (kind: string) => kind === 'mesh'
    ? new THREE.Mesh(new THREE.PlaneGeometry())
    : new THREE.Texture())
  const result = await buildAttachmentMeshParticles({ scene, parser: { getDependency: dependency } as never })

  expect(dependency.mock.calls).toEqual([['mesh', 2], ['texture', 3], ['mesh', 4], ['texture', 3]])
  expect(result.materials).toHaveLength(2)
  const [material, segmented] = result.materials
  expect(material.defines.ALPHA_SEGMENTS).toBe(64)
  expect(material.uniforms.uSegmentAlpha.value.map((key: THREE.Vector4) => key.toArray())).toEqual(alphaRamp)
  expect(material.uniforms.uSegmentHold.value).toEqual(alphaRamp.map((_, i) => Number(i === 0 || i === 39)))
  expect(segmented.uniforms.uSegmentHold.value).toEqual(hold)
  disposeObject3D(result.group)
})

it('shares mesh birth time across UV motion, soft depth, repeated windows and rewinds', async () => {
  const scene = new THREE.Scene()
  const keys = [0, 1].map(x => [0, 0, 0, 0, 0, 0, 1, 1, 1, x, 0, 0, 0])
  const row = {
    name: 'pulse', mesh: 2, texture: 3, matrix: new THREE.Matrix4().toArray(), rect: [0, 0, 1, 1],
    color: [1, 1, 1], blend: 'alpha', alphaRamp: [[0, 1, 0, 0]], alphaSteps: 0,
    single: true, life: 1, rate: 1, start: 0, end: .1, duration: 12, offset: .5, playOnce: false,
    motion: { step: 1, keys, facing: null }, softDepthSlope: 1, doubleSided: true,
  }
  const pulse = { ...row, singleLoop: { gap: 2, finish: 4 } }
  scene.userData.ambientMeshParticles = [pulse, { ...row, end: 5 }, { ...row, end: 5, single: false },
    { ...pulse, single: false }, { ...pulse, singleLoop: { gap: .5, finish: 4 } }]
  const dependency = async (kind: string) => kind === 'mesh' ? new THREE.Mesh(new THREE.PlaneGeometry()) : new THREE.Texture()
  const { group, materials } = await buildAttachmentMeshParticles({ scene, parser: { getDependency: dependency } as never })
  expect(materials).toHaveLength(3)
  function at(i: number, t: number) {
    const material = materials[i], particle = group.children[i] as THREE.Mesh
    material.uniforms.uTime.value = row.offset + t
    particle.onBeforeRender({} as THREE.WebGLRenderer, scene, new THREE.Camera(), particle.geometry, material, group)
    return [isSoftParticleActive(material), material.uniforms.uUvMotion.value.x]
  }
  const start = 7 / 60 + 121 / 60
  expect(materials[0].side).toBe(THREE.DoubleSide)
  expect(at(0, 1.2)[0]).toBe(false)
  expect(at(0, start + .25)).toEqual([true, .25])
  expect(at(0, start + 2.3)[0]).toBe(false)
  expect(at(0, start + .25)).toEqual([true, .25])
  expect(at(1, 3.25)).toEqual([true, .25])
  expect(at(2, 2.25)).toEqual([true, .25])
  disposeObject3D(group)
})

it('registers texture dependencies, disposes unused source materials, and cleans up on failure or stale', async () => {
  const row = {
    name: 'flow', mesh: 2, texture: 3, matrix: new THREE.Matrix4().toArray(), rect: [0, 0, 1, 1],
    color: [1, 1, 1], blend: 'additive', alphaRamp: [[0, 1, 0, 0]], alphaSteps: 0,
    single: false, life: 10, lifeVariation: 0, rate: 20, start: 0, end: 0.1, duration: 10,
    offset: 0, playOnce: false,
  }
  // Failure path (missing texture) disposes unmounted source.material and source.geometry.
  const failedScene = new THREE.Group()
  failedScene.userData.ambientMeshParticles = [row]
  const failGeo = new THREE.PlaneGeometry()
  const failMat = new THREE.MeshStandardMaterial()
  const failGeoDispose = vi.spyOn(failGeo, 'dispose')
  const failMatDispose = vi.spyOn(failMat, 'dispose')
  const failed = await buildAttachmentMeshParticles({
    scene: failedScene,
    parser: { getDependency: vi.fn(async (k: string) => k === 'mesh' ? new THREE.Mesh(failGeo, failMat) : null) } as never,
  })
  expect(failed.materials).toHaveLength(0)
  expect(failMatDispose).toHaveBeenCalledTimes(1)
  expect(failGeoDispose).toHaveBeenCalledTimes(1)

  // Stale path registers textures on scene and disposes unmounted geometry/material.
  const staleScene = new THREE.Group()
  staleScene.userData.ambientMeshParticles = [row]
  const staleGeo = new THREE.PlaneGeometry()
  const staleMat = new THREE.MeshStandardMaterial()
  const staleTex = new THREE.Texture()
  const staleGeoDispose = vi.spyOn(staleGeo, 'dispose')
  const staleMatDispose = vi.spyOn(staleMat, 'dispose')
  const staleTexDispose = vi.spyOn(staleTex, 'dispose')
  let stale = false
  const res = await buildAttachmentMeshParticles(
    {
      scene: staleScene,
      parser: {
        getDependency: vi.fn(async (k: string) => {
          stale = true
          return k === 'mesh' ? new THREE.Mesh(staleGeo, staleMat) : staleTex
        }),
      } as never,
    },
    () => true,
    { stale: () => stale },
  )
  expect(res.materials).toHaveLength(0)
  expect(staleMatDispose).toHaveBeenCalledTimes(1)
  expect(staleGeoDispose).toHaveBeenCalledTimes(1)
  disposeObject3D(staleScene)
  expect(staleTexDispose).toHaveBeenCalledTimes(1)
})
