import * as THREE from 'three'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { describe, expect, it, vi } from 'vitest'
import { buildAttachmentMeshParticles } from './attachmentMeshParticles.js'
import { applyNativeParticleAtlas, isNativeParticleAtlas, nativeParticleAtlasUniforms } from './nativeParticleAtlas.js'
import type { NativeParticleAtlas } from './nativeParticleAtlas.js'

const atlas: NativeParticleAtlas = {
  flowTexture: 2,
  flowFrames: [[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]],
  flowOffset: 0.3,
  maskTexture: 3,
  maskFrames: [[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]],
  step: 0.5,
  keys: [[1, 1, 1, 0, 0, 1, 1, 0, 0], [2, 2, 1, 0.5, 0, 1, 2, 0, 0.5]],
}

describe('native animated-flow particle atlas', () => {
  it('uses the albedo clock and advances the flow atlas independently', () => {
    const uniforms = nativeParticleAtlasUniforms()
    applyNativeParticleAtlas(uniforms, atlas, [[0, 0, 1, 1]], 0.25, true)
    expect(uniforms.uNativeAlbedoRect.value.toArray()).toEqual([0.25, 0, 1.5, 1])
    expect(uniforms.uNativeAlbedoNextRect.value.toArray()).toEqual([0, 0, 1, 1])
    expect(uniforms.uNativeFlowRect.value.toArray()).toEqual([0, 0, 0.5, 1])
    expect(uniforms.uNativeFlowNextRect.value.toArray()).toEqual([0.5, 0, 0.5, 1])
    expect(uniforms.uNativeFlowBlend.value.toArray()).toEqual([0.5, 0.3])
    expect(uniforms.uNativeMaskRect.value.toArray()).toEqual([0, 0.25, 0.5, 1.5])
  })

  it('retains the accumulated blend at exactly one frame', () => {
    const uniforms = nativeParticleAtlasUniforms()
    const frames: [[number, number, number, number], [number, number, number, number]] =
      [[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]]
    applyNativeParticleAtlas(uniforms, atlas, frames, 0, true)
    expect(uniforms.uNativeFlowRect.value.toArray()).toEqual(frames[1])
    expect(uniforms.uNativeFlowBlend.value.x).toBe(0)
    applyNativeParticleAtlas(uniforms, atlas, frames, 0.5, true)
    expect(uniforms.uNativeFlowRect.value.toArray()).toEqual(frames[1])
    expect(uniforms.uNativeFlowBlend.value.x).toBe(1)
  })

  it('clamps nonlooping channels and rejects inconsistent or unbound frame tables', () => {
    const uniforms = nativeParticleAtlasUniforms()
    applyNativeParticleAtlas(uniforms, atlas, [[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]], 0.25, false)
    expect(uniforms.uNativeAlbedoNextRect.value.toArray()).toEqual([0.5, 0, 0.5, 1])
    expect(uniforms.uNativeFlowNextRect.value.toArray()).toEqual([0, 0, 0.5, 1])
    expect(isNativeParticleAtlas(atlas, 1)).toBe(true)
    expect(isNativeParticleAtlas(atlas, 3)).toBe(false)
    expect(isNativeParticleAtlas({ ...atlas, maskTexture: undefined }, 1)).toBe(false)
    expect(isNativeParticleAtlas({ ...atlas, maskTexture: undefined, maskFrames: undefined }, 1)).toBe(true)
  })

  it('accepts the longest client-sampled lifetime and rejects one key beyond it', () => {
    const key: [number, number, number, number, number, number, number, number, number] =
      [0, 1, 1, 0, 0, 1, 1, 0, 0]
    expect(isNativeParticleAtlas({ ...atlas, keys: Array(721).fill(key) }, 1)).toBe(true)
    expect(isNativeParticleAtlas({ ...atlas, keys: Array(722).fill(key) }, 1)).toBe(false)
  })

  it('installs the native shader path and resolves its own sampler resources', async () => {
    const scene = new THREE.Scene()
    scene.userData.ambientMeshParticles = [{
      name: 'glitch',
      mesh: 0,
      texture: 1,
      matrix: new THREE.Matrix4().toArray(),
      rect: [0, 0, 1, 1],
      nativeAtlas: atlas,
      color: [1, 1, 1],
      alphaRamp: [[0, 1, 0, 0]],
      alphaSteps: 0,
      rate: 1,
      life: 0.5,
      start: 0,
      end: 0.5,
      duration: 1,
      offset: 0,
      single: true,
      playOnce: true,
      loopFrames: true,
      blend: 'alpha',
    }]
    const geometry = new THREE.PlaneGeometry()
    const sprite = new THREE.Texture()
    const flow = new THREE.Texture()
    const mask = new THREE.Texture()
    const parser = {
      getDependency: vi.fn(async (kind: string, index: number) => kind === 'mesh'
        ? new THREE.Mesh(geometry) : [null, sprite, flow, mask][index]),
    } as unknown as GLTF['parser']
    const { group, materials: [material] } = await buildAttachmentMeshParticles({ scene, parser })
    expect(material.defines.MESH_NATIVE_ATLAS).toBe(1)
    expect(material.defines.MESH_NATIVE_MASK).toBe(1)
    expect(material.defines.MESH_FLOW).toBe(0)
    expect(material.uniforms.uFlow.value).toBe(flow)
    expect(material.uniforms.uMask.value).toBe(mask)
    // The native atlas is one already-born particle: the emission end only
    // rejects an empty window; lifetime alone cuts it off. Keep the single-mesh
    // path's birth-time check distinct from it.
    expect(material.fragmentShader).toContain('uTiming.x >= uTiming.y')
    expect(material.fragmentShader).not.toContain('phase >= uTiming.y')
    expect(material.fragmentShader).toContain('birth >= uTiming.y')
    material.uniforms.uTime.value = 0.25
    const particle = group.children[0]
    particle.onBeforeRender({} as THREE.WebGLRenderer, scene, new THREE.Camera(), geometry, material, group)
    expect(material.uniforms.uNativeFlowBlend.value.x).toBe(0.5)
  })
})
