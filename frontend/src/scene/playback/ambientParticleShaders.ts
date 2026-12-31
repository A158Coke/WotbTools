import { burstAgeGlsl, burstClockGlsl, burstForceGlsl } from './attachmentBurstGeometry.js'
import { linearParticleSampler, frameTexture, particleAtlasViews, socketForceTexture } from './particleTextures.js'
import { pointUniforms, pointVertex } from './attachmentPointGravity.js'
import { usesRateClock, bindRateClock, rateAge, flowGravity, rateMapVaryings } from './attachmentFlowRate.js'
import { forceStep, amplitudeCurve, gravityCurve } from './ambientParticleForces.js'
import { mapParticleLoopCycle } from './mapParticleLoops.js'
import { nestedSourceGlsl, nestedUniforms, type NestedPaths } from './mapNestedParticles.js'
import { frequencyWindGlsl, frequencyWindUniforms } from '../particleWindNoise.js'
import * as THREE from 'three'
import { alphaSegmentsGlsl, alphaSegmentUniforms, spriteSegmentCode, spriteSegmentUniforms } from './attachmentAlphaCurve.js'
import { particleBlendState, particleBlendUniforms } from './particleBlending.js'
import { softParticleDistance, softParticleUniforms, softParticleVertex } from './softParticleShader.js'
import { BIRTH_TINT_VARYING, CURVE_GLSL, CURVE_KEYS, ambientParticleFragment } from './ambientParticleFragment.js'
import type { AmbientParticles } from './ambientParticles.js'

export { CURVE_KEYS } from './ambientParticleFragment.js'

type Pair = [number, number]
export const MAX_WINDS = 4
const FORCE_STEP_BUCKETS = [32, 64, 128, 256, 360] as const

