import { alphaSegmentsGlsl, spriteSegmentCode, type AlphaSegments } from './attachmentAlphaCurve.js'
import { particleBlendOutput } from './particleBlending.js'
import { singlePulseShader } from './singleParticleLoop.js'
import type { ParticleBlend } from './particleBlending.js'
import { softParticleDistance, softParticleFragment, softParticleOutput,
  softParticleVertex } from './softParticleShader.js'

export const MAX_SPRITE_SIZE_KEYS = 64
export const MAX_SPRITE_ALPHA_RAMP_KEYS = 8
export const MAX_SPRITE_COLOR_KEYS = 24
export const MAX_SPRITE_FADE_KEYS = 16

// Fixed-capacity curve uniforms with runtime count uniforms avoid compiling a
// separate WebGL program per authored key count while staying within WebGL2's
// 256-vector minimum vertex uniform budget (64+64+8+24+16+64 = 240 <= 256).
function curveFunction(name: string, array: string, maxCount: number, countUniform: string, segmented: boolean) {
  return `
        float ${name}(float t) {
          if (t <= ${array}[0].x) return ${array}[0].y;
          for (int i = 1; i < ${maxCount}; i++) {
            if (i >= ${countUniform}) break;
            vec4 a = ${array}[i - 1];
            vec4 b = ${array}[i];
            if (t < b.x) {
              ${segmented ? 'if ((uAlphaSteps & (1 << (i - 1))) != 0) return a.y;' : ''}
              float d = b.x - a.x;
              float u = (t - a.x) / d;
              float p = a.y + d * a.z / 3.0;
              float q = b.y - d * a.w / 3.0;
              float lo = mix(mix(a.y, p, u), mix(p, q, u), u);
              float hi = mix(mix(p, q, u), mix(q, b.y, u), u);
              return mix(lo, hi, u);
            }
          }
          return ${array}[${maxCount - 1}].y;
        }`
}

