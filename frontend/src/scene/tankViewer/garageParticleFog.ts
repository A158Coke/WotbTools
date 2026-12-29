import { isParticleBlend, particleFogOutput } from '../playback/particleBlending.js'
import { Vector3, Vector4, type ShaderMaterial } from 'three'

type Profile = { color: [number, number, number]; limit: number }
export type GarageParticleFog = { mode: 'off' }
  | Profile & ({ mode: 'linear'; start: number; end: number } | { mode: 'exponential'; density: number })

const scalar = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(Math.fround(x))

// Only a loaded garage can supply the scene component. The standalone
// lighting preset is not a garage and must not enable fog on its own.
export function garageParticleFog(value: unknown): GarageParticleFog | undefined {
  if (!value || typeof value !== 'object') return
  const profile = value as GarageParticleFog
  if (profile.mode === 'off') return profile
  const { color, limit } = profile
  if (!Array.isArray(color) || color.length !== 3 || !color.every(scalar) || !scalar(limit) || limit < 0 || limit > 1) return
  if (profile.mode === 'linear') {
    const { start, end } = profile
    if (scalar(start) && scalar(end) && start >= 0 && Math.fround(end) > Math.fround(start)) return profile
  }
  if (profile.mode === 'exponential' && scalar(profile.density) && profile.density >= 0) return profile
  return undefined
}

// WGC common.slh:225, vp-fog-math.slh:4–45. Evaluate at the actual
// view-space vertex after motion/billboarding, not at the emitter origin.
// x,y: linear range; z: exponential density, or -1 for linear; w: limit.
const vertex = `
uniform vec4 uGarageFog;
varying float vGarageFog;
float garageFogAmount(vec3 viewPosition) {
  float d = length(viewPosition);
  float amount = uGarageFog.z < 0.0
    ? (d - uGarageFog.x) / (uGarageFog.y - uGarageFog.x)
    : 1.0 - exp(-d * uGarageFog.z);
  return clamp(amount, 0.0, uGarageFog.w);
}
`
const fragment = 'uniform vec3 uGarageFogColor;\nvarying float vGarageFog;\n'
const viewMarker = '// @garageFogView'
const colorMarker = /\/\/ @garageFogColor (color|gl_FragColor) (\S+)[^\S\r\n]*(?=\r?\n|$)/

// Each appearance owns its materials and uniforms. Install once before
// first draw and never bind a map, another tank or a depth override.
export function bindGarageParticleFog(materials: ShaderMaterial[]) {
  const layers = materials.filter(m => m.userData.environmentFog === true)
  if (!layers.length) return
  const params = new Vector4(0, 1, -1, 0)
  const color = new Vector3()
  let partial = false
  for (const layer of layers) {
    const match = layer.fragmentShader.match(colorMarker)
    if (!layer.vertexShader.includes(viewMarker) || !match || !isParticleBlend(match[2])) {
      partial = true
      continue
    }
    layer.vertexShader = vertex + layer.vertexShader.replace(viewMarker, 'vGarageFog = garageFogAmount(center.xyz);')
    // particle-materials-fp.sl:287 and mesh-particle-materials-fp.sl:259
    // mix RGB before soft intersection and before folding identical births.
    layer.fragmentShader = fragment + layer.fragmentShader.replace(colorMarker,
      particleFogOutput(match[2], match[1] === 'color' ? 'color' : 'gl_FragColor', 'uGarageFogColor', 'vGarageFog'))
    layer.uniforms.uGarageFog = { value: params }
    layer.uniforms.uGarageFogColor = { value: color }
    layer.needsUpdate = true
  }
  return {
    partial,
    apply(profile?: GarageParticleFog) {
      if (!profile || profile.mode === 'off') {
        params.set(0, 1, -1, 0)
        color.set(0, 0, 0)
        return
      }
      color.fromArray(profile.color)
      if (profile.mode === 'linear') params.set(profile.start, profile.end, -1, profile.limit)
      else params.set(0, 1, profile.density, profile.limit)
    },
  }
}
