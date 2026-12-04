import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { animationOf, ANIMATION_DEFAULTS, combineCamoScale, resolvedMask, resolveLooks, vehicleTextureScale } from './projectedPaint.js'

const composedShader = () => ({
  uniforms: {} as Record<string, unknown>,
  vertexShader: '#include <uv_vertex>\nvoid main() {}',
  fragmentShader: THREE.ShaderLib.standard.fragmentShader,
})

describe('camo animation field merge', () => {
  it('defaults aniCamo properties to the client constructor values', () => {
    const animation = animationOf({ isAnimated: true })
    expect(animation?.params).toEqual({ ...ANIMATION_DEFAULTS, isAnimated: true })
    expect(animation?.supported).toBe(true)
    expect(animationOf(undefined)).toBeNull()
  })

  it('merges overrides field-by-field and keeps explicit overrides', () => {
    const merged = resolveLooks({
      animation: { isAnimated: true, middle: 0.9, smooth: 0.2 },
      override: { ussr: { animation: { middle: 0.95 }, override: { 'IS-4': { animation: { aniMask: false } } } } },
    }, 'ussr:IS-4')
    const animation = animationOf(merged.animation)
    expect(animation?.params).toMatchObject({ isAnimated: true, middle: 0.95, smooth: 0.2, aniMask: false })
  })

  it('marks unknown keys and non-finite numbers as unsupported and fails closed', () => {
    expect(animationOf({ isAnimated: true, newClientField: 1 })?.supported).toBe(false)
    expect(animationOf({ isAnimated: true, smooth: 0 })?.supported).toBe(false)
    expect(animationOf({ isAnimated: true, width: Number.NaN })?.supported).toBe(false)
    expect(animationOf([1, 2] as unknown as Record<string, unknown>)?.supported).toBe(false)
  })
})

describe('camo coordinate scale', () => {
  it('multiplies the look scale by the vehicle material decalTileCoordScale', () => {
    const scale = combineCamoScale([0.490272, 0.490272], [5, 5])
    expect(scale[0]).toBeCloseTo(2.45136, 6)
    expect(scale[1]).toBeCloseTo(2.45136, 6)
    expect(combineCamoScale([0.9, 0.45], [1, 2])).toEqual([0.9, 0.9])
  })

  it('multiplies all three factors, including the per-part textureTransform', () => {
    const scale = combineCamoScale(combineCamoScale([0.514493, 0.514493], [5, 5]), [1.4, 1.4])
    expect(scale[0]).toBeCloseTo(3.601451, 6)
    expect(scale[1]).toBeCloseTo(3.601451, 6)
  })

  it('resolves the part textureTransform scale and treats disabled/missing parts as identity', () => {
    const gun = new THREE.Object3D()
    gun.name = 'gun_02'
    const mask = new THREE.Object3D()
    mask.name = 'gun_02_mask'
    gun.add(mask)
    const mesh = new THREE.Mesh()
    gun.add(mesh)
    const transforms = {
      hull: { scale: [1.4, 1.3] as [number, number] },
      gun_02: { scale: [1.2, 1.2] as [number, number], enabled: true },
      gun_02_mask: { scale: [2, 2] as [number, number], enabled: false },
    }
    expect(vehicleTextureScale(mesh, transforms)).toEqual([1.2, 1.2])
    expect(vehicleTextureScale(mask, transforms)).toEqual([1, 1])
    expect(vehicleTextureScale(new THREE.Object3D(), transforms)).toEqual([1, 1])
    expect(vehicleTextureScale(mesh, undefined)).toEqual([1, 1])
    expect(vehicleTextureScale(mesh, { gun_02: { scale: [Number.NaN, 1] } })).toBeNull()
    expect(vehicleTextureScale(mesh, { gun_02: { enabled: false } })).toEqual([1, 1])
  })
})

