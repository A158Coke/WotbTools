import * as THREE from 'three'

export type ParticleBlend = 'alpha' | 'additive' | 'rgb-add' | 'multiply' | 'premultiplied' | 'fuse-add'

const states = {
  alpha: { blending: THREE.NormalBlending },
  additive: { blending: THREE.AdditiveBlending },
  'rgb-add': { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor },
  multiply: { blending: THREE.CustomBlending, blendSrc: THREE.DstColorFactor, blendDst: THREE.ZeroFactor },
  premultiplied: { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor },
  'fuse-add': { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor },
} satisfies Record<ParticleBlend, THREE.ShaderMaterialParameters>

export function isParticleBlend(value: unknown): value is ParticleBlend {
  return typeof value === 'string' && Object.hasOwn(states, value)
}

export function particleBlendState(blend: ParticleBlend): THREE.ShaderMaterialParameters {
  return states[blend]
}

export function isFuseBlendEdges(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite) && value[0] < value[1]
}

// Fade toward the source color that preserves the destination under
// each blend equation. Fused RGB acquires coverage after fog is applied.
export function particleFogOutput(blend: ParticleBlend, value: 'color' | 'gl_FragColor', fog: string, weight: string) {
  const rgb = value + '.rgb'
  if (blend === 'additive' || blend === 'rgb-add') return rgb + ' *= 1.0 - ' + weight + ';'
  const target = blend === 'multiply' ? 'vec3(1.0)' : blend === 'premultiplied' ? fog + ' * ' + value + '.a' : fog
  return `${rgb} = mix(${rgb}, ${target}, ${weight});`
}

export function particleBlendUniforms(blend: ParticleBlend, edges: [number, number] = [0.45, 0.55]): Record<string, THREE.IUniform> {
  return blend === 'fuse-add' ? { uFuseBlendEdges: { value: new THREE.Vector2(...edges) } } : {}
}

// Client particle-materials-fp.sl: fused RGB uses the original coverage,
// while destination attenuation uses the reduced coverage.
export function particleBlendOutput(blend: ParticleBlend): string {
  return blend === 'fuse-add' ? `
    float coverage = gl_FragColor.a;
    gl_FragColor.rgb *= coverage;
    gl_FragColor.a *= 1.0 - smoothstep(uFuseBlendEdges.x, uFuseBlendEdges.y, coverage);
  ` : ''
}
