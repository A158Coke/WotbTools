import * as THREE from 'three'
import { mapBattleStart } from './mapEffectClock.js'
import { isParticleBlend, type ParticleBlend } from './particleBlending.js'

type FogKey = readonly [seconds: number, value: number]
type FogPeriod = { period: number; clock: number }
type FogRange = readonly [start: number, end: number]

interface DynamicFogProfile {
  countdownStart: number
  fogStart: FogKey[]
  fogEnd: FogKey[]
  idle: FogRange
  color: THREE.Color
  limit: number
}

const viewMarker = '// @mapFogView '
const colorMarker = '// @mapFogColor'
const vertexPrelude = `uniform vec2 uMapFogRange;
uniform float uMapFogLimit;
varying float vMapFog;
float mapFogAmount(vec3 distanceFromCamera) {
  return clamp((length(distanceFromCamera) - uMapFogRange.x) / (uMapFogRange.y - uMapFogRange.x), 0.0, uMapFogLimit);
}`
const fragmentPrelude = 'uniform vec3 uMapFogColor;\nvarying float vMapFog;'
const fogBlend = 'gl_FragColor.rgb = mix(gl_FragColor.rgb, uMapFogColor, vMapFog);'
const fogMultiply = 'gl_FragColor.rgb *= 1.0 - vMapFog;'
const particleFogBlend: Record<ParticleBlend, string> = {
  alpha: fogBlend,
  additive: fogMultiply,
  'rgb-add': fogMultiply,
  'fuse-add': fogBlend,
  premultiplied: 'gl_FragColor.rgb = mix(gl_FragColor.rgb, uMapFogColor * gl_FragColor.a, vMapFog);',
  multiply: 'gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1.0), vMapFog);',
}

