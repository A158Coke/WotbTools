import { mapParticleLoopCycle } from './mapParticleLoops.js'
import { nestedSourceGlsl, nestedUniforms, type NestedPaths } from './mapNestedParticles.js'
import { frequencyWindGlsl, frequencyWindUniforms } from '../particleWindNoise.js'
import * as THREE from 'three'
import { alphaSegmentsGlsl, alphaSegmentUniforms, type AlphaSegments } from './attachmentAlphaCurve.js'
import { particleBlendOutput, particleBlendState, particleBlendUniforms, type ParticleBlend } from './particleBlending.js'
import { softParticleDistance, softParticleFragment, softParticleOutput, softParticleUniforms, softParticleVertex } from './softParticleShader.js'
import type { AmbientParticles } from './ambientParticles.js'

type Pair = [number, number]
const BIRTH_TINT_VARYING = `
  #if BIRTH_TINT
    varying vec4 vBirthTint;
  #endif
`

export const MAX_WINDS = 4
export const CURVE_KEYS = 8
function spriteSegmentCode(name: string, curve?: AlphaSegments) {
  if (!curve) return ''
  return alphaSegmentsGlsl.replaceAll('ALPHA_SEGMENTS', String(curve.keys.length))
    .replaceAll('uSegmentAlpha', 'uSegment' + name)
    .replaceAll('uSegmentHold', 'uSegment' + name + 'Hold')
    .replaceAll('segmentedAlpha', 'segmented' + name)
}

