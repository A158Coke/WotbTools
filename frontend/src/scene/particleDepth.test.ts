import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { activeMapSoftDepthMaterials, createParticleDepth } from './particleDepth.js'
import { softParticleUniforms } from './playback/softParticleShader.js'

function fixture() {
  const depth = createParticleDepth()
  const particles = new THREE.Group()
  const hidden = new THREE.Group()
  hidden.visible = false
  const material = new THREE.ShaderMaterial({ uniforms: softParticleUniforms(2) })
  const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 1000)
  const previousTarget = new THREE.WebGLRenderTarget(8, 8)
  const renderer = {
    autoClear: true,
    shadowMap: { autoUpdate: true, needsUpdate: true },
    getDrawingBufferSize: (size: THREE.Vector2) => size.set(64, 32),
    getRenderTarget: () => previousTarget,
    getActiveCubeFace: () => 2,
    getActiveMipmapLevel: () => 1,
    setRenderTarget: vi.fn(),
    clear: vi.fn(),
    render: vi.fn(),
  }
  const capture = () => depth.capture(renderer as unknown as THREE.WebGLRenderer,
    new THREE.Scene(), camera, activeMapSoftDepthMaterials([material]), [particles, hidden])
  return { depth, particles, hidden, material, renderer, previousTarget, capture }
}

describe('scene particle depth', () => {
  it('binds the current opaque depth for the main pass and releases its sampler afterward', () => {
    const { depth, particles, hidden, material, renderer, previousTarget, capture } = fixture()
    renderer.render.mockImplementationOnce(() => {
      expect(particles.visible).toBe(false)
      expect(hidden.visible).toBe(false)
      expect(renderer.shadowMap).toEqual({ autoUpdate: false, needsUpdate: false })
      expect(material.uniforms.uSoftDepth.value).toBeNull()
    })
    capture()
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(previousTarget, 2, 1)
    expect(material.uniforms.uSoftDepth.value).toBeInstanceOf(THREE.DepthTexture)
    expect(material.uniforms.uSoftDepthSize.value.toArray()).toEqual([64, 32])
    expect(material.uniforms.uSoftDepthClip.value.toArray()).toEqual([0.5, 1000])
    expect(particles.visible).toBe(true)
    expect(hidden.visible).toBe(false)
    depth.unbind()
    expect(material.uniforms.uSoftDepth.value).toBeNull()
    expect(material.uniforms.uSoftDepthSize.value.toArray()).toEqual([0, 0])
    depth.dispose()
  })

  it('skips inactive battle layers and recaptures depth when seeking back into their window', () => {
    const { depth, material, renderer, capture } = fixture()
    Object.assign(material.uniforms, {
      uTime: { value: -1 }, uOffset: { value: 3 },
      uStopAt: { value: 8 }, uDuration: { value: 4 },
      uRepeatCount: { value: 1 }, uPrewarm: { value: 0.5 },
    })
    const time = material.uniforms.uTime
    for (const inactive of [-1, 2.99, 6.5, 8]) {
      time.value = inactive
      capture()
      expect(renderer.render).not.toHaveBeenCalled()
    }
    time.value = 3
    capture()
    expect(renderer.render).toHaveBeenCalledTimes(1)
    material.uniforms.uRepeatCount.value = 0
    time.value = 8
    capture()
    expect(renderer.render).toHaveBeenCalledTimes(1)
    material.userData.mapSoftDepthEnd = 2
    time.value = 4.5
    capture()
    expect(renderer.render).toHaveBeenCalledTimes(1)
    time.value = 4
    capture()
    expect(renderer.render).toHaveBeenCalledTimes(2)
    depth.dispose()
  })

  it('restores the renderer and leaves the previous sampler detached after a failed recapture', () => {
    const { depth, particles, hidden, material, renderer, previousTarget, capture } = fixture()
    capture()
    renderer.render.mockImplementationOnce(() => { throw new Error('depth pass failed') })
    expect(capture).toThrow('depth pass failed')
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(previousTarget, 2, 1)
    expect(renderer.autoClear).toBe(true)
    expect(renderer.shadowMap).toEqual({ autoUpdate: true, needsUpdate: true })
    expect(particles.visible).toBe(true)
    expect(hidden.visible).toBe(false)
    expect(material.uniforms.uSoftDepth.value).toBeNull()
    depth.dispose()
  })
})
