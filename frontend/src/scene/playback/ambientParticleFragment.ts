import { particleBlendOutput, type ParticleBlend } from './particleBlending.js'
import { softParticleFragment, softParticleOutput } from './softParticleShader.js'

export const CURVE_KEYS = 8

export const BIRTH_TINT_VARYING = `
  #if BIRTH_TINT
    varying vec4 vBirthTint;
  #endif
`

export const CURVE_GLSL = `
  uniform vec2 uAlphaCurve[${CURVE_KEYS}];
  uniform vec2 uSizeCurve[${CURVE_KEYS}];
  uniform vec2 uVelocityCurve[${CURVE_KEYS}];
  uniform vec2 uAnimSpeedCurve[${CURVE_KEYS}];
  uniform vec2 uColorCurveR[${CURVE_KEYS}];
  uniform vec2 uColorCurveG[${CURVE_KEYS}];
  uniform vec2 uColorCurveB[${CURVE_KEYS}];
  float curveAt(vec2 keys[${CURVE_KEYS}], float t) {
    if (t <= keys[0].x) return keys[0].y;
    for (int i = 1; i < ${CURVE_KEYS}; i++) {
      if (t <= keys[i].x) {
        float span = keys[i].x - keys[i - 1].x;
        float share = span > 0.0 ? (t - keys[i - 1].x) / span : 1.0;
        return mix(keys[i - 1].y, keys[i].y, share);
      }
    }
    return keys[${CURVE_KEYS - 1}].y;
  }
  // Integral of a piecewise-linear over-life curve from 0 to t (client
  // frame/velocity advance sums the curve each update step).
  float curveIntegral(vec2 keys[${CURVE_KEYS}], float t) {
    if (t <= 0.0) return 0.0;
    if (t <= keys[0].x) return keys[0].y * t;
    float acc = keys[0].y * keys[0].x;
    for (int i = 1; i < ${CURVE_KEYS}; i++) {
      float span = keys[i].x - keys[i - 1].x;
      if (span <= 0.0) continue;
      if (t <= keys[i].x) {
        float dt = t - keys[i - 1].x;
        float value = mix(keys[i - 1].y, keys[i].y, dt / span);
        return acc + (keys[i - 1].y + value) * 0.5 * dt;
      }
      acc += (keys[i - 1].y + keys[i].y) * 0.5 * span;
    }
    return acc + keys[${CURVE_KEYS - 1}].y * max(0.0, t - keys[${CURVE_KEYS - 1}].x);
  }
`

export const ambientParticleFragment = (blend: ParticleBlend) => `
      uniform sampler2D uSprite;
      #if RATE_FLOW
        uniform sampler2D uFlow;
        varying vec3 vFlowData;
      #elif RATE_NOISE
        uniform sampler2D uNoise;
        uniform vec3 uNoiseParams;
        varying float vNoiseTime;
      #endif
      uniform sampler2D uFrameRects;
      uniform float uFrameCount;
      uniform float uHasBlendFrames;
      uniform vec3 uColor;
      uniform float uHasColorCurve;
      uniform float uAlpha;
      varying vec2 vCornerUv;
      varying float vOpacity;
      varying float vOverLife;
      varying float vFrame;
      varying float vNextFrame;
      varying float vFrameBlend;
      #include <logdepthbuf_pars_fragment>
      ${softParticleFragment}
      ${BIRTH_TINT_VARYING}
      uniform vec2 uFuseBlendEdges;
      ${CURVE_GLSL}
      vec4 sampleFrame(float frame) {
        float u = (frame + 0.5) / uFrameCount;
        vec4 rect = texture2D(uFrameRects, vec2(u, 0.25));
        vec4 trim = texture2D(uFrameRects, vec2(u, 0.75));
        if (any(lessThanEqual(trim.zw, vec2(0.0)))) return vec4(0.0);
        vec2 cropped = (vCornerUv - trim.xy) / trim.zw;
        if (any(lessThan(cropped, vec2(0.0))) || any(greaterThan(cropped, vec2(1.0)))) return vec4(0.0);
        return texture2D(uSprite, cropped * rect.zw + rect.xy);
      }
      void main() {
        if (vOpacity <= 0.0) discard;
        #include <logdepthbuf_fragment>
        #if RATE_FLOW
          // Full, untrimmed frame. Let the albedo sampler clamp both
          // displaced reads, including positions outside the quad.
          vec2 direction = texture2D(uFlow, vCornerUv).rg * 2.0 - 1.0;
          vec4 sprite = mix(texture2D(uSprite, vCornerUv + direction * vFlowData.x),
                            texture2D(uSprite, vCornerUv + direction * vFlowData.y), vFlowData.z);
        #elif RATE_NOISE
          // The paired strips use the same birth frame. Offset absolute
          // atlas coordinates, so a sample may cross a frame boundary.
          vec2 uv = vec2((vFrame + vCornerUv.x) / uFrameCount, vCornerUv.y);
          float red = texture2D(uNoise, uv + uNoiseParams.xy * vNoiseTime).r;
          vec4 sprite = texture2D(uSprite, uv + vec2((2.0 * red - 1.0) * uNoiseParams.z));
        #else
          vec4 sprite = sampleFrame(vFrame);
          if (uHasBlendFrames > 0.5) sprite = mix(sprite, sampleFrame(vNextFrame), vFrameBlend);
        #endif
        vec3 color = uColor;
        if (uHasColorCurve > 0.5) {
          color = vec3(curveAt(uColorCurveR, vOverLife),
                       curveAt(uColorCurveG, vOverLife),
                       curveAt(uColorCurveB, vOverLife));
        }
        #if RATE_NOISE
          gl_FragColor = vec4(sprite.rgb * color, sprite.a - (1.0 - vOpacity));
        #else
          gl_FragColor = vec4(sprite.rgb * color, sprite.a * uAlpha * vOpacity);
        #endif
        #if BIRTH_TINT
          gl_FragColor *= vBirthTint;
        #endif
        // @garageFogColor gl_FragColor ${blend}
        ${softParticleOutput(blend)}
        // @mapFogColor ${blend}
        ${particleBlendOutput(blend)}
      }`