describe('projected camo coverage mask', () => {
  const decal = { file: 'masks/decal.png', pngChannel: 'R' as const }
  const pbr = { file: 'masks/pbr.png', pngChannel: 'R' as const }

  it('uses the PBR maskMap for coverage after the decalmask gate', () => {
    const resolved = resolvedMask([{
      name: 'Super_Conqueror_mtr',
      masks: { maskMap: pbr, decalmask: decal },
      decalTileCoordScale: [2, 3],
    }], 'Super_Conqueror_mtr')
    expect(resolved).toEqual({ mask: pbr, pbr: true, decalTileCoordScale: [2, 3] })
  })

  it('skips materials that have only the PBR maskMap (tracks, wheels, style parts)', () => {
    // Client 0x8652b5: no `decalmask` property -> camouflage is not applied.
    // Super Conqueror's track maskMap.r is 255 everywhere, so using it painted
    // the whole track.
    const rows = [{ name: 'Super_Conqueror_track_mtr', masks: { maskMap: pbr } }]
    expect(resolvedMask(rows, 'Super_Conqueror_track_mtr')).toBeNull()
  })

  it('keeps legacy materials (decalmask only) on the legacy path', () => {
    const resolved = resolvedMask([{ name: 'T_34_mtr', masks: { decalmask: { file: 'masks/decal-a.png', pngChannel: 'A' } } }], 'T_34_mtr')
    expect(resolved).toEqual({
      mask: { file: 'masks/decal-a.png', pngChannel: 'A' },
      pbr: false,
      decalTileCoordScale: [1, 1],
    })
  })

  it('ignores non-paintable instances sharing a merged GLB material name', () => {
    // J29_Ju_Nu_BP: 70 material instances declare decalmask, 3 do not; the
    // GLB merges them under one material name, so the paintable instances win.
    const rows = [
      { name: 'Ju_Nu_BP_mtr', masks: { maskMap: pbr, decalmask: decal } },
      { name: 'Ju_Nu_BP_mtr', masks: { maskMap: pbr } },
    ]
    expect(resolvedMask(rows, 'Ju_Nu_BP_mtr')).toEqual({ mask: pbr, pbr: true, decalTileCoordScale: [1, 1] })
  })

  it('fails closed on an invalid decalmask channel or disagreeing duplicate rows', () => {
    expect(resolvedMask([{ name: 'x', masks: { decalmask: { file: 'masks/decal.png', pngChannel: null } } }], 'x')).toBeNull()
    expect(resolvedMask([
      { name: 'x', masks: { decalmask: decal } },
      { name: 'x', masks: { decalmask: { file: 'masks/other.png', pngChannel: 'R' } } },
    ], 'x')).toBeNull()
  })
})

