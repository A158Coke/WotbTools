import * as THREE from 'three'
import type { ParticleBlend } from './particleBlending.js'

export function softParticleUniforms(slope: number | undefined): Record<string, THREE.IUniform> {
  return slope === undefined ? {} : {
    uSoftDepthSlope: { value: slope },
    uSoftDepth: { value: null },
    uSoftDepthSize: { value: new THREE.Vector2() },
    uSoftDepthClip: { value: new THREE.Vector2() },
  }
}

export const softParticleDistance = `
  #if SOFT_PARTICLES
    varying float vSoftDistance;
  #endif
`

export const softParticleVertex = `
  #if SOFT_PARTICLES
    vSoftDistance = -center.z;
  #endif
`

export const softParticleFragment = `
  ${softParticleDistance}
  #if SOFT_PARTICLES
    uniform sampler2D uSoftDepth;
    uniform float uSoftDepthSlope;
    uniform vec2 uSoftDepthSize;
    uniform vec2 uSoftDepthClip;

    float softParticleFade() {
      if (uSoftDepthSize.x <= 0.0) return 1.0;
      float depth = texture2D(uSoftDepth, gl_FragCoord.xy / uSoftDepthSize).r;
      float near = uSoftDepthClip.x;
      float far = uSoftDepthClip.y;
      #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
        float sceneDistance = exp2(depth * log2(far + 1.0)) - 1.0;
      #else
        float sceneDistance = near * far / (far - depth * (far - near));
      #endif
      float separation = max(sceneDistance - vSoftDistance, 0.0);
      return 1.0 - exp(-uSoftDepthSlope * separation * separation);
    }
  #endif
`

export function softParticleOutput(blend: ParticleBlend) {
  // DAVA BLENDING_ADDITIVE is the RGB-add mode. Other modes fade alpha.
  const channel = blend === 'rgb-add' ? '' : '.a'
  return `
    #if SOFT_PARTICLES
      gl_FragColor${channel} *= softParticleFade();
    #endif
  `
}
