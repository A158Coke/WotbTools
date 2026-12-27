import type { AmbientParticles } from './ambientParticles.js'

export function amplitudeCurve(p: AmbientParticles) {
  return p.frequencyWinds?.find(wind => wind.turbulenceSegments)?.turbulenceSegments
}

export function gravityCurve(p: AmbientParticles) {
  return p.constantForces?.find(force => force.gravitySegments)?.gravitySegments
}

// Only explicitly ordered layers use DAVA world axes and native turbulence.
// Older layers use the existing emitter-space wind and displacement rules.
export function forceStep(p: AmbientParticles) {
  const ordered = p.orderedWorldForces === 1
  const index = p.frequencyWinds?.findIndex(wind => wind.turbulenceSegments) ?? -1
  return /* glsl */ `
  #if FORCE_COUNT > 0
    for (int i = 0; i < FORCE_COUNT; i++) {
      if (forceTime < uForceWindow[i].x || forceTime > uForceWindow[i].y) continue;
      vec4 force = uNativeForces[i];
      if (force.w == 1.0) worldSpeed *= max(vec3(0.0), vec3(1.0) - force.xyz * dt);
      #if !ORDERED_FORCES
        else worldSpeed.y -= force.x * dt;
      #endif
    }
  #endif
  #if FREQUENCY_WINDS > 0
    for (int i = 0; i < FREQUENCY_WINDS; i++) {
      if (forceTime < uFrequencyWindWindow[i].x || forceTime > uFrequencyWindWindow[i].y) continue;
      vec4 wind = uFrequencyWindPower[i];
      vec2 timing = uFrequencyWindTiming[i];
      #if ORDERED_FORCES
        vec3 worldWind = vec3(wind.x, wind.z, -wind.y);
      #else
        vec3 worldWind = mat3(modelMatrix) * wind.xyz;
      #endif
      vec4 turbulence = uFrequencyWindTurbulence[i];
      float phase = particleTime / aState.y;
      float amplitude = ${index < 0 ? 'turbulence.x' : `i == ${index} ? segmentedWindAmplitude(phase) : turbulence.x`};
      if (${ordered ? 'amplitude > 1.1920929e-7' : 'amplitude != 0.0'}) {
        float frequency = ${p.turbulenceCurve ? 'max(0.0, segmentedTurbulence(phase))' : 'turbulence.y'};
        vec3 noise = particleWindNoise3(phase, frequency);
        #if ORDERED_FORCES
          noise = vec3(noise.x, noise.z, -noise.y);
          float windSeed = aWindPercent;
        #else
          float windSeed = fract(sin(aWindColumn * 12.9898 + aState.x * 78.233) * 43758.5453) * 100.0;
        #endif
        if (windSeed < 100.0 - turbulence.z && dot(worldWind, noise) < 0.0) noise = -noise;
        noise *= ${ordered ? 'amplitude' : 'amplitude * dt'};
        if (turbulence.w > 0.5) {
          float nativeSpeed = length(worldSpeed);
          vec3 heading = worldSpeed + noise;
          if (dot(heading, heading) > 0.0) worldSpeed = normalize(heading) * nativeSpeed;
        }
        ${ordered ? '' : 'else '}worldDisplacement += noise * dt;
      }
      float multiplier = ${ordered ? 'timing.x <= 1.1920929e-7 ? 1.0 : ' : ''}timing.y + particleWindNoise(phase, timing.x);
      worldSpeed += worldWind * (wind.w * 100.0 * dt * dt * multiplier);
    }
  #endif
  #if ORDERED_FORCES && FORCE_COUNT > 0
    for (int i = 0; i < FORCE_COUNT; i++) {
      if (uNativeForces[i].w == 2.0 && forceTime >= uForceWindow[i].x && forceTime <= uForceWindow[i].y) {
        worldSpeed.y -= ${gravityCurve(p) ? 'segmentedGravity(particleTime / aState.y)' : 'uNativeForces[i].x'} * dt;
      }
    }
  #endif
  `
}
