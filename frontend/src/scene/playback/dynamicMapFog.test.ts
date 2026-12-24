import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createMapEffectClock, replayMapTime } from './mapEffectClock.js'
import { createDynamicMapFog } from './dynamicMapFog.js'

const timeline = {
  countdownStart: 420,
  fogStart: [[0, -400], [90, -400], [120, -250], [150, -250], [180, -400], [210, -400], [240, -250]],
  fogEnd: [[0, 700], [90, 700], [120, 250], [150, 250], [180, 700], [210, 700], [240, 250]],
}
const lighting = {
  VERTEX_FOG: true, FOG_LINEAR: true, fogStart: -250, fogEnd: 700, fogLimit: 0.97,
  raw: { fogColor: [1.0062111616, 0.8699461818, 0.5974317193, 1] },
}

function compile(material: THREE.Material, shader: { vertexShader: string; fragmentShader: string }) {
  const payload = { ...shader, uniforms: {} as Record<string, THREE.IUniform> }
  material.onBeforeCompile(payload as Parameters<THREE.Material["onBeforeCompile"]>[0], {} as THREE.WebGLRenderer)
  return payload
}

describe('dynamic map fog', () => {
  it('uses static lighting before confirmed battle, samples authored keys, and rewinds on seek', () => {
    const fog = createDynamicMapFog(timeline, lighting)!
    const material = new THREE.MeshLambertMaterial()
    fog.bind(new THREE.Mesh(new THREE.BoxGeometry(), material))
    const shader = compile(material, THREE.ShaderLib.lambert)
    const range = () => shader.uniforms.uMapFogRange.value.toArray()
    const periods = [{ period: 2, clock: 20 }, { period: 3, clock: 50 }]
    expect(range()).toEqual([-250, 700])
    fog.update(replayMapTime(49, periods))
    expect(range()).toEqual([-250, 700])
    fog.update(replayMapTime(50, periods))
    expect(range()).toEqual([-400, 700])
    fog.update(replayMapTime(155, periods))
    expect(range()).toEqual([-325, 475])
    fog.update(replayMapTime(1000, periods))
    expect(range()).toEqual([-250, 250])
    fog.update(replayMapTime(125, periods))
    expect(range()).toEqual([-400, 700])
    fog.update(replayMapTime(155, [{ period: 2, clock: 20 }]))
    expect(range()).toEqual([-250, 700])
    fog.update(createMapEffectClock().preview(1, 105))
    expect(range()).toEqual([-325, 475])
    expect(shader.vertexShader).toContain('length(distanceFromCamera)')
    expect(shader.vertexShader).toContain('vMapFog = mapFogAmount(mvPosition.xyz);')
    expect(shader.fragmentShader).toContain('#include <colorspace_fragment>\ngl_FragColor.rgb = mix')
    expect(shader.uniforms.uMapFogLimit.value).toBe(0.97)
    expect(shader.uniforms.uMapFogColor.value.toArray()).toEqual(lighting.raw.fogColor.slice(0, 3))
    fog.dispose()
  })

  it('samples the corrected countdown and restores the previous fog on rewind', () => {
    const fog = createDynamicMapFog(timeline, lighting)!
    const material = new THREE.MeshLambertMaterial()
    fog.bind(new THREE.Mesh(new THREE.BoxGeometry(), material))
    const { uniforms } = compile(material, THREE.ShaderLib.lambert)
    const periods = [
      { period: 3, clock: 30, remaining_s: 420 },
      { period: 3, clock: 100, remaining_s: 315 },
      { period: 3, clock: 130, remaining_s: NaN },
    ]
    const range = (time: number) => {
      fog.update(replayMapTime(time, periods))
      return uniforms.uMapFogRange.value.toArray()
    }
    expect(range(99)).toEqual([-400, 700])
    expect(range(100)).toEqual([-325, 475])
    expect(range(115)).toEqual([-250, 250])
    expect(range(130)).toEqual([-250, 700])
    expect(range(100)).toEqual([-325, 475])
    expect(range(29)).toEqual([-250, 700])
    fog.dispose()
  })

  it('requires an exported linear fog profile with a valid interval at every key', () => {
    expect(createDynamicMapFog(undefined, lighting)).toBeNull()
    expect(createDynamicMapFog(timeline, { ...lighting, FOG_ATMOSPHERE: true })).toBeNull()
    expect(createDynamicMapFog(timeline, { ...lighting, raw: {} })).toBeNull()
    expect(createDynamicMapFog({ ...timeline, fogStart: [[0, 750]] }, lighting)).toBeNull()
    expect(createDynamicMapFog({ ...timeline, fogEnd: [[0, 700], [90, 500], [90, 450]] }, lighting)).toBeNull()
    expect(createDynamicMapFog({ ...timeline, fogEnd: [[0, 700], [421, 450]] }, lighting)).toBeNull()
  })

  it.each([
    ['alpha', 'mix(gl_FragColor.rgb, uMapFogColor, vMapFog)'],
    ['additive', 'gl_FragColor.rgb *= 1.0 - vMapFog'],
    ['rgb-add', 'gl_FragColor.rgb *= 1.0 - vMapFog'],
    ['premultiplied', 'uMapFogColor * gl_FragColor.a'],
    ['fuse-add', 'mix(gl_FragColor.rgb, uMapFogColor, vMapFog)'],
    ['multiply', 'mix(gl_FragColor.rgb, vec3(1.0), vMapFog)'],
  ])('uses the blend identity for %s particles', (blend, expression) => {
    const fog = createDynamicMapFog(timeline, lighting)!
    const material = new THREE.ShaderMaterial({
      vertexShader: 'void main() { vec4 center = vec4(0.0);\n// @mapFogView center.xyz\n}',
      fragmentShader: `void main() { gl_FragColor = vec4(0.0);\n// @mapFogColor ${blend}\n}`,
    })
    fog.bind(new THREE.Mesh(new THREE.BoxGeometry(), material))
    const shader = compile(material, material)
    expect(shader.fragmentShader).toContain(expression)
    expect(shader.fragmentShader).not.toContain('@mapFogColor')
    fog.dispose()
  })

  it('honors an explicit particle-layer fog opt-out', () => {
    const fog = createDynamicMapFog(timeline, lighting)!
    const material = new THREE.ShaderMaterial({ userData: { mapFog: false },
      vertexShader: 'void main() { vec4 center = vec4(0.0);\n// @mapFogView center.xyz\n}',
      fragmentShader: 'void main() { gl_FragColor = vec4(0.0);\n// @mapFogColor rgb-add\n}',
    })
    fog.bind(new THREE.Mesh(new THREE.BoxGeometry(), material))
    expect(compile(material, material).uniforms).toEqual({})
    fog.dispose()
  })

  it('patches only marked custom shaders and restores the prior compile hook on teardown', () => {
    const fog = createDynamicMapFog(timeline, lighting)!
    const custom = {
      vertexShader: 'void main() { vec4 center = vec4(0.0);\n// @mapFogView center.xyz\n}',
      fragmentShader: 'void main() { gl_FragColor = vec4(1.0);\n// @mapFogColor\n}',
    }
    const material = new THREE.ShaderMaterial(custom)
    const oldHook = vi.fn()
    material.onBeforeCompile = oldHook
    material.customProgramCacheKey = () => 'previous'
    const untouched = new THREE.ShaderMaterial()
    const root = new THREE.Group()
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), material), new THREE.Mesh(new THREE.BoxGeometry(), untouched))
    fog.bind(root)
    fog.bind(root)
    const shader = compile(material, custom)
    expect(oldHook).toHaveBeenCalledTimes(1)
    expect(shader.vertexShader).toContain('vMapFog = mapFogAmount(center.xyz);')
    expect(shader.fragmentShader).toContain('mix(gl_FragColor.rgb, uMapFogColor, vMapFog)')
    expect(material.customProgramCacheKey()).toBe('previous|dynamic-map-fog')
    expect(compile(untouched, untouched).uniforms).toEqual({})
    fog.dispose()
    expect(material.onBeforeCompile).toBe(oldHook)
    expect(material.customProgramCacheKey()).toBe('previous')
    expect(compile(material, custom).uniforms).toEqual({})
  })
})
