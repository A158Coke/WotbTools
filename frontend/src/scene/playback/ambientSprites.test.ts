import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { disposeObject3D } from '../materialDispose.js'
import { isSoftParticleActive } from '../particleDepth.js'
import { setupParticleEffects } from '../tankViewer/cosmeticParticles.js'
import { buildAmbientSprites, makeSpriteMaterial } from './ambientSprites.js'

type Sprite = Parameters<typeof makeSpriteMaterial>[0]
const spriteEntry = (value: object) => value as Sprite

const sprite = {
  texture: 7, frames: [[0.1, 0.2, 0.3, 0.4, 0, 0, 1, 1]],
  position: [-738, -32, 22], size: [20, 11], axes: 'x',
  duration: 100, life: 2, start: 0, end: 100, fps: 15, loopFrames: true, blendFrames: true,
  blend: 'additive', color: [1, 0.8, 0.5], alpha: 0.4,
  lod: { distances: [50, 100, 200, 3.4e38], active: [false, true, true, true] },
}

describe('scene-add sprite effects', () => {
  it('applies scroll and scale in the current frame when the material has no flow texture', async () => {
    const scene = new THREE.Group()
    const uv = { ...sprite, uvScale: [1, 2], uvScrollSpeed: [0, -2] }
    scene.userData.ambientSprites = [uv, { ...uv, uvScale: [1] }, { ...uv, uvScrollSpeed: [0, NaN] }]
    const { materials } = await buildAmbientSprites({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(materials).toHaveLength(1)
    expect(materials[0].defines).toMatchObject({ SPRITE_UV: 1, SPRITE_FLOW: 0 })
    expect(materials[0].uniforms.uFlowUvScale.value.toArray()).toEqual([1, 2])
    expect(materials[0].uniforms.uFlowUvSpeed.value.toArray()).toEqual([0, -2])
  })

  it('requests only shared and matching map-variant atlases', async () => {
    const scene = new THREE.Group()
    scene.userData.ambientSprites = [
      sprite, { ...sprite, texture: 8, mdVariant: 'day' }, { ...sprite, texture: 9, mdVariant: 'night' },
    ]
    const getDependency = vi.fn(async () => new THREE.Texture())
    const gltf = { scene, parser: { getDependency } }
    const active = await buildAmbientSprites(gltf, 'day')
    expect(active.materials).toHaveLength(2)
    expect(getDependency.mock.calls).toEqual([['texture', 7], ['texture', 8]])
    getDependency.mockClear()
    const unknown = await buildAmbientSprites(gltf, null)
    expect(unknown.materials).toHaveLength(1)
    expect(getDependency).toHaveBeenCalledExactlyOnceWith('texture', 7)
  })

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

  it('routes the negative-Z roll of the Tesla ready sprite along the barrel', () => {
    const texture = new THREE.Texture()
    const z = makeSpriteMaterial(spriteEntry({
      ...sprite, axes: 'z', nativeRotation: [0, 0, -Math.PI / 2],
      size: [0.55, 0.8], pivot: [0, 0.75],
    }), texture).uniforms.uNativeBasis.value as THREE.Matrix3
    // First and last corners recorded from AppendSimpleParticles in 11.22 Steam.
    const first = new THREE.Vector3(0.275, 0.1, 0).applyMatrix3(z)
    const last = new THREE.Vector3(-0.275, -0.7, 0).applyMatrix3(z)
    expect(first.toArray()).toEqual([expect.closeTo(0.275, 6), expect.closeTo(-0.1, 6), 0])
    expect(last.toArray()).toEqual([expect.closeTo(-0.275, 6), expect.closeTo(0.7, 6), expect.closeTo(0, 6)])
  })

  it('uses X and Z for the unrolled Y-facing glow plane', () => {
    const { uniforms } = makeSpriteMaterial(spriteEntry({
      ...sprite, axes: 'y', nativeRotation: [0, 0, 0],
    }), new THREE.Texture())
    const basis = uniforms.uNativeBasis.value as THREE.Matrix3
    expect(new THREE.Vector3(1, 0, 0).applyMatrix3(basis).toArray()).toEqual([1, 0, 0])
    expect(new THREE.Vector3(0, 1, 0).applyMatrix3(basis).toArray()).toEqual([0, 0, 1])
  })


  it('uses the client fused blend equation with One and OneMinusSrcAlpha', () => {
    const material = makeSpriteMaterial(spriteEntry({ ...sprite, blend: 'fuse-add' }), new THREE.Texture())
    expect(material.blending).toBe(THREE.CustomBlending)
    expect(material.blendSrc).toBe(THREE.OneFactor)
    expect(material.blendDst).toBe(THREE.OneMinusSrcAlphaFactor)
    expect(material.uniforms.uFuseBlendEdges.value.toArray()).toEqual([0.45, 0.55])
    expect(material.fragmentShader).toContain('smoothstep(uFuseBlendEdges.x, uFuseBlendEdges.y, coverage)')
  })

  it('loads the source blend edges and rejects a malformed or wrongly marked layer', async () => {
    const scene = new THREE.Group()
    scene.userData.ambientSprites = [
      { ...sprite, blend: 'fuse-add', fuseBlendEdges: [0, 1] },
      { ...sprite, blend: 'fuse-add', fuseBlendEdges: [1, 0] },
      { ...sprite, blend: 'additive', fuseBlendEdges: [0, 1] },
    ]
    const loaded = await buildAmbientSprites({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(loaded.materials).toHaveLength(1)
    expect(loaded.materials[0].uniforms.uFuseBlendEdges.value.toArray()).toEqual([0, 1])
  })

  it.each([
    ['rgb-add', THREE.OneFactor, THREE.OneFactor],
    ['multiply', THREE.DstColorFactor, THREE.ZeroFactor],
    ['premultiplied', THREE.OneFactor, THREE.OneMinusSrcAlphaFactor],
  ])('uses authored factors for %s', (blend, src, dst) => {
    const material = makeSpriteMaterial(spriteEntry({ ...sprite, blend }), new THREE.Texture())
    expect(material.blending).toBe(THREE.CustomBlending)
    expect(material.blendSrc).toBe(src)
    expect(material.blendDst).toBe(dst)
    expect(material.uniforms.uFuseBlendEdges).toBeUndefined()
    expect(material.fragmentShader).not.toContain('gl_FragColor.rgb *= coverage')
  })

  it('loads authored flow and noise textures and enables their shader paths', async () => {
    const main = new THREE.Texture()
    const flow = new THREE.Texture()
    const noise = new THREE.Texture()
    const scene = new THREE.Group()
    scene.userData.ambientSprites = [{
      ...sprite,
      flow: { texture: 8, rect: [0, 0, 1, 1], speed: 1, strength: .5, uvScale: [2, 3], uvSpeed: [.1, .2] },
      noise: { texture: 9, rect: [0, 0, 1, 1], speed: [1, 1], strength: .2 },
      mask: { texture: 10, rect: [0, 0, 1, 1] },
    }]
    const mask = new THREE.Texture()
    const getDependency = vi.fn(async (_kind: string, index: number) =>
      index === 8 ? flow : index === 9 ? noise : index === 10 ? mask : main)
    const loaded = await buildAmbientSprites({ scene, parser: { getDependency } })
    expect(loaded.materials).toHaveLength(1)
    const material = loaded.materials[0]
    expect(material.defines.SPRITE_FLOW).toBe(1)
    expect(material.defines.SPRITE_NOISE).toBe(1)
    expect(material.defines.SPRITE_MASK).toBe(1)
    expect(material.uniforms.uFlow.value).toBe(flow)
    expect(material.uniforms.uNoise.value).toBe(noise)
    expect(material.uniforms.uMask.value).toBe(mask)
    expect(material.uniforms.uFlowRateAndStrength.value.toArray()).toEqual([1, .5])
    expect(material.uniforms.uFlowUvScale.value.toArray()).toEqual([2, 3])
    expect(material.uniforms.uFlowUvSpeed.value.toArray()).toEqual([.1, .2])
    expect(material.uniforms.uNoiseStrength.value).toBe(.2)
    expect(material.fragmentShader).toContain('(atlasUv - frameRect.xy) / frameRect.zw')
    // Scaling, scrolling, noise and flow displacement stay inside the frame
    // that owns the sample; a neighbouring atlas cell is never read.
    expect(material.fragmentShader).toContain('fract(local * uFlowUvScale + vAge * uFlowUvSpeed)')
    expect(material.fragmentShader).toContain('vec2 noiseUv = fract(local + vAge * uNoiseSpeed)')
    expect(material.fragmentShader).toContain('texture2D(uNoise, uNoiseRect.xy + noiseUv * uNoiseRect.zw)')
    expect(material.fragmentShader).toContain('fract(frameLocal + direction * offsets.x)')
    expect(material.fragmentShader).toContain('fract(frameLocal + direction * offsets.y)')
    expect(material.fragmentShader).not.toContain('uv = frameRect.xy + (atlasUv - frameRect.xy) * uFlowUvScale')
    expect(material.fragmentShader).toContain('sprite *= texture2D(uMask, uMaskRect.xy + local * uMaskRect.zw)')
  })

  it('maps frame-local noise into the owning frame rect', () => {
    const material = makeSpriteMaterial(spriteEntry({
      ...sprite,
      frames: [
        [0, 0, 0.5, 1, 0, 0, 1, 1],
        [0.5, 0, 0.5, 1, 0, 0, 1, 1],
      ],
      noise: { texture: 9, rect: [0, 0, 1, 1], speed: [1, 1], strength: .5 },
    }), new THREE.Texture(), null, new THREE.Texture())
    const shader = material.fragmentShader
    expect(shader).toContain('vec2 noiseUv = fract(local + vAge * uNoiseSpeed)')
    expect(shader).toContain('texture2D(uNoise, uNoiseRect.xy + noiseUv * uNoiseRect.zw)')
    expect(shader).toContain('float strength = uNoiseStrength')
    expect(shader).toContain('fract(frameLocal + vec2((noise * 2.0 - 1.0) * strength))')
    expect(shader).toContain('frameRect.xy + clamp(frameLocal, 0.0, 1.0) * frameRect.zw')
  })

  it('keeps the first pulse and repeat cadence distinct with frame-local animated noise', async () => {
    const noise = { texture: 8, rect: [0, 0, 1, 1], speed: [0, -.25], offset: [0, -.5],
      strength: .25, strengthCurve: { keys: [[0, 1, -1, -1], [1, 0, 0, 0]], hold: [0, 0] } }
    const pulse = { ...sprite, start: .1, end: .2, singleLoop: { gap: 3, finish: 99 }, nativeLife: true, softDepthSlope: 1,
      axes: 'z', nativeRotation: [0, 0, 0], stretchSpeed: 1, basis: [0, 0, 0, 1], noise }
    const scene = new THREE.Group()
    scene.userData.ambientSprites = [pulse, { ...pulse, singleLoop: { gap: 1, finish: 99 } },
      { ...pulse, noise: { ...noise, strengthCurve: {} } }, { ...pulse, axes: 'camera' }]
    const { materials, group } = await buildAmbientSprites({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(materials).toHaveLength(1)
    const [material] = materials
    expect(material.defines).toMatchObject({ STRETCH_SINGLE: 1, SINGLE_LOOP: 1, SPRITE_NOISE: 1 })
    expect(material.uniforms.uPulse.value.toArray().map((x: number) => Math.round(x * 60))).toEqual([7, 194, 187, 5940])
    expect(material.uniforms.uNoiseOffset.value.toArray()).toEqual([0, -.5])
    expect(material.uniforms.uSegmentNoise.value[1].y).toBe(0)
    expect(material.fragmentShader).toContain('segmentedNoise(vAge / uLife)')
    const active = (t: number) => {
      material.uniforms.uTime.value = t
      return isSoftParticleActive(material)
    }
    expect([.1, 7 / 60, 2.2, 194 / 60, 5.3, 6.4, 99.99, 3.3].map(active))
      .toEqual([false, true, false, true, false, true, false, true])
    disposeObject3D(group)
  })

  it('converges variable size-ramp lengths onto fixed-capacity uniform arrays with count uniforms', async () => {
    const keys16 = Array.from({ length: 16 }, (_, i) => [i / 15, 1 + i / 16, 0, 0])
    const keys3 = Array.from({ length: 3 }, (_, i) => [i / 2, 1 + i / 3, 0, 0])
    const scene = new THREE.Group()
    scene.userData.ambientSprites = [
      { ...sprite, sizeRamp: [keys16, keys16] },
      { ...sprite, sizeRamp: [keys3, keys16] },
    ]
    const loaded = await buildAmbientSprites({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(loaded.materials).toHaveLength(2)
    expect(loaded.materials[0].uniforms.uSizeRampX.value).toHaveLength(64)
    expect(loaded.materials[0].uniforms.uSizeRampXCount.value).toBe(16)
    expect(loaded.materials[0].uniforms.uSizeRampYCount.value).toBe(16)
    expect(loaded.materials[1].uniforms.uSizeRampXCount.value).toBe(3)
    expect(loaded.materials[0].vertexShader).toContain('uSizeRampX[64]')
    expect(loaded.materials[0].vertexShader).toContain('uSizeRampY[64]')
    expect(loaded.materials[0].vertexShader).toBe(loaded.materials[1].vertexShader)
  })

  it('keeps a 32-frame atlas with 64-key size and 8-key alpha curves', async () => {
    const frames = Array.from({ length: 32 }, (_, i) => [i / 32, 0, 1 / 32, 1, 0, 0, 1, 1])
    const sizeKeys = Array.from({ length: 64 }, (_, i) => [i / 63, 1 + i / 64, 0, 0])
    const alphaKeys = Array.from({ length: 8 }, (_, i) => [i / 7, 1, 0, 0])
    const scene = new THREE.Group()
    scene.userData.ambientSprites = [{
      ...sprite, frames, sizeRamp: [sizeKeys, sizeKeys], alphaRamp: alphaKeys, alphaSteps: 0,
    }]
    const loaded = await buildAmbientSprites({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(loaded.materials).toHaveLength(1)
    const material = loaded.materials[0]
    expect(material.uniforms.uSizeRampX.value).toHaveLength(64)
    expect(material.uniforms.uAlphaRamp.value).toHaveLength(8)
    expect(material.vertexShader).toContain('uSizeRampX[64]')
    expect(material.vertexShader).toContain('uAlphaRamp[8]')
    expect(material.uniforms.uFrameData.value.image).toMatchObject({ width: 64, height: 2 })
    expect(material.userData.curveBudgetDropped).toBeUndefined()
  })

  it('keeps 64-frame atlases and long curves out of the vertex uniform arrays', async () => {
    const frames = Array.from({ length: 64 }, (_, i) => [i / 64, 0, 1 / 64, 1, 0, 0, 1, 1])
    const sizeKeys = Array.from({ length: 64 }, (_, i) => [i / 63, 1 + i / 64, 0, 0])
    const alphaKeys = Array.from({ length: 8 }, (_, i) => [i / 7, 1, 0, 0])
    const scene = new THREE.Group()
    scene.userData.ambientSprites = [{
      ...sprite, frames, sizeRamp: [sizeKeys, sizeKeys], alphaRamp: alphaKeys, alphaSteps: 0,
    }]
    const loaded = await buildAmbientSprites({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(loaded.materials).toHaveLength(1)
    const material = loaded.materials[0]
    // Frame rects and trims are sampled from the 64x2 texture; the only large
    // uniform arrays left are the two 64-key size ramps and the 8-key alpha
    // ramp (136 vectors, no longer 264).
    expect(material.uniforms.uSizeRampX.value).toHaveLength(64)
    expect(material.uniforms.uAlphaRamp.value).toHaveLength(8)
    expect(material.uniforms.uAtlas).toBeUndefined()
    expect(material.uniforms.uTrim).toBeUndefined()
    expect(material.vertexShader).toContain('frameAt(frame, 1.0)')
    expect(material.vertexShader).toContain('frameAt(frame, 0.0)')
    expect(material.uniforms.uFrameData.value.image).toMatchObject({ width: 64, height: 2 })
    expect(material.userData.curveBudgetDropped).toBeUndefined()
  })

  it('degrades only the extreme segmented-alpha plus frame-speed combination', async () => {
    const sizeKeys = Array.from({ length: 64 }, (_, i) => [i / 63, 1 + i / 64, 0, 0])
    const keys = Array.from({ length: 64 }, (_, i) => [i / 63, 1, 0, 0])
    const hold = Array.from({ length: 64 }, () => 0)
    const scene = new THREE.Group()
    scene.userData.ambientSprites = [{
      ...sprite,
      frames: Array.from({ length: 8 }, (_, i) => [i / 8, 0, 1 / 8, 1, 0, 0, 1, 1]),
      sizeRamp: [sizeKeys, sizeKeys],
      alphaSegments: { keys, hold },
      frameSpeed: { keys, hold },
    }]
    const loaded = await buildAmbientSprites({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(loaded.materials).toHaveLength(1)
    const material = loaded.materials[0]
    // The size tables and both segmented-alpha + frame-speed table pairs are
    // counted conservatively (scalar hold arrays cost a full row per key);
    // both optional alpha tables fall back to scalar alpha while the 64-key
    // size curves and the 8-frame atlas are retained.
    expect(material.userData.curveBudgetDropped).toEqual(['frameSpeed', 'alphaSegments'])
    const parser = { getDependency: async (_type: string, _index: number) => new THREE.Texture() } as Parameters<typeof setupParticleEffects>[1]
    const effects = await setupParticleEffects(scene, parser)
    expect(effects?.partial).toBe(true)
    expect(effects?.roots[0].children).toHaveLength(1)
    disposeObject3D(scene)
    expect(material.defines.SIZE_KEYS).toBe(8)
    expect(material.uniforms.uSizeRampX.value).toHaveLength(64)
    expect(material.defines.ALPHA_SEGMENTS).toBe(0)
    expect(material.defines.FRAME_SPEED_KEYS).toBe(0)
  })

  it('retains Minigun alpha and hold flags in the compact size variant without truncating longer ramps', async () => {
    const keys = Array.from({ length: 59 }, (_, i) => [i / 58, i / 59, 0, 0])
    const hold = keys.map((_, i) => i % 2)
    const scene = new THREE.Group()
    scene.userData.ambientSprites = [6, 8, 9].map(count => ({
      ...sprite, sizeRamp: [keys.slice(0, count), keys.slice(0, 1)],
      colorRamp: [[0, 1, 1, 1]], alphaSegments: { keys, hold },
    }))
    const { materials } = await buildAmbientSprites({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(materials).toHaveLength(3)
    for (const [i, material] of materials.slice(0, 2).entries()) {
      expect(material.userData.curveBudgetDropped).toBeUndefined()
      expect(material.uniforms.uSizeRampX.value).toHaveLength(8)
      expect(material.uniforms.uSizeRampXCount.value).toBe(i ? 8 : 6)
      expect(material.uniforms.uSizeRampYCount.value).toBe(1)
      expect(material.vertexShader).toContain('uSizeRampY[8]')
      expect(material.uniforms.uSegmentAlpha.value.map((v: THREE.Vector4) => v.toArray())).toEqual(keys)
      expect(material.uniforms.uSegmentHold.value).toEqual(hold)
    }
    expect(materials[2].userData.curveBudgetDropped).toEqual(['alphaSegments'])
    expect(materials[2].uniforms.uSizeRampXCount.value).toBe(9)
    expect(materials[2].uniforms.uSizeRampX.value).toHaveLength(64)
  })

  it('counts segmented-alpha hold rows conservatively at the budget boundary', async () => {
    const sizeKeys = Array.from({ length: 64 }, (_, i) => [i / 63, 1 + i / 64, 0, 0])
    const keys = Array.from({ length: 63 }, (_, i) => [i / 62, 1, 0, 0])
    const hold = Array.from({ length: 63 }, () => 0)
    const scene = new THREE.Group()
    scene.userData.ambientSprites = [{
      ...sprite,
      frames: Array.from({ length: 8 }, (_, i) => [i / 8, 0, 1 / 8, 1, 0, 0, 1, 1]),
      sizeRamp: [sizeKeys, sizeKeys],
      alphaSegments: { keys, hold },
    }]
    const loaded = await buildAmbientSprites({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    expect(loaded.materials).toHaveLength(1)
    const material = loaded.materials[0]
    // 128 size + 63 keys + 63 hold rows + scalar alpha + 64-vector reserve exceeds 256;
    // dropping the segmented table keeps the size curves visible.
    expect(material.userData.curveBudgetDropped).toEqual(['alphaSegments'])
    expect(material.uniforms.uSizeRampX.value).toHaveLength(64)
    expect(material.defines.ALPHA_SEGMENTS).toBe(0)
  })

  it('keeps the authored eight-key alpha-ramp contract while size ramps grow', async () => {
    const keys = Array.from({ length: 8 }, (_, i) => [i / 7, 1, 0, 0])
    const make = async (alphaRamp: number[][]) => {
      const scene = new THREE.Group()
      scene.userData.ambientSprites = [{ ...sprite, alphaRamp, alphaSteps: 0 }]
      return buildAmbientSprites({ scene, parser: { getDependency: async () => new THREE.Texture() } })
    }
    expect((await make(keys)).materials).toHaveLength(1)
    expect((await make([...keys, [1, 1, 0, 0]])).materials).toHaveLength(0)
  })

  it('carries every authored atlas frame with its own trim for blend-next-frame', () => {
    const multiFrame = {
      ...sprite,
      frames: [
        [0.0, 0.0, 0.25, 0.5, 0.05, 0.1, 0.2, 0.4],
        [0.25, 0.0, 0.25, 0.5, 0.3, 0.1, 0.2, 0.4],
        [0.5, 0.0, 0.25, 0.5, 0.55, 0.1, 0.2, 0.4],
      ],
    }
    const material = makeSpriteMaterial(spriteEntry(multiFrame), new THREE.Texture())
    expect(material.uniforms.uFrameCount.value).toBe(3)
    expect(material.defines.FRAME_COUNT).toBeUndefined()
    const data = material.uniforms.uFrameData.value.image.data as Float32Array
    const rect = (index: number) => Array.from(data.slice(index * 4, index * 4 + 4))
    const trim = (index: number) => Array.from(data.slice(64 * 4 + index * 4, 64 * 4 + index * 4 + 4))
    expect(rect(0)).toEqual([0, 0, 0.25, 0.5])
    expect(rect(2)).toEqual([0.5, 0, 0.25, 0.5])
    expect(trim(1).map((value) => expect.closeTo(value, 6))).toEqual([0.3, 0.1, 0.2, 0.4])
    expect(material.uniforms.uFps.value).toBe(15)
    expect(material.uniforms.uBlendFrames.value).toBe(1)
    expect(material.vertexShader).toContain('cropUv(corner, trim)')
    expect(material.vertexShader).toContain('cropUv(corner, nextTrim)')
    expect(material.vertexShader).toContain('blendFrames ? corner : trim.xy')
    expect(material.fragmentShader).toContain('return vec4(0.0)')
    expect(material.fragmentShader).toContain('sampleFrame(vNextUv, vNextCrop, vNextFrameRect)')
    // Playback is a pure function of uTime: the render loop assigns the clock,
    // pause freezes it, and rewinding to an earlier value rewinds every layer.
    material.uniforms.uTime.value = 2.5
    expect(material.uniforms.uTime.value).toBe(2.5)
  })

  it('prefetches unique textures, registers texture dependencies, and aborts cleanly when stale', async () => {
    const scene = new THREE.Group()
    scene.userData.ambientSprites = [sprite, { ...sprite, texture: 8 }]
    const tex7 = new THREE.Texture()
    const tex8 = new THREE.Texture()
    const dispose7 = vi.spyOn(tex7, 'dispose')
    let resolve8!: (t: THREE.Texture) => void
    const pending8 = new Promise<THREE.Texture>(resolve => { resolve8 = resolve })
    const getDependency = vi.fn((_k: string, id: number) => id === 7 ? Promise.resolve(tex7) : pending8)
    let stale = false
    const onProgress = vi.fn(() => { stale = true })
    const task = buildAmbientSprites({ scene, parser: { getDependency } }, null, { stale: () => stale, onProgress })
    await Promise.resolve()
    expect(getDependency.mock.calls).toEqual([['texture', 7], ['texture', 8]])
    resolve8(tex8)
    const built = await task
    expect(onProgress).toHaveBeenCalledTimes(1)
    expect(built.materials).toHaveLength(0)
    expect(built.group.children).toHaveLength(0)
    disposeObject3D(scene)
    expect(dispose7).toHaveBeenCalledTimes(1)
  })
})

it('samples legacy sprite displacement on the prewarmed clock even with an omitted offset', async () => {
  const scene = new THREE.Group()
  scene.userData.ambientSprites = [{ ...sprite, duration: 2, end: 2, prewarm: .75,
    follow: { step: .5, keys: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0], [4, 0, 0]] } }]
  const { materials, group } = await buildAmbientSprites({ scene, parser: { getDependency: async () => new THREE.Texture() } })
  const valueAt = (time: number) => {
    materials[0].uniforms.uTime.value = time
    const node = group.children[0]
    node.onBeforeRender(...([] as unknown as Parameters<typeof node.onBeforeRender>))
    return materials[0].uniforms.uFollowOffset.value.x
  }
  expect([0, .25, 1.25, .25, 0].map(valueAt)).toEqual([1.5, 2, 0, 2, 1.5])
  disposeObject3D(group)
})
