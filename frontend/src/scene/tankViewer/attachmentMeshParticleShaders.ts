import { singlePulseShader } from '../playback/singleParticleLoop.js'
import { alphaSegmentsGlsl } from '../playback/attachmentAlphaCurve.js'
import type { ParticleBlend } from '../playback/particleBlending.js'
import { softParticleDistance, softParticleFragment, softParticleOutput } from '../playback/softParticleShader.js'

export const attachmentMeshParticleVertex = () => `

      uniform vec3 uLodDistances;
      uniform vec3 uMotionDisplacement;
      #if MESH_DETACHED_BURST || MESH_SPARSE
        uniform vec3 uMeshTimeline;
      #endif
      uniform mat3 uMotionBasis;
      uniform mat3 uFixedBasis;
      uniform vec4 uLodMask;
      varying vec2 vAtlasUv;
      varying float vLodActive;
      #if MESH_VERTEX_ANIMATION
        uniform sampler2D uVertexTexture;
        uniform vec4 uVertexRect;
        uniform float uVertexAmplitude;
      #endif
      #if MESH_VERTEX_COLOR
        varying vec4 vMeshVertexColor;
      #endif
      #if MESH_FRESNEL
        varying float vMeshFresnel;
        uniform vec2 uFresnel;
      #endif
      #include <common>
      #include <logdepthbuf_pars_vertex>
      ${softParticleDistance}
      void main() {
        #if MESH_DETACHED_BURST || MESH_SPARSE
          if (uMeshTimeline.x < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        #endif
        vAtlasUv = uv;
        #if MESH_VERTEX_COLOR
          vMeshVertexColor = color;
        #endif
        #if MESH_FRESNEL
          vec3 localNormal = uMotionBasis * normal;
          #if MESH_WORLD_FACING
            vec3 viewNormal = mat3(viewMatrix) * vec3(localNormal.x, localNormal.z, -localNormal.y);
          #elif MESH_CAMERA_FACING
            vec3 viewNormal = localNormal;
          #else
            vec3 viewNormal = mat3(modelViewMatrix) * localNormal;
          #endif
          // The shipped mesh shader passes the signed dot with the camera's forward direction.
          float normalDotCamera = -normalize(viewNormal).z;
          vMeshFresnel = mix(uFresnel.x, 1.0, pow(max(0.0, 1.0 - normalDotCamera), uFresnel.y));
        #endif
        float distanceToEmitter = length(modelViewMatrix[3].xyz);
        int lod = distanceToEmitter < uLodDistances.x ? 0 : distanceToEmitter < uLodDistances.y ? 1
          : distanceToEmitter < uLodDistances.z ? 2 : 3;
        vLodActive = uLodMask[lod];
        vec3 modelPos = position;
        #if MESH_VERTEX_ANIMATION
          vec2 animationUv = uVertexRect.xy + uv * uVertexRect.zw;
          float displacement = textureLod(uVertexTexture, animationUv, 0.0).r * 2.0 - 1.0;
          #if MESH_VERTEX_COLOR && MESH_VERTEX_ANIMATION_MASK
            displacement *= color.r;
          #endif
          modelPos += normal * (displacement * uVertexAmplitude);
        #endif
        vec4 center;
        #if MESH_MOTION
          center = modelViewMatrix * vec4(uMotionDisplacement, 1.0);
          vec3 local = uMotionBasis * modelPos;
          #if MESH_CAMERA_FACING && MESH_NO_SCALE
            center.xyz += local;
          #elif MESH_CAMERA_FACING
            center.xyz += local * length(modelViewMatrix[0].xyz);
          #elif MESH_WORLD_FACING
            center.xyz += mat3(viewMatrix) * vec3(local.x, local.z, -local.y);
          #elif MESH_NO_SCALE
            mat3 socket = mat3(normalize(modelViewMatrix[0].xyz), normalize(modelViewMatrix[1].xyz),
                               normalize(modelViewMatrix[2].xyz));
            center.xyz += socket * local;
          #else
            center.xyz += mat3(modelViewMatrix) * local;
          #endif
        #elif MESH_FIXED_BASIS
          center = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          mat3 socket = mat3(normalize(modelViewMatrix[0].xyz), normalize(modelViewMatrix[1].xyz),
                             normalize(modelViewMatrix[2].xyz));
          center.xyz += socket * uFixedBasis * position;
        #else
          center = modelViewMatrix * vec4(position, 1.0);
        #endif
        #if SOFT_PARTICLES
          vSoftDistance = -center.z;
        #endif
        // @garageFogView
        gl_Position = projectionMatrix * center;
        #include <logdepthbuf_vertex>
      }`