function record(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function fogKeys(value: unknown): FogKey[] | null {
  if (!Array.isArray(value) || !value.length) return null
  const keys: FogKey[] = []
  let previous = -1
  for (const key of value) {
    if (!Array.isArray(key) || key.length !== 2 || !finite(key[0]) || !finite(key[1]) || key[0] <= previous) return null
    const [seconds, amount] = key
    keys.push([seconds, amount])
    previous = seconds
  }
  return keys[0][0] === 0 ? keys : null
}

function sampleTrack(keys: FogKey[], elapsed: number): number {
  for (let i = 1; i < keys.length; i++) {
    const [bTime, bValue] = keys[i]
    if (elapsed <= bTime) {
      const [aTime, aValue] = keys[i - 1]
      return aValue + (bValue - aValue) * ((elapsed - aTime) / (bTime - aTime))
    }
  }
  return keys[keys.length - 1][1]
}

function parseProfile(track: unknown, config: unknown): DynamicFogProfile | null {
  const timeline = record(track)
  const lighting = record(config)
  const raw = record(lighting?.raw)
  if (!timeline || !lighting || !raw || lighting.VERTEX_FOG !== true || lighting.FOG_LINEAR !== true
      || (lighting.FOG_ATMOSPHERE !== undefined && lighting.FOG_ATMOSPHERE !== false)
      || (lighting.FOG_HALFSPACE !== undefined && lighting.FOG_HALFSPACE !== false)) return null
  const { countdownStart } = timeline
  const { fogStart: start, fogEnd: end, fogLimit: limit } = lighting
  const { fogColor: color } = raw
  if (!finite(countdownStart) || countdownStart <= 0 || !finite(start) || !finite(end) || start >= end
      || !finite(limit) || limit < 0 || !Array.isArray(color) || color.length !== 4 || !color.every(finite)) return null
  const fogStart = fogKeys(timeline.fogStart)
  const fogEnd = fogKeys(timeline.fogEnd)
  if (!fogStart || !fogEnd || [...fogStart, ...fogEnd].some(([time]) =>
    time > countdownStart || sampleTrack(fogStart, time) >= sampleTrack(fogEnd, time))) return null
  return { countdownStart, fogStart, fogEnd, idle: [start, end], limit, color: new THREE.Color(color[0], color[1], color[2]) }
}

function withFog(vertex: string, fragment: string, custom: boolean): { vertex: string; fragment: string } | null {
  if (custom) {
    // Custom map shaders identify the source view-space vertex and the output blend location.
    const start = vertex.indexOf(viewMarker)
    const end = vertex.indexOf('\n', start)
    const color = fragment.match(/\/\/ @mapFogColor(?: ([^\s]+))?[^\S\r\n]*(?=\r?\n|$)/)
    if (start < 0 || end < 0 || !color || (color[1] !== undefined && !isParticleBlend(color[1]))) return null
    const mix = isParticleBlend(color[1]) ? particleFogBlend[color[1]] : fogBlend
    const viewPosition = vertex.slice(start + viewMarker.length, end).trim()
    return {
      vertex: vertexPrelude + '\n' + vertex.slice(0, start) + `vMapFog = mapFogAmount(${viewPosition});` + vertex.slice(end),
      fragment: fragmentPrelude + '\n' + fragment.replace(color[0], mix),
    }
  }
  const project = '#include <project_vertex>'
  const output = '#include <colorspace_fragment>'
  if (!vertex.includes(project) || !fragment.includes(output)) return null
  return {
    vertex: vertexPrelude + '\n' + vertex.replace(project, project + '\nvMapFog = mapFogAmount(mvPosition.xyz);'),
    fragment: fragmentPrelude + '\n' + fragment.replace(output, output + '\n' + fogBlend),
  }
}

export function createDynamicMapFog(track: unknown, lighting: unknown) {
  const profile = parseProfile(track, lighting)
  if (!profile) return null
  const uniforms = {
    uMapFogRange: { value: new THREE.Vector2(...profile.idle) },
    uMapFogColor: { value: profile.color },
    uMapFogLimit: { value: profile.limit },
  }
  const restore = new Map<THREE.Material, () => void>()

  function bindMaterial(material: THREE.Material) {
    if (restore.has(material) || material.userData.mapFog === false) return
    const custom = material instanceof THREE.ShaderMaterial
    if (custom) {
      if (!material.vertexShader.includes(viewMarker) || !material.fragmentShader.includes(colorMarker)) return
    } else if (!(material instanceof THREE.MeshBasicMaterial || material instanceof THREE.MeshLambertMaterial
        || material instanceof THREE.MeshStandardMaterial)) return
    const previousHook = material.onBeforeCompile
    const previousKey = material.customProgramCacheKey
    const cacheKey = previousKey.call(material)
    material.onBeforeCompile = function (shader, renderer) {
      previousHook.call(material, shader, renderer)
      const fogShader = withFog(shader.vertexShader, shader.fragmentShader, custom)
      if (!fogShader) return
      shader.vertexShader = fogShader.vertex
      shader.fragmentShader = fogShader.fragment
      shader.uniforms = { ...shader.uniforms, ...uniforms }
    }
    material.customProgramCacheKey = () => cacheKey + '|dynamic-map-fog'
    material.needsUpdate = true
    restore.set(material, () => {
      material.onBeforeCompile = previousHook
      material.customProgramCacheKey = previousKey
      material.needsUpdate = true
    })
  }

  return {
    bind(root: THREE.Object3D | null | undefined) {
      root?.traverse((node) => {
        if (!(node instanceof THREE.Mesh)) return
        const materials = Array.isArray(node.material) ? node.material : [node.material]
        for (const material of materials) bindMaterial(material)
      })
    },
    update(rawTime: number, periods: readonly FogPeriod[] | null | undefined, previewElapsed?: number) {
      const battleStart = mapBattleStart(periods)
      const elapsed = previewElapsed ?? (battleStart === undefined ? NaN : rawTime - battleStart)
      if (!finite(elapsed) || elapsed < 0) {
        uniforms.uMapFogRange.value.set(...profile.idle)
        return
      }
      const at = Math.min(profile.countdownStart, elapsed)
      uniforms.uMapFogRange.value.set(sampleTrack(profile.fogStart, at), sampleTrack(profile.fogEnd, at))
    },
    dispose() {
      for (const reset of restore.values()) reset()
      restore.clear()
    },
  }
}
