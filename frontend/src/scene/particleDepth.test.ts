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
  const colorMask = vi.fn()
  const setMask = vi.fn()
  const renderer = {
    autoClear: true,
    shadowMap: { autoUpdate: true, needsUpdate: true },
    state: { buffers: { color: { setMask } } },
    getContext: () => ({ colorMask }),
    getDrawingBufferSize: (size: THREE.Vector2) => size.set(64, 32),
    getRenderTarget: () => previousTarget,
    getActiveCubeFace: () => 2,
    getActiveMipmapLevel: () => 1,
    setRenderTarget: vi.fn(),
    clear: vi.fn(),
    render: vi.fn(),
  }
  const scene = new THREE.Scene()
  const capture = () => depth.capture(renderer as unknown as THREE.WebGLRenderer,
    scene, camera, activeMapSoftDepthMaterials([material]), [particles, hidden])
  return { depth, scene, particles, hidden, material, renderer, previousTarget, colorMask, setMask, capture }
}

describe('scene particle depth', () => {
  it('captures a half-res depth-only pass with overrideMaterial and restores renderer state', () => {
    const { depth, scene, particles, hidden, material, renderer, previousTarget, colorMask, setMask, capture } = fixture()
    const opaque = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    const transparent = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }))
    const sky = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    sky.userData.isSky = true
    scene.add(opaque, transparent, sky)
    renderer.render.mockImplementationOnce(() => {
      expect(particles.visible).toBe(false)
      expect(hidden.visible).toBe(false)
      expect(opaque.visible).toBe(true)
      expect(transparent.visible).toBe(false)
      expect(sky.visible).toBe(false)
      expect(scene.overrideMaterial).toBeInstanceOf(THREE.MeshDepthMaterial)
      expect((scene.overrideMaterial as THREE.MeshDepthMaterial).colorWrite).toBe(false)
      expect((scene.overrideMaterial as THREE.MeshDepthMaterial).side).toBe(THREE.DoubleSide)
      expect(colorMask).toHaveBeenLastCalledWith(false, false, false, false)
      expect(renderer.shadowMap).toEqual({ autoUpdate: false, needsUpdate: false })
      expect(material.uniforms.uSoftDepth.value).toBeNull()
    })
    capture()
    const targetArg = renderer.setRenderTarget.mock.calls[0][0] as THREE.WebGLRenderTarget
    expect([targetArg.width, targetArg.height]).toEqual([32, 16])
    expect(renderer.clear).toHaveBeenCalledWith(false, true, false)
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(previousTarget, 2, 1)
    expect(scene.overrideMaterial).toBeNull()
    expect(colorMask).toHaveBeenLastCalledWith(true, true, true, true)
    expect(setMask).toHaveBeenLastCalledWith(true)
    expect(material.uniforms.uSoftDepth.value).toBeInstanceOf(THREE.DepthTexture)
    // uSoftDepthSize stays full drawingBuffer size so gl_FragCoord.xy / uSoftDepthSize maps [0,1]
    expect(material.uniforms.uSoftDepthSize.value.toArray()).toEqual([64, 32])
    expect(material.uniforms.uSoftDepthClip.value.toArray()).toEqual([0.5, 1000])
    expect(particles.visible).toBe(true)
    expect(hidden.visible).toBe(false)
    expect(transparent.visible).toBe(true)
    expect(sky.visible).toBe(true)
    depth.unbind()
    expect(material.uniforms.uSoftDepth.value).toBeNull()
    expect(material.uniforms.uSoftDepthSize.value.toArray()).toEqual([0, 0])
    depth.dispose()
  })

  it('tracks lifecycle windows for ambientSprites and attachmentMeshParticles soft depth materials', () => {
    const sprite = new THREE.ShaderMaterial({
      defines: { PLAY_ONCE: 1, NATIVE_LIFE: 0 },
      uniforms: {
        ...softParticleUniforms(1),
        uTime: { value: 0 }, uOffset: { value: 1 }, uStopAt: { value: -1 },
        uDuration: { value: 5 }, uPrewarm: { value: 0 }, uRepeatCount: { value: 0 },
        uInterval: { value: new THREE.Vector2(0.5, 2.0) }, uLife: { value: 1 },
      },
    })
    sprite.uniforms.uTime.value = 1.2
    expect(activeMapSoftDepthMaterials([sprite])).toEqual([])
    sprite.uniforms.uTime.value = 1.6
    expect(activeMapSoftDepthMaterials([sprite])).toEqual([sprite])
    sprite.uniforms.uTime.value = 3.1
    expect(activeMapSoftDepthMaterials([sprite])).toEqual([])

    const meshParticle = new THREE.ShaderMaterial({
      defines: { PLAY_ONCE: 1, MESH_NATIVE_ATLAS: 1 },
      uniforms: {
        ...softParticleUniforms(1),
        uTime: { value: 0 }, uOffset: { value: 2 }, uStopAt: { value: -1 },
        uDuration: { value: 10 }, uPrewarm: { value: 0 }, uRepeatCount: { value: 0 },
        uTiming: { value: new THREE.Vector4(0.5, 1.5, 1.0, 10) },
      },
    })
    meshParticle.uniforms.uTime.value = 2.4
    expect(activeMapSoftDepthMaterials([meshParticle])).toEqual([])
    meshParticle.uniforms.uTime.value = 2.8
    expect(activeMapSoftDepthMaterials([meshParticle])).toEqual([meshParticle])
    meshParticle.uniforms.uTime.value = 3.6
    expect(activeMapSoftDepthMaterials([meshParticle])).toEqual([])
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
    const { depth, scene, particles, hidden, material, renderer, previousTarget, colorMask, capture } = fixture()
    capture()
    renderer.render.mockImplementationOnce(() => { throw new Error('depth pass failed') })
    expect(capture).toThrow('depth pass failed')
    expect(scene.overrideMaterial).toBeNull()
    expect(colorMask).toHaveBeenLastCalledWith(true, true, true, true)
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(previousTarget, 2, 1)
    expect(renderer.autoClear).toBe(true)
    expect(renderer.shadowMap).toEqual({ autoUpdate: true, needsUpdate: true })
    expect(particles.visible).toBe(true)
    expect(hidden.visible).toBe(false)
    expect(material.uniforms.uSoftDepth.value).toBeNull()
    depth.dispose()
  })

  it('excludes opaque alpha-cutout materials from the override depth pass and keeps solid shaders', () => {
    const { depth, scene, renderer, capture } = fixture()
    const solidShader = new THREE.Mesh(
      new THREE.BoxGeometry(),
      new THREE.ShaderMaterial({ uniforms: { uAlphaCut: { value: 0 } }, transparent: false, depthWrite: true }),
    )
    const billboardCutout = new THREE.Mesh(
      new THREE.PlaneGeometry(),
      new THREE.ShaderMaterial({ uniforms: { uAlphaCut: { value: 0.33 } }, transparent: false, depthWrite: true }),
    )
    const grassCutout = new THREE.Mesh(
      new THREE.PlaneGeometry(),
      new THREE.ShaderMaterial({ uniforms: { uAlphaCutoff: { value: 0.5 } }, transparent: false, depthWrite: true }),
    )
    const alphaTestMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(),
      new THREE.MeshBasicMaterial({ alphaTest: 0.33 }),
    )
    const multiMatCutout = new THREE.Mesh(
      new THREE.BoxGeometry(),
      [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial({ alphaTest: 0.5 })],
    )
    const alreadyHiddenCutout = new THREE.Mesh(
      new THREE.PlaneGeometry(),
      new THREE.MeshBasicMaterial({ alphaTest: 0.5 }),
    )
    alreadyHiddenCutout.visible = false
    scene.add(solidShader, billboardCutout, grassCutout, alphaTestMesh, multiMatCutout, alreadyHiddenCutout)

    renderer.render.mockImplementationOnce(() => {
      expect(solidShader.visible).toBe(true)
      expect(billboardCutout.visible).toBe(false)
      expect(grassCutout.visible).toBe(false)
      expect(alphaTestMesh.visible).toBe(false)
      expect(multiMatCutout.visible).toBe(false)
      expect(alreadyHiddenCutout.visible).toBe(false)
    })

    capture()
    expect(solidShader.visible).toBe(true)
    expect(billboardCutout.visible).toBe(true)
    expect(grassCutout.visible).toBe(true)
    expect(alphaTestMesh.visible).toBe(true)
    expect(multiMatCutout.visible).toBe(true)
    expect(alreadyHiddenCutout.visible).toBe(false)
    depth.dispose()
  })
})