export function bucketForceSteps(steps: number): number {
  if (!Number.isFinite(steps) || steps <= 0) return 0
  for (const bucket of FORCE_STEP_BUCKETS) {
    if (steps <= bucket) return bucket
  }
  return Math.ceil(steps / 256) * 256
}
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
      #if JOINT_BURST
        attribute float aJointAge;
        attribute vec4 aJointSpin;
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
      #if SOCKET_FORCE
        uniform sampler2D uSocketForces;
        uniform int uSocketFrequency;
        uniform int uSocketBirthStep;
      #endif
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
      uniform int uForceSteps;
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
      uniform float uForceCycle;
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
      ${rateMapVaryings}
      ${p.detachedBurst ? burstClockGlsl : ''}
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
      ${spriteSegmentCode('Turbulence', p.turbulenceCurve)}
      ${spriteSegmentCode('WindAmplitude', amplitudeCurve(p))}
      ${spriteSegmentCode('Velocity', p.velocitySegments)}
      ${spriteSegmentCode('Gravity', gravityCurve(p))}
      ${p.pointGravity ? pointVertex(p.pointGravity) : regularVertex(p)}`

function regularVertex(p: AmbientParticles) {
  return /* glsl */ `void main() {
        vec4 center = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float elapsed = max(uTime - uOffset, 0.0) + uPrewarm;
        #if JOINT_BURST
          float age = aJointAge;
          if (age < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          float effectTime = elapsed;
        #elif DETACHED_BURST
          ${burstAgeGlsl}
        #elif RATE_CLOCK
          if (uRateClock.x < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          ${rateAge}
        #else
        float effectTime = (uAuthoredBirths > 1.5 || (uAuthoredBirths > 0.5 && uMapSingleCycle < 0.5)) ? mod(elapsed, uDuration) : elapsed;
        float age = effectTime >= aState.x
          ? (uMapSingleCycle > 0.5 ? effectTime - aState.x : mod(effectTime - aState.x, uCycle))
          : (uMapSingleCycle > 0.5 ? aState.y : uCycle);
        #endif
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
        #if RATE_NOISE
          vOpacity = floor(vOpacity * 255.0) / 255.0;
        #endif
        #if DISPLAY_LOD == 1
          float dist = length(center.xyz);
          int lod = dist < uLodDistances.x ? 0 : dist < uLodDistances.y ? 1 : dist < uLodDistances.z ? 2 : 3;
          vOpacity *= uLodMask[lod];
        #endif
        #if !RATE_CLOCK && !DETACHED_BURST && !JOINT_BURST
        // The CPU clock already checked both the active window and the slot.
        if (uTime < uOffset || (uStopAt >= 0.0 && uTime >= uStopAt) || (uRepeatCount > 0.0 && elapsed >= uDuration * uRepeatCount)
            || (uAuthoredBirths > 0.5 && (effectTime < aState.x || effectTime - age > uBirthEnd))) vOpacity = 0.0;
        #endif
        if (vOpacity <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        #if RATE_FLOW
          vec2 phase = fract(age * uFlowRateAndStrength.x + vec2(0.0, 0.5)) - 0.5;
          vFlowData = vec3(phase * uFlowRateAndStrength.y, abs(phase.x * 2.0));
        #endif
        float velocityFactor = curveIntegral(uVelocityCurve, overLife);
        vec3 displacement = aMotion.xyz * (aMotion.w * aState.y * velocityFactor);
        #if FORCE_COUNT > 0 || SIMPLE_FORCE || PARTICLE_GRAVITY || FREQUENCY_WINDS > 0 || OVER_LIFE_FORCE
          vec3 worldSpeed = mat3(modelMatrix) * aMotion.xyz * aMotion.w;
          vec3 worldDisplacement = vec3(0.0);
          #if DETACHED_BURST
            ${burstForceGlsl}
          #elif RATE_FLOW
            ${flowGravity}
          #elif !RATE_NOISE
          const float stepTime = 1.0 / 60.0;
          for (int step = 0; step < FORCE_STEPS; step++) {
            if (step >= uForceSteps) break;
            float dt = clamp(age - float(step) * stepTime, 0.0, stepTime);
            if (dt <= 0.0) break;
            float particleTime = float(step) * stepTime + dt;
            worldDisplacement += worldSpeed * (dt * ${p.velocitySegments ? 'segmentedVelocity(' : 'curveAt(uVelocityCurve, '}particleTime / aState.y));
            float layerTime = effectTime - age - uBirthStart + particleTime;
            // Steady looping rows have no birthWindow/layerLoop clock of their
            // own; repeat the authored force/wind windows on the effect cycle.
            float forceTime = uForceCycle > 0.0 ? mod(layerTime, uForceCycle) : layerTime;
            ${forceStep(p)}
            #if PARTICLE_GRAVITY
              worldSpeed.y -= curveAt(uParticleGravity, particleTime / aState.y) * dt;
            #endif
            #if SIMPLE_FORCE
              #if SOCKET_FORCE
                // Position and velocity detach at birth. The acceleration
                // continues to follow the joint at each integration tick.
                int birth = (gl_InstanceID + 1) * uSocketBirthStep;
                int tick = birth + (step + 1) * (uSocketFrequency / 60);
                vec3 acceleration = mat3(modelMatrix) * texelFetch(uSocketForces, ivec2(tick, 0), 0).xyz;
              #else
                vec3 local = vec3(curveAt(uSimpleX, forceTime), curveAt(uSimpleY, forceTime), curveAt(uSimpleZ, forceTime));
                vec3 acceleration = uSimpleIsWorldAligned == 1 ? vec3(local.x, local.z, -local.y)
                  : mat3(modelMatrix) * uLocalFacing * local;
              #endif
              worldSpeed += acceleration * (dt * curveAt(uSimpleOverLife, particleTime / aState.y));
            #endif
            #if OVER_LIFE_FORCE
              worldSpeed += mat3(modelMatrix) * uOverLifeForce * (dt * curveAt(uOverLifeAcceleration, particleTime / aState.y));
            #endif
          }
          #endif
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
            if (step >= uForceSteps) break;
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
          #if SOCKET_STRETCH
            // WGC 0xb69b21..0xb69cd0 rotates local velocity by the current
            // quaternion. A joint's unit conversion must not scale it.
            vec3 along = normalize(viewBasis * aMotion.xyz);
            float stretch = uStretchVelocity.x + uStretchVelocity.y * aMotion.w;
          #else
            #if FORCE_COUNT > 0 || SIMPLE_FORCE || PARTICLE_GRAVITY || FREQUENCY_WINDS > 0 || OVER_LIFE_FORCE
              // Stretch follows the integrated speed, including drag/gravity.
              vec3 speed = mat3(viewMatrix) * worldSpeed;
            #else
              vec3 speed = mat3(modelViewMatrix) * (aMotion.xyz * aMotion.w);
            #endif
            float velocity = length(speed);
            vec3 along = velocity < 1e-6 ? mat3(viewMatrix) * vec3(0.0, 1.0, 0.0) : speed;
            float stretch = uStretchVelocity.y + (velocity < 1e-6 ? 0.0 : uStretchVelocity.x / velocity);
          #endif
          vec3 across = cross(along, vec3(0.0, 0.0, -1.0));
          float width = length(across);
          if (width > 0.0) across /= width;
          along *= stretch;
          #if JOINT_BURST
            // WGC 0xb65432: combine both spin axes with the live
            // stretched frame before applying the pivoted corners.
            if (width == 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
            vec3 normalAxis = normalize(cross(across, along));
            vec2 s = aJointSpin.xy, c = aJointSpin.zw;
            vec3 side = c.y * across - s.y * along;
            vec3 top = c.x * (s.y * across + c.y * along) - s.x * normalAxis;
            center.xyz += top * corner.y - side * corner.x;
          #else
            center.xyz -= across * rotated.x - along * rotated.y;
          #endif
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
        // @garageFogView
        // @mapFogView center.xyz
        #include <logdepthbuf_vertex>
      }`
}

function curveUniform(keys: Pair[]) {
  const filled = keys.map(([t, v]) => new THREE.Vector2(t, v))
  while (filled.length < CURVE_KEYS) filled.push(filled[filled.length - 1])
  return filled
}

export function makeParticleMaterial(
  p: AmbientParticles, texture: THREE.Texture, cycle: number, nested?: NestedPaths, auxiliary?: THREE.Texture | null,
  atlasView = particleAtlasViews(),
) {
  if ((p.pointGravity || p.detachedBurst) && !linearParticleSampler(texture, THREE.ClampToEdgeWrapping)) throw new Error('Invalid particle atlas')
  if ((p.flow || p.noise) && (!auxiliary || !linearParticleSampler(texture, THREE.ClampToEdgeWrapping)
      || !linearParticleSampler(auxiliary, THREE.RepeatWrapping))) {
    throw new Error('Missing or incompatible particle ' + (p.flow ? 'flow' : 'noise') + ' texture')
  }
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
  const forceCycle = p.forceCycle ?? 0
  const usesForceLoop = Boolean((p.constantForces?.length ?? 0) > 0 || p.simpleForce || p.particleGravity
    || (p.frequencyWinds?.length ?? 0) > 0 || p.overLifeForce || (p.spinSegments?.keys.length ?? 0) > 0)
  const rawForceSteps = usesForceLoop ? Math.max(0, Math.ceil((p.life + p.lifeVariation) * 60)) : 0
  const forceStepsBucket = bucketForceSteps(rawForceSteps)
  const opacity = p.noise?.erosion ?? p.alphaSegments
  const material = new THREE.ShaderMaterial({
    defines: {
      SOFT_PARTICLES: p.softDepthSlope === undefined ? 0 : 1, DISPLAY_LOD: p.lod ? 1 : 0,
      IGNORE_WORLD_SCALE: p.ignoreWorldScale ? 1 : 0,
      ALPHA_SEGMENTS: opacity?.keys.length ?? 0,
      PARTICLE_SPIN_CURVE: p.spinOverLife ? 1 : 0,
      SIZE_X_SEGMENTS: p.sizeXSegments?.keys.length ?? 0,
      SIZE_Y_SEGMENTS: p.sizeYSegments?.keys.length ?? 0,
      SPIN_SEGMENTS: p.spinSegments?.keys.length ?? 0,
      FORCE_COUNT: p.constantForces?.length ?? 0,
      ORDERED_FORCES: p.orderedWorldForces === 1 ? 1 : 0,
      SIMPLE_FORCE: p.simpleForce ? 1 : 0, SOCKET_FORCE: p.socketForces ? 1 : 0,
      RATE_FRESNEL: p.fresnel ? 1 : 0,
      RATE_CLOCK: usesRateClock(p) ? 1 : 0,
      DETACHED_BURST: p.detachedBurst ? 1 : 0,
      JOINT_BURST: 0,
      RATE_FLOW: p.flow ? 1 : 0, RATE_NOISE: p.noise ? 1 : 0,
      FORCE_STEPS: forceStepsBucket,
      STRETCH_VELOCITY: p.stretchVelocity ? 1 : 0,
      SOCKET_STRETCH: p.socketStretch ? 1 : 0,
      PARTICLE_GRAVITY: p.particleGravity ? 1 : 0,
      FREQUENCY_WINDS: p.frequencyWinds?.length ?? 0,
      BIRTH_TINT: p.birthTint ? 1 : 0,
      NESTED_PARTICLES: nested && p.nestedSource ? 1 : 0,
      OVER_LIFE_FORCE: p.overLifeForce ? 1 : 0,
      DIRECTED_PLANE: p.orientation && p.orientation !== 1 ? 1 : 0,
    },
    uniforms: {
      ...pointUniforms(p.pointGravity),
      ...softParticleUniforms(p.softDepthSlope),
      ...frequencyWindUniforms(p.frequencyWinds),
      ...nestedUniforms(p, nested, curveUniform),
      ...alphaSegmentUniforms(opacity),
      ...spriteSegmentUniforms('SizeX', p.sizeXSegments),
      ...spriteSegmentUniforms('SizeY', p.sizeYSegments),
      ...spriteSegmentUniforms('Spin', p.spinSegments),
      ...spriteSegmentUniforms('Turbulence', p.turbulenceCurve),
      ...spriteSegmentUniforms('WindAmplitude', amplitudeCurve(p)),
      ...spriteSegmentUniforms('Velocity', p.velocitySegments),
      ...spriteSegmentUniforms('Gravity', gravityCurve(p)),
      uForceSteps: { value: rawForceSteps },
      uLocalFacing: { value: new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(
        p.basis ? new THREE.Quaternion().fromArray(p.basis).normalize() : new THREE.Quaternion())) },
      uParticleGravity: { value: curveUniform(p.particleGravity ?? identity) },
      uPivot: { value: new THREE.Vector2(...(p.pivot ?? [0, 0])) },
      uStretchVelocity: { value: new THREE.Vector2(...(p.stretchVelocity ?? [0, 0])) },
      uPlaneAxis: { value: p.orientation ?? 1 },
      uRateFresnel: { value: new THREE.Vector2(...(p.fresnel ?? [0, 1])) },
      ...(p.socketForces ? {
        uSocketForces: { value: socketForceTexture(p.socketForces.values) },
        uSocketFrequency: { value: p.socketForces.frequency },
        uSocketBirthStep: { value: p.socketForces.frequency / p.count },
      } : {}),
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
      uSprite: { value: atlasView(texture) },
      ...(p.flow ? {
        uFlow: { value: auxiliary },
        uFlowRateAndStrength: { value: new THREE.Vector2(p.flow.speed, p.flow.strength) },
      } : {}),
      ...(p.noise ? {
        uNoise: { value: auxiliary },
        uNoiseParams: { value: new THREE.Vector3(...p.noise.scroll, p.noise.scale) },
      } : {}),
      uFrameRects: { value: frameTex },
      uFrameCount: { value: p.frames.length },
      uHasFrameAnim: { value: (p.frameFPS ?? 0) > 0 ? 1 : 0 },
      uFrameFPS: { value: p.frameFPS ?? 0 },
      uLoopFrames: { value: p.loopFrames === false ? 0 : 1 },
      uHasBlendFrames: { value: p.blendFrames ? 1 : 0 },
      uCycle: { value: cycle },
      uAuthoredBirths: { value: p.layerLoop || (p.countSegments && p.clearOnRestart) ? 2 : p.mapSingleCycle || p.clearOnRestart || ((p.birthWindow || p.spawnWindow) && p.repeatCount) ? 1 : 0 },
      uMapSingleCycle: { value: p.mapSingleCycle || p.layerLoop || p.countSegments ? 1 : 0 },
      uBirthEnd: { value: (p.layerLoop?.finish ?? p.birthWindow?.[1] ?? p.spawnWindow?.[1] ?? p.duration) + (p.parentBurst?.parents.at(-1)?.at ?? p.nestedSource?.source.birthWindow[1] ?? 0) },
      uStopAt: { value: p.stopAt ?? -1 },
      uOffset: { value: p.offset },
      uDuration: { value: p.layerLoop ? mapParticleLoopCycle(p.duration) : p.duration },
      uRepeatCount: { value: p.repeatCount ?? 0 },
      uPrewarm: { value: p.prewarm ?? 0 },
      uForceCycle: { value: forceCycle },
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
    userData: { mapFog: p.mapFog, environmentFog: p.environmentFog },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  if (material.defines.RATE_CLOCK) bindRateClock(material, p)
  return material
}