describe('pulse shader assembly', () => {
  it('emits the client pulse window and sRGB addition for PBR meshes', async () => {
    const { buildPaint } = await import('./projectedPaint.js')
    const pulse = {
      params: { ...ANIMATION_DEFAULTS, isAnimated: true, aniAmplitude: 0.2, speed: 3, middle: 0.95, width: 0.2, smooth: 0.5, power: 2, waveLength: 5, waveSpeed: 1, aniMask: false },
      phase: [0, 1, 0, -1.855] as [number, number, number, number],
    }
    const material = buildPaint(new THREE.MeshStandardMaterial(), new THREE.Texture(), new THREE.Texture(),
      'R', [1, 1], 1, pulse, true, { value: 0 })
    const shader = composedShader()
    material.onBeforeCompile!(shader as never, null as never)
    expect(shader.uniforms.wotbCamoTime).toBeDefined()
    expect((shader.uniforms.wotbCamoPhase as { value: THREE.Vector4 }).value.toArray()).toEqual(pulse.phase)
    // pulse constants are per-material uniforms, not inlined source
    expect((shader.uniforms.wotbCamoPulseA as { value: THREE.Vector4 }).value.toArray()).toEqual([0.2, 3, 0.95, 0.2])
    expect((shader.uniforms.wotbCamoPulseB as { value: THREE.Vector4 }).value.toArray()).toEqual([0.5, 2, 5, 1])
    // vertex window matches pbr-vp.sl 270-276
    expect(shader.vertexShader).toContain('wotbCamoPulseA.x * sin(wotbCamoTime * wotbCamoPulseA.y)')
    expect(shader.vertexShader).toContain('(wotbCamoPulseA.z - 0.5 * wotbCamoPulseA.w + wotbWindow - wotbCamoPulseB.x) * vWotbCamoZ')
    expect(shader.vertexShader).toContain('dot(wotbCamoPhase, vec4(position, 1.0))')
    expect(shader.vertexShader).toContain('(wotbCamoPulseA.z + 0.5 * wotbCamoPulseA.w + wotbWindow) * vWotbCamoZ')
    // fragment: sRGB-space addition before linear conversion, tile-alpha mask default
    expect(shader.fragmentShader).toContain('wotbSrgbToLinear(wotbCamoPattern)')
    expect(shader.fragmentShader).not.toContain('clamp(wotbCamoPattern, 0.0, 1.0)')
    // Saturate the mixed linear albedo before diffuse and specular lighting.
    expect(shader.fragmentShader).toMatch(/mix\(diffuseColor\.rgb, wotbSrgbToLinear\(wotbCamoPattern\), wotbCamoCoverage\);[\s\S]*diffuseColor\.rgb = clamp\(diffuseColor\.rgb, 0\.0, 1\.0\);\s*#include <lights_physical_fragment>/)
    // default (no aniMask): animMask follows the vehicle coverage (pbr-fp.sl 376-380)
    expect(shader.fragmentShader).toContain('wotbCamoAnimMask = wotbCamoCoverage;')
    expect(shader.fragmentShader).toContain('clamp(wotbCamoTexel.a * wotbCamoStrength * wotbCamoAlpha, 0.0, 1.0)')
  })

  it('adds the legacy pulse after lighting and aniMask switches mask semantics', async () => {
    const { buildPaint } = await import('./projectedPaint.js')
    const pulse = {
      params: { ...ANIMATION_DEFAULTS, isAnimated: true, aniMask: true, smooth: 0.3, speed: 1, aniAmplitude: 0.5, middle: 0.5, width: 0.1, power: 1, waveLength: 1, waveSpeed: 2 },
      phase: [0, 1, 0, 0] as [number, number, number, number],
    }
    const material = buildPaint(new THREE.MeshStandardMaterial(), new THREE.Texture(), new THREE.Texture(),
      'R', [1, 1], 1, pulse, false, { value: 0 })
    const shader = composedShader()
    material.onBeforeCompile!(shader as never, null as never)
    // legacy animMask = tile.a * coverage, coverage = vehicle mask only (lit-materials-fp.sl 326-330)
    expect(shader.fragmentShader).toContain('wotbCamoAnimMask = wotbCamoTexel.a * wotbCamoCoverage;')
    expect(shader.fragmentShader).toContain('wotbCamoCoverage = clamp(wotbCamoStrength * wotbCamoAlpha, 0.0, 1.0);')
    expect(shader.fragmentShader).not.toContain('diffuseColor.rgb = clamp(diffuseColor.rgb, 0.0, 1.0);')
    expect(shader.fragmentShader).toMatch(/outgoingLight \+= wotbCamoEmission;[\s\S]*#include <opaque_fragment>/)
  })

  it('keeps the tank base normal map for the UDN blend', async () => {
    const { buildPaint } = await import('./projectedPaint.js')
    const baseNormal = new THREE.Texture()
    const camoNormal = new THREE.Texture()
    const source = new THREE.MeshStandardMaterial()
    source.normalMap = baseNormal
    source.normalScale.set(1, -1)
    const material = buildPaint(source, new THREE.Texture(), new THREE.Texture(),
      'R', [0.5, 0.5], 1, null, true, { value: 0 }, { normal: camoNormal, normalBlend: 1 })
    expect(material.normalMap).toBe(baseNormal)
    expect(material.normalScale.toArray()).toEqual([1, -1])
    const shader = composedShader()
    material.onBeforeCompile!(shader as never, null as never)
    expect((shader.uniforms.wotbCamoNormal as { value: THREE.Texture }).value).toBe(camoNormal)
  })

  it('binds decal normal and RM maps only for PBR materials', async () => {
    const { buildPaint } = await import('./projectedPaint.js')
    const maps = { normal: new THREE.Texture(), rm: new THREE.Texture() }
    for (const pbr of [false, true]) {
      const material = buildPaint(new THREE.MeshStandardMaterial(), new THREE.Texture(), new THREE.Texture(),
        'R', [1, 1], 1, null, pbr, { value: 0 }, maps)
      const shader = composedShader()
      material.onBeforeCompile!(shader as never, null as never)
      expect(material.normalMap).toBe(pbr ? maps.normal : null)
      expect(shader.uniforms.wotbCamoNormal).toEqual(pbr ? { value: maps.normal } : undefined)
      expect(shader.uniforms.wotbCamoRm).toEqual(pbr ? { value: maps.rm } : undefined)
    }
  })

  it('keeps the static path free of pulse uniforms', async () => {
    const { buildPaint } = await import('./projectedPaint.js')
    const material = buildPaint(new THREE.MeshStandardMaterial(), new THREE.Texture(), new THREE.Texture(),
      'R', [1, 1], 1, null, true, { value: 0 })
    const shader = composedShader()
    material.onBeforeCompile!(shader as never, null as never)
    expect(shader.uniforms.wotbCamoTime).toBeUndefined()
    expect(shader.vertexShader).not.toContain('wotbCamoPhase')
    expect(shader.fragmentShader).toContain('mix(diffuseColor.rgb, wotbCamoTexel.rgb')
    expect(shader.fragmentShader).toContain('diffuseColor.rgb = clamp(diffuseColor.rgb, 0.0, 1.0);')
  })
})

describe('shader program cache key', () => {
  const pulse = (overrides: Record<string, number | boolean>) => ({
    params: { ...ANIMATION_DEFAULTS, isAnimated: true, ...overrides },
    phase: [0, 1, 0, 0] as [number, number, number, number],
  })

  it('lets different pulse constants share a program while keeping their own uniforms', async () => {
    const { buildPaint } = await import('./projectedPaint.js')
    const first = buildPaint(new THREE.MeshStandardMaterial(), new THREE.Texture(), new THREE.Texture(),
      'R', [1, 1], 1, pulse({ middle: 0.25, speed: 1, width: 0.3 }), true, { value: 0 })
    const second = buildPaint(new THREE.MeshStandardMaterial(), new THREE.Texture(), new THREE.Texture(),
      'R', [1, 1], 1, pulse({ middle: 0.75, speed: 9, width: 0.8 }), true, { value: 0 })
    // Same code-shaping flags -> same program; numbers must not leak across materials.
    expect(first.customProgramCacheKey()).toBe(second.customProgramCacheKey())
    const firstShader = composedShader()
    const secondShader = composedShader()
    first.onBeforeCompile!(firstShader as never, null as never)
    second.onBeforeCompile!(secondShader as never, null as never)
    expect((firstShader.uniforms.wotbCamoPulseA as { value: THREE.Vector4 }).value.toArray()).toEqual([0.5, 1, 0.25, 0.3])
    expect((secondShader.uniforms.wotbCamoPulseA as { value: THREE.Vector4 }).value.toArray()).toEqual([0.5, 9, 0.75, 0.8])
    expect(firstShader.vertexShader).not.toContain('0.25000000')
    expect(firstShader.vertexShader).not.toContain('9.00000000')
  })

  it('keeps aniMask branches on distinct program keys', async () => {
    const { buildPaint } = await import('./projectedPaint.js')
    const masked = buildPaint(new THREE.MeshStandardMaterial(), new THREE.Texture(), new THREE.Texture(),
      'R', [1, 1], 1, pulse({ aniMask: true }), true, { value: 0 })
    const coverage = buildPaint(new THREE.MeshStandardMaterial(), new THREE.Texture(), new THREE.Texture(),
      'R', [1, 1], 1, pulse({ aniMask: false }), true, { value: 0 })
    expect(masked.customProgramCacheKey()).not.toBe(coverage.customProgramCacheKey())
  })
})

describe('projected camo extras', () => {
  it('applies authored tint, decal UV transform and emissive color', async () => {
    const { buildPaint } = await import('./projectedPaint.js')
    const material = buildPaint(new THREE.MeshStandardMaterial(), new THREE.Texture(), new THREE.Texture(),
      'R', [0.5, 0.5], 1, null, true, { value: 0 }, undefined, {
        tint: [0.8, 0.8, 0.8, 0.9],
        decalTint: [1.3, 1.3, 1.3, 1],
        tileScale: [2, 3],
        tileShear: [0.1, 0.2],
        tileOffset: [0.5, -0.25],
        tileRotation: Math.PI / 2,
        emission: [1, 0, 0],
        emissionAlpha: true,
      })
    const shader = composedShader()
    material.onBeforeCompile!(shader as never, null as never)
    expect(material.customProgramCacheKey()).toContain(':pbr')
    expect(material.customProgramCacheKey()).toContain(':e')
    expect((shader.uniforms.wotbCamoTint as { value: THREE.Vector4 }).value.toArray()).toEqual([0.8, 0.8, 0.8, 0.9])
    expect((shader.uniforms.wotbCamoDecalTint as { value: THREE.Vector4 }).value.toArray()).toEqual([1.3, 1.3, 1.3, 1])
    expect((shader.uniforms.wotbCamoTileRotation as { value: number }).value).toBeCloseTo(Math.PI / 2)
    expect((shader.uniforms.wotbCamoTileOffset as { value: THREE.Vector2 }).value.toArray()).toEqual([0.5, -0.25])
    expect((shader.uniforms.wotbCamoEmission as { value: THREE.Vector3 }).value.toArray()).toEqual([1, 0, 0])
    // Decal layer tint multiplies the sampled tile, matching lit-materials-fp.sl:289.
    expect(shader.fragmentShader).toContain('wotbCamoTexel *= wotbCamoDecalTint;')
    // albedoFlatColor tints the base albedo before the decal blend (flatColor).
    expect(shader.fragmentShader).toContain('diffuseColor.rgb *= wotbCamoTint.rgb;')
    expect(shader.fragmentShader).not.toContain('wotbCamoTexel *= wotbCamoTint;')
    // UV order: authored scale -> decalTileScale/shear/rotation -> offset, about (0.5, 0.5).
    expect(shader.fragmentShader).toContain('uv * wotbCamoScale - 0.5')
    expect(shader.fragmentShader).toContain('p *= wotbCamoTileScale;')
    expect(shader.fragmentShader).toContain('cos(wotbCamoTileRotation)')
    expect(shader.fragmentShader).toContain('p + wotbCamoTileOffset + 0.5')
    expect(shader.fragmentShader).toMatch(/outgoingLight \+= wotbCamoEmission \* \(wotbCamoStrength \* wotbCamoEmissionMask\);[\s\S]*#include <opaque_fragment>/)
  })
})

describe('projected PBR normal and RM maps', () => {
  it('binds linear maps and applies them through the vehicle mask coverage', async () => {
    const { buildPaint } = await import('./projectedPaint.js')
    const normal = new THREE.Texture()
    const rm = new THREE.Texture()
    const source = new THREE.MeshStandardMaterial()
    const material = buildPaint(source, new THREE.Texture(), new THREE.Texture(),
      'R', [0.5, 0.5], 1, null, true, { value: 0 }, { normal, normalBlend: 0.7, rm })
    // Without a tank base normal the decal map only establishes the tangent
    // frame; the stock normal contribution is disabled with normalScale 0.
    expect(material.normalMap).toBe(normal)
    expect(material.normalScale.toArray()).toEqual([0, 0])
    expect(material.customProgramCacheKey()).toContain(':n:r')
    const shader = composedShader()
    material.onBeforeCompile!(shader as never, null as never)
    expect(shader.uniforms.wotbCamoNormal).toBeDefined()
    expect((shader.uniforms.wotbCamoNormalBlend as { value: number }).value).toBe(0.7)
    expect(shader.uniforms.wotbCamoRm).toBeDefined()
    // Client UDN blend in tangent space (normal-blending.slh / pbr-fp.sl 405–416).
    expect(shader.fragmentShader).toContain('transpose(tbn) * normal')
    expect(shader.fragmentShader).toContain('wotbCamoBaseT.xy + wotbCamoNormalT.xy')
    expect(shader.fragmentShader).toContain('2.0 * wotbCamoBlend')
    expect(shader.fragmentShader).toContain('2.0 * (wotbCamoBlend - 0.5)')
    expect(shader.fragmentShader).not.toContain('normalize(mix(normal, normalize(tbn * wotbCamoNormalT)')
    // decode_dds reorders the dual-channel DXT5nm container to R=roughness, G=metallic.
    expect(shader.fragmentShader).toContain('wotbCamoRmTexel.r')
    expect(shader.fragmentShader).toContain('wotbCamoRmTexel.g')
    // The projected roughness drives the client reflection, and the
    // unpainted fragments retain the standard material's reflection.
    expect(shader.fragmentShader).toContain('clamp(roughnessFactor, 0.0, 1.0)')
    expect(shader.fragmentShader).toContain('if (wotbCamoCoverage > 0.0)')
    expect(shader.fragmentShader).toContain('clamp(-dot(nonPerturbedNormal, wotbReflection), 0.0, 1.0)')
    expect(shader.fragmentShader).toContain('getIBLRadiance(geometryViewDir, geometryNormal, material.roughness)')
    expect(shader.fragmentShader).not.toContain('wotbCamoRmTexel.a')
    // Static camo still defines the shared coverage used by the RM/normal blends.
    expect(shader.fragmentShader).toContain('float wotbCamoCoverage = clamp(wotbCamoTexel.a * wotbCamoStrength * wotbCamoAlpha')
    // The vehicle decal mask is sampled at the base UV, not the tiled decal UV
    // (pbr-fp.sl 308 / lit-materials-fp.sl 288).
    expect(shader.vertexShader).toContain('vWotbCamoMaskUv = uv;')
    expect(shader.fragmentShader).toContain('texture2D(wotbCamoCoverage, vWotbCamoMaskUv)')
    expect(shader.fragmentShader).not.toContain('texture2D(wotbCamoCoverage, vWotbCamoUv)')
  })
})