const CURVE_GLSL = `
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

export const ambientParticleVertex = (p: AmbientParticles) => `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      ${softParticleDistance}
      ${frequencyWindGlsl}
      ${nestedSourceGlsl}
      ${BIRTH_TINT_VARYING}
      #if BIRTH_TINT
        attribute vec4 aBirthTint;
      #endif
      attribute vec3 aSpawn;
      attribute vec4 aMotion;   // xyz: unit cone direction, w: authored speed
      attribute vec4 aState;    // x: spawn phase (s), y: life (s), z: size, w: initial rotation
      attribute float aSpin;    // rad/s
      attribute float aSizeY;   // authored Y size + variation (X lives in aState.z)
      uniform vec2 uSizeCurveY[${CURVE_KEYS}];
      #if PARTICLE_SPIN_CURVE
        uniform vec2 uSpinCurve[${CURVE_KEYS}];
      #endif
      attribute float aFrame;   // initial sprite frame (randomFrameOnStart)
      uniform float uTime;
      uniform vec3 uEmitterOffset;
      uniform mat3 uLocalFacing;
      uniform vec2 uStretchVelocity;
      uniform vec2 uPivot;
      #if PARTICLE_GRAVITY
        uniform vec2 uParticleGravity[${CURVE_KEYS}];
      #endif
      uniform int uPlaneAxis;
      uniform vec2 uRateFresnel;
      #if SIMPLE_FORCE
        uniform vec2 uSimpleX[${CURVE_KEYS}];
        uniform vec2 uSimpleY[${CURVE_KEYS}];
        uniform vec2 uSimpleZ[${CURVE_KEYS}];
        uniform int uSimpleIsWorldAligned;
        uniform vec2 uSimpleOverLife[${CURVE_KEYS}];
      #endif
      #if OVER_LIFE_FORCE
        uniform vec3 uOverLifeForce;
        uniform vec2 uOverLifeAcceleration[8];
      #endif
      uniform float uBirthStart;
      #if FORCE_COUNT > 0
        uniform vec4 uNativeForces[FORCE_COUNT];
        uniform vec2 uForceWindow[FORCE_COUNT];
      #endif
      uniform float uCycle;
      uniform float uAuthoredBirths;
      uniform float uMapSingleCycle;
      uniform float uBirthEnd;
      uniform float uOffset;
      uniform float uStopAt;
      uniform float uDuration;
      uniform float uRepeatCount;
      uniform float uPrewarm;
      uniform sampler2D uFrameRects;
      uniform float uFrameCount;
      uniform float uHasFrameAnim;
      uniform float uFrameFPS;
      uniform float uLoopFrames;
      uniform float uHasAnimSpeed;
      uniform vec3 uWindDir[${MAX_WINDS}];
      uniform float uWindGain[${MAX_WINDS}];
      uniform float uWindEnd[${MAX_WINDS}];
      uniform int uWindCount;
      uniform vec4 uLodDistances;
      uniform vec4 uLodMask;
      varying vec2 vCornerUv;
      varying float vOpacity;
      varying float vOverLife;
      varying float vFrame;
      varying float vNextFrame;
      varying float vFrameBlend;
      ${CURVE_GLSL}
      ${alphaSegmentsGlsl}
      ${spriteSegmentCode('SizeX', p.sizeXSegments)}
      ${spriteSegmentCode('SizeY', p.sizeYSegments)}
      ${spriteSegmentCode('Spin', p.spinSegments)}
      void main() {
        vec4 center = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float elapsed = max(uTime - uOffset, 0.0) + uPrewarm;
        float effectTime = (uAuthoredBirths > 1.5 || (uAuthoredBirths > 0.5 && uMapSingleCycle < 0.5)) ? mod(elapsed, uDuration) : elapsed;
        float age = effectTime >= aState.x
          ? (uMapSingleCycle > 0.5 ? effectTime - aState.x : mod(effectTime - aState.x, uCycle))
          : (uMapSingleCycle > 0.5 ? aState.y : uCycle);
        float overLife = age / aState.y;
        vOverLife = overLife;
        #if BIRTH_TINT
          vBirthTint = aBirthTint;
        #endif
        #if ALPHA_SEGMENTS > 0
          vOpacity = (overLife < 1.0) ? clamp(segmentedAlpha(overLife), 0.0, 1.0) : 0.0;
        #else
          vOpacity = (overLife < 1.0) ? curveAt(uAlphaCurve, overLife) : 0.0;
        #endif
        #if DISPLAY_LOD == 1
          float dist = length(center.xyz);
          int lod = dist < uLodDistances.x ? 0 : dist < uLodDistances.y ? 1 : dist < uLodDistances.z ? 2 : 3;
          vOpacity *= uLodMask[lod];
        #endif
        if (uTime < uOffset || (uStopAt >= 0.0 && uTime >= uStopAt) || (uRepeatCount > 0.0 && elapsed >= uDuration * uRepeatCount)
            || (uAuthoredBirths > 0.5 && effectTime - age > uBirthEnd)) vOpacity = 0.0;
        if (vOpacity <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        float velocityFactor = curveIntegral(uVelocityCurve, overLife);
        vec3 displacement = aMotion.xyz * (aMotion.w * aState.y * velocityFactor);
        #if FORCE_COUNT > 0 || SIMPLE_FORCE || PARTICLE_GRAVITY || FREQUENCY_WINDS > 0 || OVER_LIFE_FORCE
          vec3 worldSpeed = mat3(modelMatrix) * aMotion.xyz * aMotion.w;
          vec3 worldDisplacement = vec3(0.0);
          const float stepTime = 1.0 / 60.0;
          for (int step = 0; step < FORCE_STEPS; step++) {
            float dt = clamp(age - float(step) * stepTime, 0.0, stepTime);
            if (dt <= 0.0) break;
            float particleTime = float(step) * stepTime + dt;
            worldDisplacement += worldSpeed * (dt * curveAt(uVelocityCurve, particleTime / aState.y));
            float layerTime = effectTime - age - uBirthStart + particleTime;
            #if FORCE_COUNT > 0
              for (int i = 0; i < FORCE_COUNT; i++) {
                if (layerTime < uForceWindow[i].x || layerTime > uForceWindow[i].y) continue;
                vec4 force = uNativeForces[i];
                if (force.w == 1.0) worldSpeed *= max(vec3(0.0), vec3(1.0) - force.xyz * dt);
                else worldSpeed.y -= force.x * dt;
              }
            #endif
            #if FREQUENCY_WINDS > 0
              for (int i = 0; i < FREQUENCY_WINDS; i++) {
                if (layerTime < uFrequencyWindWindow[i].x || layerTime > uFrequencyWindWindow[i].y) continue;
                vec4 wind = uFrequencyWindPower[i];
                vec2 timing = uFrequencyWindTiming[i];
                vec3 worldWind = mat3(modelMatrix) * wind.xyz;
                vec4 turbulence = uFrequencyWindTurbulence[i];
                if (turbulence.x != 0.0) {
                  vec3 noise = particleWindNoise3(particleTime / aState.y, turbulence.y);
                  if (mod(aWindColumn, 100.0) < 100.0 - turbulence.z && dot(worldWind, noise) < 0.0) noise = -noise;
                  noise *= turbulence.x * dt;
                  if (turbulence.w > 0.5) {
                    float nativeSpeed = length(worldSpeed);
                    worldSpeed = normalize(worldSpeed + noise) * nativeSpeed;
                  } else {
                    worldDisplacement += noise * dt;
                  }
                }
                float multiplier = timing.y + particleWindNoise(particleTime / aState.y, timing.x);
                worldSpeed += worldWind * (wind.w * 100.0 * dt * dt * multiplier);
              }
            #endif
            #if PARTICLE_GRAVITY
              worldSpeed.y -= curveAt(uParticleGravity, particleTime / aState.y) * dt;
            #endif
            #if SIMPLE_FORCE
              vec3 acceleration = vec3(curveAt(uSimpleX, layerTime), curveAt(uSimpleY, layerTime), curveAt(uSimpleZ, layerTime));
              worldSpeed += (uSimpleIsWorldAligned == 1 ? vec3(acceleration.x, acceleration.z, -acceleration.y)
                : mat3(modelMatrix) * uLocalFacing * acceleration) * (dt * curveAt(uSimpleOverLife, particleTime / aState.y));
            #endif
            #if OVER_LIFE_FORCE
              worldSpeed += mat3(modelMatrix) * uOverLifeForce * (dt * curveAt(uOverLifeAcceleration, particleTime / aState.y));
            #endif
          }
          displacement = vec3(0.0);
        #endif
        #if NESTED_PARTICLES
          displacement += nestedOrigin(effectTime);
        #endif
        vec3 windDisp = vec3(0.0);
        for (int i = 0; i < ${MAX_WINDS}; i++) {
          if (i >= uWindCount) break;
          float windAge = clamp(uWindEnd[i] - effectTime + age, 0.0, age);
          windDisp += uWindDir[i] * (uWindGain[i] * windAge * windAge * 0.5);
        }
        #if IGNORE_WORLD_SCALE
          mat3 viewBasis = mat3(modelViewMatrix);
          viewBasis = mat3(normalize(viewBasis[0]), normalize(viewBasis[1]), normalize(viewBasis[2]));
          center.xyz += viewBasis * (uEmitterOffset + aSpawn + displacement + windDisp);
        #else
          center = modelViewMatrix * vec4(aSpawn + displacement + windDisp, 1.0);
        #endif
        #if FORCE_COUNT > 0 || SIMPLE_FORCE || PARTICLE_GRAVITY || FREQUENCY_WINDS > 0 || OVER_LIFE_FORCE
          center.xyz += mat3(viewMatrix) * worldDisplacement;
        #endif
        float size = aState.z * curveAt(uSizeCurve, overLife);
        #if SIZE_X_SEGMENTS > 0
          size = aState.z * segmentedSizeX(overLife);
        #endif
        float framePos = aFrame;
        if (uHasFrameAnim > 0.5) {
          float advanced = uHasAnimSpeed > 0.5
            ? uFrameFPS * aState.y * curveIntegral(uAnimSpeedCurve, overLife)
            : uFrameFPS * age;
          framePos += advanced;
        }
        if (uLoopFrames > 0.5) framePos = mod(framePos, uFrameCount);
        else framePos = clamp(framePos, 0.0, uFrameCount - 1.0);
        vFrame = floor(framePos);
        vNextFrame = uLoopFrames > 0.5
          ? mod(vFrame + 1.0, uFrameCount)
          : min(vFrame + 1.0, uFrameCount - 1.0);
        vFrameBlend = fract(framePos);
        float spinAge = age;
        #if PARTICLE_SPIN_CURVE
          spinAge = aState.y * curveIntegral(uSpinCurve, overLife);
        #endif
        #if SPIN_SEGMENTS > 0
          spinAge = 0.0;
          const float spinStep = 1.0 / 60.0;
          for (int step = 0; step < FORCE_STEPS; step++) {
            float dt = clamp(age - float(step) * spinStep, 0.0, spinStep);
            if (dt <= 0.0) break;
            spinAge += dt * segmentedSpin((float(step) * spinStep + dt) / aState.y);
          }
        #endif
        float angle = -aState.w - aSpin * spinAge;
        float sinAngle = sin(angle);
        float cosAngle = cos(angle);
        vCornerUv = vec2(uv.x, 1.0 - uv.y);
        float sizeY = aSizeY * curveAt(uSizeCurveY, overLife);
        #if SIZE_Y_SEGMENTS > 0
          sizeY = aSizeY * segmentedSizeY(overLife);
        #endif
        vec2 corner = (vCornerUv - 0.5 - 0.5 * uPivot) * vec2(size, sizeY);
        vec2 rotated = vec2(corner.x * cosAngle - corner.y * sinAngle,
                            corner.x * sinAngle + corner.y * cosAngle);
        #if RATE_FRESNEL
          float facing = 1.0;
        #endif
        #if STRETCH_VELOCITY
          #if FORCE_COUNT > 0 || SIMPLE_FORCE || PARTICLE_GRAVITY || FREQUENCY_WINDS > 0 || OVER_LIFE_FORCE
            // Stretch follows the integrated speed, including drag/gravity.
            vec3 speed = mat3(viewMatrix) * worldSpeed;
          #else
            vec3 speed = mat3(modelViewMatrix) * (aMotion.xyz * aMotion.w);
          #endif
          float velocity = length(speed);
          vec3 along = velocity < 1e-6 ? mat3(viewMatrix) * vec3(0.0, 1.0, 0.0) : speed;
          vec3 across = cross(along, vec3(0.0, 0.0, -1.0));
          float width = length(across);
          if (width > 0.0) across /= width;
          along *= uStretchVelocity.y + (velocity < 1e-6 ? 0.0 : uStretchVelocity.x / velocity);
          center.xyz -= across * rotated.x - along * rotated.y;
          #if RATE_FRESNEL
            // The native cross product retains the stretch length.
            facing = abs(cross(across, along).z);
          #endif
        #elif DIRECTED_PLANE
          mat3 basis = mat3(modelViewMatrix);
          basis = mat3(normalize(basis[0]), normalize(basis[1]), normalize(basis[2])) * uLocalFacing;
          vec3 left = uPlaneAxis == 4 ? basis[0] : basis[1];
          vec3 top = uPlaneAxis == 8 ? basis[0] : basis[2];
          center.xyz -= left * rotated.x + top * rotated.y;
          #if RATE_FRESNEL
            facing = abs(cross(left, top).z);
          #endif
        #else
          center.xy += vec2(rotated.x, -rotated.y);
        #endif
        #if RATE_FRESNEL
          vOpacity *= mix(uRateFresnel.x, 1.0, pow(facing, uRateFresnel.y));
        #endif
        ${softParticleVertex}
        gl_Position = projectionMatrix * center;
        // @mapFogView center.xyz
        #include <logdepthbuf_vertex>
      }`

export const ambientParticleFragment = (blend: ParticleBlend) => `
      uniform sampler2D uSprite;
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
        vec4 sprite = sampleFrame(vFrame);
        if (uHasBlendFrames > 0.5) sprite = mix(sprite, sampleFrame(vNextFrame), vFrameBlend);
        vec3 color = uColor;
        if (uHasColorCurve > 0.5) {
          color = vec3(curveAt(uColorCurveR, vOverLife),
                       curveAt(uColorCurveG, vOverLife),
                       curveAt(uColorCurveB, vOverLife));
        }
        gl_FragColor = vec4(sprite.rgb * color, sprite.a * uAlpha * vOpacity);
        #if BIRTH_TINT
          gl_FragColor *= vBirthTint;
        #endif
        ${softParticleOutput(blend)}
        // @mapFogColor ${blend}
        ${particleBlendOutput(blend)}
      }`

function curveUniform(keys: Pair[]) {
  const filled = keys.map(([t, v]) => new THREE.Vector2(t, v))
  while (filled.length < CURVE_KEYS) filled.push(filled[filled.length - 1])
  return filled
}

// Expand the existing native cubic curve evaluator for each property.
function spriteSegmentUniforms(name: string, curve?: AlphaSegments): Record<string, THREE.IUniform> {
  if (!curve) return {}
  return {
    ['uSegment' + name]: { value: curve.keys.map(key => new THREE.Vector4(...key)) },
    ['uSegment' + name + 'Hold']: { value: curve.hold },
  }
}

function frameTexture(frames: AmbientParticles['frames']) {
  const rowLength = frames.length * 4
  const data = new Float32Array(rowLength * 2)
  frames.forEach((frame, i) => {
    data.set(frame.slice(0, 4), i * 4)
    data.set(frame.slice(4, 8), rowLength + i * 4)
  })
  const texture = new THREE.DataTexture(data, frames.length, 2, THREE.RGBAFormat, THREE.FloatType)
  texture.minFilter = THREE.NearestFilter
  texture.magFilter = THREE.NearestFilter
  texture.wrapS = THREE.ClampToEdgeWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.colorSpace = THREE.NoColorSpace
  texture.needsUpdate = true
  return texture
}

export function makeParticleMaterial(p: AmbientParticles, texture: THREE.Texture, cycle: number, nested?: NestedPaths) {
  texture.colorSpace = THREE.NoColorSpace
  const lod = p.lod?.active ?? [true, true, true, true]
  const distances = p.lod?.distances ?? [0, 0, 0, 0]
  const winds = p.winds === undefined ? (p.wind ? [p.wind] : []) : p.winds
  // GLSL arrays are declared at MAX_WINDS; every element needs a value.
  const windDir = winds.map(w => new THREE.Vector3(...w.direction))
  const windGain = winds.map(w => w.scale * w.power * w.step)
  const windEnd = winds.map(w => w.window)
  while (windDir.length < MAX_WINDS) windDir.push(new THREE.Vector3())
  while (windGain.length < MAX_WINDS) windGain.push(0)
  while (windEnd.length < MAX_WINDS) windEnd.push(-1)
  const frameTex = frameTexture(p.frames)
  const identity: Pair[] = [[0, 1]]
  return new THREE.ShaderMaterial({
    defines: {
      SOFT_PARTICLES: p.softDepthSlope === undefined ? 0 : 1, DISPLAY_LOD: p.lod ? 1 : 0,
      IGNORE_WORLD_SCALE: p.ignoreWorldScale ? 1 : 0,
      ALPHA_SEGMENTS: p.alphaSegments?.keys.length ?? 0,
      PARTICLE_SPIN_CURVE: p.spinOverLife ? 1 : 0,
      SIZE_X_SEGMENTS: p.sizeXSegments?.keys.length ?? 0,
      SIZE_Y_SEGMENTS: p.sizeYSegments?.keys.length ?? 0,
      SPIN_SEGMENTS: p.spinSegments?.keys.length ?? 0,
      FORCE_COUNT: p.constantForces?.length ?? 0,
      SIMPLE_FORCE: p.simpleForce ? 1 : 0,
      RATE_FRESNEL: p.fresnel ? 1 : 0,
      FORCE_STEPS: Math.ceil((p.life + p.lifeVariation) * 60),
      STRETCH_VELOCITY: p.stretchVelocity ? 1 : 0,
      PARTICLE_GRAVITY: p.particleGravity ? 1 : 0,
      FREQUENCY_WINDS: p.frequencyWinds?.length ?? 0,
      BIRTH_TINT: p.birthTint ? 1 : 0,
      NESTED_PARTICLES: nested && p.nestedSource ? 1 : 0,
      OVER_LIFE_FORCE: p.overLifeForce ? 1 : 0,
      DIRECTED_PLANE: p.orientation && p.orientation !== 1 ? 1 : 0,
    },
    uniforms: {
      ...softParticleUniforms(p.softDepthSlope),
      ...frequencyWindUniforms(p.frequencyWinds),
      ...nestedUniforms(p, nested, curveUniform),
      ...alphaSegmentUniforms(p.alphaSegments),
      ...spriteSegmentUniforms('SizeX', p.sizeXSegments),
      ...spriteSegmentUniforms('SizeY', p.sizeYSegments),
      ...spriteSegmentUniforms('Spin', p.spinSegments),
      uLocalFacing: { value: new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(
        p.basis ? new THREE.Quaternion().fromArray(p.basis).normalize() : new THREE.Quaternion())) },
      uParticleGravity: { value: curveUniform(p.particleGravity ?? identity) },
      uPivot: { value: new THREE.Vector2(...(p.pivot ?? [0, 0])) },
      uStretchVelocity: { value: new THREE.Vector2(...(p.stretchVelocity ?? [0, 0])) },
      uPlaneAxis: { value: p.orientation ?? 1 },
      uRateFresnel: { value: new THREE.Vector2(...(p.fresnel ?? [0, 1])) },
      uSimpleX: { value: curveUniform(p.simpleForce?.axes[0] ?? identity) },
      uSimpleY: { value: curveUniform(p.simpleForce?.axes[1] ?? identity) },
      uSimpleZ: { value: curveUniform(p.simpleForce?.axes[2] ?? identity) },
      uSimpleIsWorldAligned: { value: p.simpleForce?.world ? 1 : 0 },
      uSimpleOverLife: { value: curveUniform(p.simpleForce?.overLife ?? identity) },
      uNativeForces: { value: p.constantForces?.map(({ power, mode }) =>
        new THREE.Vector4(power[0], power[2], power[1], mode)) ?? [] },
      uForceWindow: { value: p.constantForces?.map(({ window }) => new THREE.Vector2(...window)) ?? [] },
      uBirthStart: { value: p.birthWindow?.[0] ?? p.spawnWindow?.[0] ?? 0 },
      ...particleBlendUniforms(p.blend, p.fuseBlendEdges),
      uTime: { value: 0 },
      uEmitterOffset: { value: new THREE.Vector3(...(p.emitterOffset ?? [0, 0, 0])) },
      uSprite: { value: texture },
      uFrameRects: { value: frameTex },
      uFrameCount: { value: p.frames.length },
      uHasFrameAnim: { value: (p.frameFPS ?? 0) > 0 ? 1 : 0 },
      uFrameFPS: { value: p.frameFPS ?? 0 },
      uLoopFrames: { value: p.loopFrames === false ? 0 : 1 },
      uHasBlendFrames: { value: p.blendFrames ? 1 : 0 },
      uCycle: { value: cycle },
      uAuthoredBirths: { value: p.layerLoop ? 2 : p.mapSingleCycle || ((p.birthWindow || p.spawnWindow) && p.repeatCount) ? 1 : 0 },
      uMapSingleCycle: { value: p.mapSingleCycle || p.layerLoop ? 1 : 0 },
      uBirthEnd: { value: (p.layerLoop?.finish ?? p.birthWindow?.[1] ?? p.spawnWindow?.[1] ?? p.duration) + (p.nestedSource?.source.birthWindow[1] ?? 0) },
      uStopAt: { value: p.stopAt ?? -1 },
      uOffset: { value: p.offset },
      uDuration: { value: p.layerLoop ? mapParticleLoopCycle(p.duration) : p.duration },
      uRepeatCount: { value: p.repeatCount ?? 0 },
      uPrewarm: { value: p.prewarm ?? 0 },
      uColor: { value: new THREE.Vector3(...p.color) },
      uHasColorCurve: { value: p.colorOverLife ? 1 : 0 },
      uColorCurveR: { value: curveUniform(p.colorOverLife?.[0] ?? identity) },
      uColorCurveG: { value: curveUniform(p.colorOverLife?.[1] ?? identity) },
      uColorCurveB: { value: curveUniform(p.colorOverLife?.[2] ?? identity) },
      uAlpha: { value: p.alpha },
      uAlphaCurve: { value: curveUniform(p.alphaOverLife) },
      uSizeCurve: { value: curveUniform(p.sizeOverLife) },
      // No dedicated Y curve means the exporter guarantees X == Y curves, so
      // the Y axis follows the X over-life curve.
      uSizeCurveY: { value: curveUniform(p.sizeOverLifeY ?? p.sizeOverLife) },
      uSpinCurve: { value: curveUniform(p.spinOverLife ?? identity) },
      uVelocityCurve: { value: curveUniform(p.velocityOverLife ?? identity) },
      uAnimSpeedCurve: { value: curveUniform(p.animSpeedOverLife ?? identity) },
      uHasAnimSpeed: { value: p.animSpeedOverLife ? 1 : 0 },
      uWindDir: { value: windDir },
      uWindGain: { value: windGain },
      uWindEnd: { value: windEnd },
      uWindCount: { value: winds.length },
      uLodDistances: { value: new THREE.Vector4(...distances) },
      uLodMask: { value: new THREE.Vector4(...lod.map(Number)) },
    },
    vertexShader: ambientParticleVertex(p),
    fragmentShader: ambientParticleFragment(p.blend),
    ...particleBlendState(p.blend),
    userData: { mapFog: p.mapFog },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
}