export function ambientSpriteVertex(sizeCapacity: number) {
  return `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      ${softParticleDistance}
      uniform float uTime;
      uniform vec3 uEmitterOffset;
      uniform vec3 uFollowOffset;
      #if SPRITE_TIMELINE
        uniform vec2 uSpriteBirth;
      #endif
      uniform float uDuration;
      uniform float uRepeatCount;
      uniform float uPrewarm;
      uniform float uLife;
      uniform float uOffset;
      uniform float uStopAt;
      uniform vec2 uInterval;
      ${singlePulseShader}
      #if STRETCH_SINGLE
        uniform float uStretchSpeed;
      #endif
      uniform float uFps;
      uniform int uFrameCount;
      uniform float uLoopFrames;
      uniform float uBlendFrames;
      uniform int uAxis;
      #if COLOR_KEYS > 0
        uniform vec4 uColorRamp[${MAX_SPRITE_COLOR_KEYS}];
        uniform int uColorRampCount;
        varying vec3 vColor;
      #endif
      uniform vec2 uSize;
      #if NATIVE_ROTATION
        uniform mat3 uNativeBasis;
      #else
        uniform float uRotation;
      #endif
      #if FRESNEL_ALPHA
        uniform vec2 uFresnel;
      #endif
      #if RANDOM_FRAME
        uniform float uFrameSeed;
      #endif
      #if SIZE_KEYS > 0
        uniform vec4 uSizeRampX[${sizeCapacity}];
        uniform vec4 uSizeRampY[${sizeCapacity}];
        uniform int uSizeRampXCount;
        uniform int uSizeRampYCount;
      #endif
      #if ALPHA_RAMP
        uniform vec4 uAlphaRamp[${MAX_SPRITE_ALPHA_RAMP_KEYS}];
        uniform int uAlphaRampCount;
        uniform int uAlphaSteps;
      #endif
      #if SIZE_KEYS > 0
        ${curveFunction('sizeCurveX', 'uSizeRampX', sizeCapacity, 'uSizeRampXCount', false)}
        ${curveFunction('sizeCurveY', 'uSizeRampY', sizeCapacity, 'uSizeRampYCount', false)}
      #endif
      #if ALPHA_RAMP
        ${curveFunction('alphaCurveAt', 'uAlphaRamp', MAX_SPRITE_ALPHA_RAMP_KEYS, 'uAlphaRampCount', true)}
      #endif
      ${alphaSegmentsGlsl}
      uniform vec2 uPivot;
      // Frame rectangles and trims live in a 64x2 data texture. Keeping them
      // out of uniform arrays leaves the vertex budget for the curve tables.
      uniform sampler2D uFrameData;
      vec4 frameAt(int index, float row) {
        return texture2D(uFrameData, vec2((float(index) + 0.5) / 64.0, (row + 0.5) / 2.0));
      }
      uniform vec2 uAlpha[${MAX_SPRITE_FADE_KEYS}];
      uniform int uAlphaCount;
      uniform vec4 uLodDistances;
      uniform vec4 uLodMask;
      varying vec2 vAtlasUv;
      varying vec2 vNextUv;
      varying vec2 vCrop;
      varying vec2 vNextCrop;
      varying vec4 vFrameRect;
      varying vec4 vNextFrameRect;
      varying float vFrameBlend;
      varying float vOpacity;
      varying float vAge;

      float opacityAt(float t) {
        float alpha = uAlpha[0].y;
        for (int i = 1; i < ${MAX_SPRITE_FADE_KEYS}; i++) {
          if (i >= uAlphaCount) break;
          vec2 a = uAlpha[i - 1];
          vec2 b = uAlpha[i];
          alpha = mix(a.y, b.y, clamp((t - a.x) / (b.x - a.x), 0.0, 1.0));
          if (t < b.x) break;
        }
        return alpha;
      }

      #if FRAME_SPEED_KEYS > 0
        uniform vec4 uFrameSpeed[FRAME_SPEED_KEYS];
        uniform int uFrameSpeedHold[FRAME_SPEED_KEYS];

        float frameSpeedIntegral(float t) {
          float total = min(t, uFrameSpeed[0].x) * uFrameSpeed[0].y;
          for (int i = 1; i < FRAME_SPEED_KEYS; i++) {
            vec4 a = uFrameSpeed[i - 1];
            vec4 b = uFrameSpeed[i];
            float span = b.x - a.x;
            float covered = clamp(t - a.x, 0.0, span);
            if (covered <= 0.0) continue;
            if (uFrameSpeedHold[i - 1] != 0) {
              total += a.y * covered;
            } else {
              float u = covered / span;
              float p = a.y + span * a.z / 3.0;
              float q = b.y - span * a.w / 3.0;
              total += covered * (a.y + u * (1.5 * (p - a.y)
                + u * (a.y - 2.0 * p + q + u * 0.25 * (b.y - a.y + 3.0 * (p - q)))));
            }
          }
          vec4 lastKey = uFrameSpeed[FRAME_SPEED_KEYS - 1];
          return total + max(t - lastKey.x, 0.0) * lastKey.y;
        }
      #endif

      vec2 cropUv(vec2 logicalUv, vec4 trim) {
        if (any(lessThanEqual(trim.zw, vec2(0.0)))) return vec2(-1.0);
        return (logicalUv - trim.xy) / trim.zw;
      }
      void main() {
        float elapsed = max(uTime - uOffset, 0.0) + uPrewarm;
        #if PLAY_ONCE
          float effectTime = elapsed;
        #else
          float effectTime = mod(elapsed, uDuration);
        #endif
        float layerTime = max(effectTime - uInterval.x, 0.0);
        #if SINGLE_LOOP
          float age = max(0.0, uPulseSample.x);
        #elif SPRITE_TIMELINE
          float age = max(uSpriteBirth.x, 0.0);
        #else
          float age = mod(layerTime, uLife);
        #endif
        vAge = age;
        vec4 center = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        mat3 viewBasis = mat3(modelViewMatrix);
        #if IGNORE_WORLD_SCALE
          viewBasis = mat3(normalize(viewBasis[0]), normalize(viewBasis[1]), normalize(viewBasis[2]));
          center.xyz += viewBasis * uEmitterOffset;
        #endif
        center.xyz += viewBasis * uFollowOffset;
        #if SPRITE_TIMELINE
          bool activeLayer = uSpriteBirth.x >= 0.0;
        #elif SINGLE_LOOP
          bool activeLayer = uPulseSample.x >= 0.0;
        #elif NATIVE_LIFE
          // The layer end time gates births. Its last live particle completes its life.
          bool activeLayer = uInterval.x + floor(layerTime / uLife) * uLife < min(uInterval.y, uDuration);
        #else
          bool activeLayer = effectTime < uInterval.y;
        #endif
        #if ALPHA_SEGMENTS > 0
          float opacity = segmentedAlpha(age / uLife);
        #elif ALPHA_RAMP
          float opacity = alphaCurveAt(age / uLife);
        #else
          float opacity = opacityAt(age / uLife);
        #endif
        #if !SINGLE_LOOP
          bool playing = (uStopAt < 0.0 || uTime < uStopAt)
            && (uRepeatCount == 0.0 || elapsed < uDuration * uRepeatCount);
          activeLayer = playing && uTime >= uOffset && effectTime >= uInterval.x && activeLayer;
        #endif
        vOpacity = activeLayer ? clamp(opacity, 0.0, 1.0) : 0.0;
        #if COLOR_KEYS > 0
          float normalizedAge = age / uLife;
          vColor = uColorRamp[0].yzw;
          for (int i = 1; i < ${MAX_SPRITE_COLOR_KEYS}; i++) {
            if (i >= uColorRampCount) break;
            vec4 a = uColorRamp[i - 1];
            vec4 b = uColorRamp[i];
            vColor = mix(a.yzw, b.yzw, clamp((normalizedAge - a.x) / (b.x - a.x), 0.0, 1.0));
            if (normalizedAge < b.x) break;
          }
        #endif
        #if DISPLAY_LOD == 1
          float dist = length(center.xyz);
          int lod = dist < uLodDistances.x ? 0 : dist < uLodDistances.y ? 1 : dist < uLodDistances.z ? 2 : 3;
          vOpacity *= uLodMask[lod];
        #endif
        float frameClock = age * uFps;
        #if FRAME_SPEED_KEYS > 0
          frameClock = max(0.0, frameSpeedIntegral(age / uLife) * uLife * uFps);
        #endif
        float frameNumber = floor(frameClock);
        #if RANDOM_FRAME
          // The client picks one random starting frame per birth. A seeded
          // draw gives each preview a reproducible frame when it is replayed.
          float spawn = floor(layerTime / uLife);
          #if SPRITE_TIMELINE
            spawn = uSpriteBirth.y;
          #elif SINGLE_LOOP
            spawn = uPulseSample.y;
          #endif
          float effectCycle = floor(max(uTime - uOffset, 0.0) / uDuration);
          float frameRandom = fract(sin(dot(vec3(uFrameSeed, spawn, effectCycle), vec3(12.9898, 78.233, 23.014))) * 43758.5453);
          frameNumber += floor(frameRandom * float(uFrameCount));
        #endif
        int frame = int(uLoopFrames > 0.5 ? mod(frameNumber, float(uFrameCount)) : min(frameNumber, float(uFrameCount - 1)));
        vec2 corner = vec2(uv.x, 1.0 - uv.y);
        int nextFrame = uLoopFrames > 0.5 ? int(mod(float(frame + 1), float(uFrameCount))) : min(frame + 1, uFrameCount - 1);
        // Place both crops in the same full sprite before blending their pixels.
        bool blendFrames = uBlendFrames > 0.5 && nextFrame != frame;
        vec4 trim = frameAt(frame, 1.0);
        vec4 nextTrim = frameAt(nextFrame, 1.0);
        vec4 frameRect = frameAt(frame, 0.0);
        vec4 nextFrameRect = frameAt(nextFrame, 0.0);
        vCrop = blendFrames ? cropUv(corner, trim) : corner;
        vNextCrop = blendFrames ? cropUv(corner, nextTrim) : corner;
        vFrameRect = frameRect;
        vNextFrameRect = nextFrameRect;
        vAtlasUv = frameRect.xy + vCrop * frameRect.zw;
        vNextUv = nextFrameRect.xy + vNextCrop * nextFrameRect.zw;
        vFrameBlend = blendFrames ? fract(frameClock) : 0.0;
        vec2 size = uSize;
        #if SIZE_KEYS > 0
          float normalizedSizeAge = age / uLife;
          size *= vec2(sizeCurveX(normalizedSizeAge), sizeCurveY(normalizedSizeAge));
        #endif
        vec2 trimPosition = (blendFrames ? corner : trim.xy + corner * trim.zw) - 0.5;
        #if NATIVE_ROTATION
          mat3 basis = uNativeBasis;
          vec2 pos = (trimPosition - 0.5 * uPivot) * size;
          if (uAxis != 0) {
            #if STRETCH_SINGLE
              // The exported Z basis swaps X/Y. Keep the emitted long
              // axis and derive width for the current camera on every pass.
              vec3 along = normalize(viewBasis[0]);
              vec3 across = cross(along, vec3(0.0, 0.0, -1.0));
              float width = length(across);
              if (width > 0.0) across /= width;
              center.xyz += along * (age * uStretchSpeed);
              viewBasis = mat3(along, across, cross(along, across));
            #endif
            basis = viewBasis * basis;
            // Native fixed sprites add the X pivot to the left extent and
            // subtract the Y pivot from the first V edge.
            pos.y = (-trimPosition.y - 0.5 * uPivot.y) * size.y;
          }
          center.xyz += basis * vec3(-pos.x, pos.y, 0.0);
          #if FRESNEL_ALPHA
            float facing = abs(normalize(basis[2]).z);
          #endif
        #else
          vec2 pos = (trimPosition - 0.5 * uPivot) * size;
          float c = cos(uRotation);
          float s = sin(uRotation);
          pos = vec2(c * pos.x - s * pos.y, s * pos.x + c * pos.y);
          if (uAxis == 0) center.xy += vec2(pos.x, -pos.y);
          else if (uAxis == 1) center.xyz += viewBasis * vec3(0.0, -pos.x, pos.y);
          else if (uAxis == 2) center.xyz += viewBasis * vec3(-pos.x, 0.0, pos.y);
          else center.xyz += viewBasis * vec3(pos.y, -pos.x, 0.0);
          #if FRESNEL_ALPHA
            vec3 axis = uAxis == 1 ? vec3(1.0, 0.0, 0.0)
              : uAxis == 2 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0);
            float facing = uAxis == 0 ? 1.0 : abs(normalize(viewBasis * axis).z);
          #endif
        #endif
        #if FRESNEL_ALPHA
          // ParticleRenderObject passes 1 - abs(cameraForward · normal) to
          // Schlick, and particle-materials-vp.sl multiplies the result.
          vOpacity *= (uFresnel.x + (1.0 - uFresnel.x) * pow(clamp(facing, 0.0, 1.0), uFresnel.y));
        #endif
        ${softParticleVertex}
        gl_Position = projectionMatrix * center;
        // @garageFogView
        // @mapFogView center.xyz
        #include <logdepthbuf_vertex>
      }`
}

