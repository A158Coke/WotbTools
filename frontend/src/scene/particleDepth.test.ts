import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { isSoftParticleActive, createParticleDepth } from './particleDepth.js'
import { disposeObject3D } from './materialDispose.js'
import { buildAmbientParticles } from './playback/ambientParticles.js'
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
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(), material)
  particles.add(mesh)
  scene.add(particles, hidden)
  const capture = (draw = () => {}) => depth.render(renderer as unknown as THREE.WebGLRenderer,
    scene, camera, [particles, hidden], draw)
  return { depth, scene, mesh, camera, particles, hidden, material, renderer, previousTarget, colorMask, setMask, capture }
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
      expect(transparent.material.visible).toBe(false)
      expect(sky.visible).toBe(false)
      expect(scene.overrideMaterial).toBeInstanceOf(THREE.MeshDepthMaterial)
      expect((scene.overrideMaterial as THREE.MeshDepthMaterial).colorWrite).toBe(false)
      expect((scene.overrideMaterial as THREE.MeshDepthMaterial).side).toBe(THREE.DoubleSide)
      expect(colorMask).toHaveBeenLastCalledWith(false, false, false, false)
      expect(renderer.shadowMap).toEqual({ autoUpdate: false, needsUpdate: false })
      expect(material.uniforms.uSoftDepth.value).toBeNull()
    })
    capture(() => {
      expect(material.uniforms.uSoftDepth.value).toBeInstanceOf(THREE.DepthTexture)
      // gl_FragCoord is in full drawing buffer pixels despite half-res depth.
      expect(material.uniforms.uSoftDepthSize.value.toArray()).toEqual([64, 32])
      expect(material.uniforms.uSoftDepthClip.value.toArray()).toEqual([0.5, 1000])
    })
    const targetArg = renderer.setRenderTarget.mock.calls[0][0] as THREE.WebGLRenderTarget
    expect([targetArg.width, targetArg.height]).toEqual([32, 16])
    expect(renderer.clear).toHaveBeenCalledWith(false, true, false)
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(previousTarget, 2, 1)
    expect(scene.overrideMaterial).toBeNull()
    expect(colorMask).toHaveBeenLastCalledWith(true, true, true, true)
    expect(setMask).toHaveBeenLastCalledWith(true)
    expect(particles.visible).toBe(true)
    expect(hidden.visible).toBe(false)
    expect(transparent.material.visible).toBe(true)
    expect(sky.visible).toBe(true)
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
    expect(isSoftParticleActive(sprite)).toBe(false)
    sprite.uniforms.uTime.value = 1.6
    expect(isSoftParticleActive(sprite)).toBe(true)
    sprite.uniforms.uTime.value = 3.1
    expect(isSoftParticleActive(sprite)).toBe(false)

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
    expect(isSoftParticleActive(meshParticle)).toBe(false)
    meshParticle.uniforms.uTime.value = 2.8
    expect(isSoftParticleActive(meshParticle)).toBe(true)
    meshParticle.uniforms.uTime.value = 3.6
    expect(isSoftParticleActive(meshParticle)).toBe(false)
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

  it('recaptures soft depth for each cleared rate cycle without restarting one-shot siblings', async () => {
    const { depth, particles, mesh, renderer, capture } = fixture()
    const emitter = new THREE.Group()
    const row = {
      texture: 0, frames: [[0, 0, 1, 1, 0, 0, 1, 1]], position: [0, 0, 0], shape: 'point',
      radius: 0, innerRadius: 0, range: 0, angleBase: 0, angleVariation: 0,
      speed: 0, speedVariation: 0, size: [1, 1], sizeVariation: [0, 0], rotation: 0, rotationVariation: 0, spin: 0,
      color: [1, 1, 1], alpha: 1, blend: 'alpha', alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
      count: 60, countVariation: 0, life: .25, lifeVariation: .125, softDepthSlope: 2,
      duration: 2, offset: 0, birthWindow: [0, .125],
    }
    const rate = { ...row, constantForces: [{ mode: 1, power: [1, 1, 1], window: [0, 2] }],
      countSegments: { keys: [[0, 60, 0, 0]], hold: [0] },
      countVariationSegments: { keys: [[0, 0, 0, 0]], hold: [0] } }
    emitter.userData.ambientParticles = [
      { ...rate, clearOnRestart: true }, { ...rate, repeatCount: 1 },
      { ...rate, clearOnRestart: true, offset: 1 }, { ...row, mapSingleCycle: true, prewarm: .125 },
    ]
    const fx = await buildAmbientParticles({ scene: emitter, parser: { getDependency: async () => new THREE.Texture() } })
    expect(fx.materials).toHaveLength(4)
    particles.remove(mesh).add(fx.group)
    function sample(time: number, ...active: number[]) {
      renderer.render.mockClear()
      for (const material of fx.materials) material.uniforms.uTime.value = time
      capture(() => {
        const bound = fx.materials.flatMap((m, i) => m.uniforms.uSoftDepth.value ? [i] : [])
        expect(bound, `depth at ${time}s`).toEqual(active)
      })
      expect(renderer.render).toHaveBeenCalledTimes(active.length ? 1 : 0)
      for (const material of fx.materials) expect(material.uniforms.uSoftDepth.value).toBeNull()
    }
    try {
      sample(.25, 0, 1, 3)
      sample(.375, 0, 1)
      sample(.5)
      sample(1.25, 2)
      sample(2.25, 0)
      sample(2.5)
      sample(3.25, 2)
      sample(4.25, 0)
      sample(2.25, 0)
      sample(.25, 0, 1, 3)
    } finally {
      depth.dispose()
      disposeObject3D(fx.group)
    }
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

  it('draws without depth for detached, hidden, camera-masked or empty batches and releases the last target', () => {
    const { capture, particles, hidden, material, mesh, camera, renderer, scene, depth } = fixture()
    const draw = vi.fn()
    capture(draw)
    const target = renderer.setRenderTarget.mock.calls[0][0] as THREE.WebGLRenderTarget
    const released = vi.fn()
    target.addEventListener('dispose', released)
    hidden.add(particles)
    capture(draw)
    expect(released).toHaveBeenCalledOnce()
    particles.removeFromParent()
    capture(draw)
    scene.add(particles)
    material.visible = false
    capture(draw)
    material.visible = true
    mesh.layers.set(1)
    capture(draw)
    camera.layers.enable(1)
    mesh.geometry.setDrawRange(0, 0)
    capture(draw)
    expect(renderer.render).toHaveBeenCalledOnce()
    expect(draw).toHaveBeenCalledTimes(6)
    mesh.geometry.setDrawRange(0, 6)
    capture(draw)
    expect(renderer.render).toHaveBeenCalledTimes(2)
    depth.dispose()
  })

  it('unbinds on main draw failure and recaptures with a new camera and drawing size', () => {
    const { capture, material, camera, renderer, depth } = fixture()
    expect(() => capture(() => {
      expect(material.uniforms.uSoftDepth.value).toBeInstanceOf(THREE.DepthTexture)
      throw new Error('main render failed')
    })).toThrow('main render failed')
    expect(material.uniforms.uSoftDepth.value).toBeNull()
    expect(material.uniforms.uSoftDepthSize.value.toArray()).toEqual([0, 0])
    camera.near = 1
    camera.far = 250
    renderer.getDrawingBufferSize = size => size.set(101, 41)
    capture(() => {
      expect(material.uniforms.uSoftDepthSize.value.toArray()).toEqual([101, 41])
      expect(material.uniforms.uSoftDepthClip.value.toArray()).toEqual([1, 250])
      expect(renderer.setRenderTarget.mock.calls[2][0]).toMatchObject({ width: 51, height: 21 })
    })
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
    billboardCutout.add(solidShader)
    scene.add(billboardCutout, grassCutout, alphaTestMesh, multiMatCutout, alreadyHiddenCutout)

    renderer.render.mockImplementationOnce(() => {
      expect(solidShader.visible && solidShader.material.visible && billboardCutout.visible).toBe(true)
      expect(billboardCutout.material.visible).toBe(false)
      expect(grassCutout.material.visible).toBe(false)
      expect(alphaTestMesh.material.visible).toBe(false)
      expect(multiMatCutout.material.map(m => m.visible)).toEqual([true, false])
      expect(alreadyHiddenCutout.visible).toBe(false)
    })

    capture()
    expect(solidShader.visible).toBe(true)
    expect(billboardCutout.material.visible).toBe(true)
    expect(grassCutout.material.visible).toBe(true)
    expect(alphaTestMesh.material.visible).toBe(true)
    expect(multiMatCutout.material.map(m => m.visible)).toEqual([true, true])
    expect(alreadyHiddenCutout.visible).toBe(false)
    depth.dispose()
  })
})
