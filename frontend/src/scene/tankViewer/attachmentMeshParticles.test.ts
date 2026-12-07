import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { disposeObject3D } from '../materialDispose.js'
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