export function ambientSpriteFragment(blend: ParticleBlend, noiseScale?: AlphaSegments) {
  return `
      uniform sampler2D uSprite;
      #if SPRITE_GRADIENT
        uniform vec4 uGradientBlack;
        uniform vec4 uGradientMiddle;
        uniform vec4 uGradientWhite;
        uniform float uGradientMidpoint;
      #endif
      uniform vec3 uColor;
      #if COLOR_KEYS > 0
        varying vec3 vColor;
      #endif
      varying vec2 vAtlasUv;
      varying vec2 vNextUv;
      varying vec2 vCrop;
      varying vec2 vNextCrop;
      varying vec4 vFrameRect;
      varying vec4 vNextFrameRect;
      varying float vFrameBlend;
      varying float vOpacity;
      varying float vAge;
      #if SPRITE_FLOW
        uniform sampler2D uFlow;
        uniform vec4 uFlowRect;
        uniform vec2 uFlowRateAndStrength;
      #endif
      #if SPRITE_UV
        uniform vec2 uUvClamp;
        uniform vec2 uFlowUvScale;
        uniform vec2 uFlowUvSpeed;
      #endif
      #if SPRITE_NOISE
        uniform sampler2D uNoise;
        uniform vec4 uNoiseRect;
        uniform vec2 uNoiseSpeed;
        uniform vec2 uNoiseOffset;
        uniform float uNoiseStrength;
        uniform float uLife;
        ${spriteSegmentCode('Noise', noiseScale)}
      #endif
      #if SPRITE_MASK
        uniform sampler2D uMask;
        uniform vec4 uMaskRect;
      #endif
      #include <logdepthbuf_pars_fragment>
      ${softParticleFragment}
      uniform vec2 uFuseBlendEdges;
      vec4 sampleFrame(vec2 atlasUv, vec2 crop, vec4 frameRect) {
        if (any(lessThan(crop, vec2(0.0))) || any(greaterThan(crop, vec2(1.0)))) return vec4(0.0);
        // Auxiliary textures are packed independently of the albedo atlas:
        // map them from the frame-local UV, not from the albedo atlas UV.
        vec2 local = (atlasUv - frameRect.xy) / frameRect.zw;
        // All displacement happens in frame-local UV space and repeats inside
        // this frame. A whole-atlas transform would sample the neighbouring
        // atlas cell as soon as scaling, scrolling or distortion leaves the
        // rect, and the atlas wrap mode cannot protect a sub-rectangle.
        vec2 frameLocal = local;
        #if SPRITE_UV
          frameLocal = fract(local * uFlowUvScale + vAge * uFlowUvSpeed);
          frameLocal = mix(frameLocal, clamp(local * uFlowUvScale + vAge * uFlowUvSpeed, 0.0, 1.0), uUvClamp);
        #endif
        #if SPRITE_NOISE
          // Scroll inside the noise sub-rectangle, then map into the atlas:
          // adding the offset in atlas space would sample the neighbouring cell.
          vec2 noiseUv = fract(local + vAge * uNoiseSpeed);
          noiseUv = fract(noiseUv + uNoiseOffset);
          float noise = texture2D(uNoise, uNoiseRect.xy + noiseUv * uNoiseRect.zw).r;
          float strength = uNoiseStrength;
          ${noiseScale ? 'if (vAge > 0.0) strength *= segmentedNoise(vAge / uLife);' : ''}
          frameLocal = fract(frameLocal + vec2((noise * 2.0 - 1.0) * strength));
        #endif
        vec4 sprite;
        #if SPRITE_FLOW
          vec2 direction = texture2D(uFlow, uFlowRect.xy + local * uFlowRect.zw).rg * 2.0 - 1.0;
          vec2 phases = fract(vAge * uFlowRateAndStrength.x + vec2(0.0, 0.5)) - 0.5;
          vec2 offsets = phases * uFlowRateAndStrength.y;
          vec2 first = frameRect.xy + fract(frameLocal + direction * offsets.x) * frameRect.zw;
          vec2 second = frameRect.xy + fract(frameLocal + direction * offsets.y) * frameRect.zw;
          sprite = mix(texture2D(uSprite, first), texture2D(uSprite, second), abs(phases.x * 2.0));
        #else
          vec2 uv = frameRect.xy + clamp(frameLocal, 0.0, 1.0) * frameRect.zw;
          sprite = texture2D(uSprite, uv);
        #endif
        #if SPRITE_MASK
          sprite *= texture2D(uMask, uMaskRect.xy + local * uMaskRect.zw);
        #endif
        return sprite;
      }
      void main() {
        if (vOpacity <= 0.0) discard;
        #include <logdepthbuf_fragment>
        vec4 sprite = sampleFrame(vAtlasUv, vCrop, vFrameRect);
        if (vFrameBlend > 0.0) sprite = mix(sprite, sampleFrame(vNextUv, vNextCrop, vNextFrameRect), vFrameBlend);
        #if SPRITE_GRADIENT
          // particle-materials-fp.sl: use the filtered red channel and the
          // original threshold. Only the divisors use the clamped midpoint.
          float delta = sprite.r - uGradientMidpoint;
          float middle = clamp(uGradientMidpoint, 0.001, 0.999);
          vec4 ramp = delta >= 0.0
            ? mix(uGradientMiddle, uGradientWhite, delta / (1.0 - middle))
            : mix(uGradientBlack, uGradientMiddle, sprite.r / middle);
          sprite = vec4(ramp.rgb, sprite.a * ramp.a);
        #endif
        #if COLOR_KEYS > 0
          gl_FragColor = vec4(sprite.rgb * vColor, sprite.a * vOpacity);
        #else
          gl_FragColor = vec4(sprite.rgb * uColor, sprite.a * vOpacity);
        #endif
        // @garageFogColor gl_FragColor ${blend}
        ${softParticleOutput(blend)}
        // @mapFogColor ${blend}
        ${particleBlendOutput(blend)}
      }`
}