export const attachmentMeshParticleFragment = (blend: ParticleBlend) => `
      uniform sampler2D uSprite;
      uniform vec2 uMeshUvScale;
      uniform vec2 uMaskUvScale;
      uniform vec4 uUvMotion;
      #if MESH_NOISE
        uniform sampler2D uNoise;
        uniform vec4 uNoiseRect;
        uniform vec2 uNoiseSpeed;
        uniform float uNoiseStrength;
      #endif
      #if MESH_NATIVE_ATLAS
        uniform sampler2D uFlow;
        uniform vec4 uNativeAlbedoRect;
        uniform vec4 uNativeAlbedoNextRect;
        uniform vec4 uNativeFlowRect;
        uniform vec4 uNativeFlowNextRect;
        uniform vec2 uNativeFlowBlend;
      #elif MESH_FLOW
        uniform sampler2D uFlow;
        uniform vec4 uFlowRect;
        uniform vec2 uFlowRateAndStrength;
        uniform vec2 uFlowUvScale;
        uniform vec2 uFlowUvSpeed;
      #endif
      uniform vec4 uRects[FRAME_COUNT];
      uniform int uVertexFrame;
      uniform float uFps;
      uniform float uLoopFrames;
      uniform float uBlendFrames;
      #if MESH_NATIVE_MASK
        uniform sampler2D uMask;
        uniform vec4 uNativeMaskRect;
      #elif MASK_FRAMES > 0
        uniform sampler2D uMask;
        uniform vec4 uMaskRects[MASK_FRAMES];
      #endif
      #if MESH_SPARSE
        uniform float uSparseOpacity;
      #endif
      uniform vec3 uColor;
      uniform vec4 uTiming;
      ${singlePulseShader}
      uniform float uDuration;
      uniform float uRepeatCount;
      uniform float uPrewarm;
      uniform float uOffset;
      uniform float uStopAt;
      uniform vec3 uMeshBirth;
      #if MESH_EROSION
        uniform vec2 uMeshErosion;
      #endif
      #if MESH_TIMELINE
        uniform vec3 uMeshTimeline;
        uniform vec2 uNoiseOffset;
      #endif
      uniform float uTime;
      varying vec2 vAtlasUv;
      varying float vLodActive;
      #if MESH_VERTEX_COLOR
        varying vec4 vMeshVertexColor;
      #endif
      #if MESH_FRESNEL
        varying float vMeshFresnel;
        uniform vec2 uFresnel;
      #endif
      #include <logdepthbuf_pars_fragment>
      ${softParticleFragment}
      ${alphaSegmentsGlsl}

      float birthsAt(float time) {
        return floor(max(0.0, min(time, uTiming.y) - uTiming.x) * uTiming.w);
      }

      void main() {
        float elapsed = uTime - uOffset + uPrewarm;
        if (vLodActive < 0.5) discard;
        #if !SINGLE_LOOP && !MESH_DETACHED_BURST && !MESH_SPARSE
          if (uTime < uOffset || (uStopAt >= 0.0 && uTime >= uStopAt) || (uRepeatCount > 0.0 && elapsed >= uDuration * uRepeatCount)) discard;
        #endif
        #if PLAY_ONCE
          float phase = elapsed;
        #else
          float phase = mod(elapsed, uDuration);
        #endif
        float particleLife = uTiming.z;
        #if MESH_TIMELINE
          float age = uMeshTimeline.x;
          particleLife = uMeshTimeline.y;
          if (age < 0.0) discard;
          float count = 1.0;
        #elif MESH_NATIVE_ATLAS
          // One already-born particle: the emission end only rejects an empty
          // window; the authored lifetime, not the emission end, cuts it off.
          float age = phase - uTiming.x;
          if (uTiming.x >= uTiming.y || age < 0.0 || age >= particleLife) discard;
          float count = 1.0;
        #elif MAP_MESH_BIRTHS
          float born = birthsAt(phase);
          float birthIndex = born - mod(born - 1.0 - uMeshBirth.x, uMeshBirth.y);
          if (birthIndex < 1.0) discard;
          float age = phase - uTiming.x - birthIndex / uTiming.w;
          float randomLife = fract(sin(birthIndex * 12.9898) * 43758.5453);
          particleLife += randomLife * uMeshBirth.z;
          if (age < 0.0 || age >= particleLife) discard;
          float count = 1.0;
        #elif SINGLE_LOOP
          float age = uPulseSample.x;
          if (age < 0.0) discard;
          float count = 1.0;
        #elif SINGLE_MESH_PARTICLE
          if (phase < uTiming.x) discard;
          float birth = uTiming.x + floor((phase - uTiming.x) / uTiming.z) * uTiming.z;
          if (birth >= uTiming.y) discard;
          float age = phase - birth;
          float count = 1.0;
        #else
          float born = birthsAt(phase);
          float count = born - birthsAt(phase - uTiming.z);
          if (count < 1.0) discard;
          float age = phase - uTiming.x - born / uTiming.w;
        #endif
        #include <logdepthbuf_fragment>
        #if MESH_NATIVE_ATLAS
          // The client advects the two albedo frames toward each other with
          // their own flow rectangles, then blends at the animation fraction.
          vec2 currFlowUv = uNativeFlowRect.xy + vAtlasUv * uNativeFlowRect.zw;
          vec2 nextFlowUv = uNativeFlowNextRect.xy + vAtlasUv * uNativeFlowNextRect.zw;
          vec2 currDirection = texture2D(uFlow, currFlowUv).rg * 2.0 - 1.0;
          vec2 nextDirection = texture2D(uFlow, nextFlowUv).rg * 2.0 - 1.0;
          float fraction = uNativeFlowBlend.x;
          float strength = uNativeFlowBlend.y;
          vec2 currUv = uNativeAlbedoRect.xy + vAtlasUv * uNativeAlbedoRect.zw;
          vec2 nextUv = uNativeAlbedoNextRect.xy + vAtlasUv * uNativeAlbedoNextRect.zw;
          vec4 sprite = mix(texture2D(uSprite, currUv - currDirection * fraction * strength),
                            texture2D(uSprite, nextUv + nextDirection * (1.0 - fraction) * strength), fraction);
        #else
          float frameAt = age * uFps;
          #if MESH_TIMELINE
            frameAt = uMeshTimeline.z;
          #endif
          float frameNumber = floor(frameAt);
          int frame = int(uLoopFrames > 0.5 ? mod(frameNumber, float(FRAME_COUNT))
            : min(frameNumber, float(FRAME_COUNT - 1)));
          #if MESH_VERTEX_ANIMATION
            frame = uVertexFrame;
          #endif
          vec4 rect = uRects[frame];
          vec2 albedoUv = rect.xy + vAtlasUv * rect.zw * uMeshUvScale + uUvMotion.xy;
          #if MESH_NOISE
            // Keep the animated noise sample inside its atlas rectangle.
            #if MESH_TIMELINE
              vec2 noiseUv = fract(vAtlasUv + uNoiseOffset);
            #else
              vec2 noiseUv = fract(vAtlasUv + age * uNoiseSpeed);
            #endif
            float rawNoise = texture2D(uNoise, uNoiseRect.xy + noiseUv * uNoiseRect.zw).r;
          #endif
          #if MESH_FLOW
            vec2 uv = rect.xy + (albedoUv - rect.xy) * uFlowUvScale + age * uFlowUvSpeed;
            vec2 direction = texture2D(uFlow, uFlowRect.xy + vAtlasUv * uFlowRect.zw).rg * 2.0 - 1.0;
            #if MESH_NOISE
              direction *= rawNoise * uNoiseStrength;
            #endif
            vec2 flowPhases = fract(age * uFlowRateAndStrength.x + vec2(0.0, 0.5)) - 0.5;
            vec2 offsets = flowPhases * uFlowRateAndStrength.y;
            vec4 sprite = mix(texture2D(uSprite, uv + direction * offsets.x),
                              texture2D(uSprite, uv + direction * offsets.y), abs(flowPhases.x * 2.0));
          #else
            #if MESH_NOISE
              albedoUv += vec2((rawNoise * 2.0 - 1.0) * uNoiseStrength);
            #endif
            vec4 sprite = texture2D(uSprite, albedoUv);
          #endif
          #if FRAME_COUNT > 1
            if (uBlendFrames > 0.5) {
              int nextFrame = uLoopFrames > 0.5 ? (frame + 1) % FRAME_COUNT : min(frame + 1, FRAME_COUNT - 1);
              vec4 nextRect = uRects[nextFrame];
              vec2 nextUv = nextRect.xy + vAtlasUv * nextRect.zw * uMeshUvScale + uUvMotion.xy;
              sprite = mix(sprite, texture2D(uSprite, nextUv), fract(frameAt));
            }
          #endif
        #endif
        #if MESH_SPARSE
          float opacity = uSparseOpacity;
        #else
          float opacity = segmentedAlpha(age / particleLife);
        #endif
        vec4 color = sprite * vec4(uColor, clamp(opacity, 0.0, 1.0));
        #if MESH_VERTEX_COLOR
          #if MESH_VERTEX_ANIMATION_MASK
            color.a *= vMeshVertexColor.a;
          #else
            color *= vMeshVertexColor;
          #endif
        #endif
        #if MESH_EROSION
          // mesh-particle-materials-fp.sl:245–249. Only the unmixed,
          // unmasked path is bound here, so sprite.a is the raw texel.
          float srcA = sprite.a;
          float erosion = clamp(1.0 - uMeshErosion.x, 0.0, 1.0);
          color.a = srcA - (uMeshErosion.y + 1.0 - srcA * uMeshErosion.y) * erosion;
        #endif
        #if MESH_FRESNEL
          color.a *= vMeshFresnel;
        #endif
        #if MESH_NATIVE_MASK
          color *= texture2D(uMask, uNativeMaskRect.xy + vAtlasUv * uNativeMaskRect.zw);
        #elif MASK_FRAMES > 0
          vec4 maskRect = uMaskRects[min(frame, MASK_FRAMES - 1)];
          color *= texture2D(uMask, maskRect.xy + vAtlasUv * maskRect.zw * uMaskUvScale + uUvMotion.zw);
        #endif
        // @garageFogColor color ${blend}
        #if MESH_PREMULTIPLIED
          // The mesh shader uses ONE, INV_SRC_ALPHA without the sprite shader's fuse step.
          // Composite identical stationary births as a geometric series.
          if (count > 1.0) {
            float coverage = 1.0 - pow(1.0 - color.a, count);
            color.rgb *= color.a > 0.0 ? coverage / color.a : count;
            color.a = coverage;
          }
        #else
          color.rgb *= count;
        #endif
        gl_FragColor = color;
        ${softParticleOutput(blend)}
      }`
