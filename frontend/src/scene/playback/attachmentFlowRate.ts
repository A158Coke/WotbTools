import { type ShaderMaterial, Vector4 } from 'three'
import type { AmbientParticles } from './ambientParticles.js'
import { bindParticleWindow } from './mapEffectClock.js'
import { completedCycles, completedTicks, particleHz } from './particleTicks.js'

// A prewarmed effect reaches its authored end before the next update clears
// it and runs the warmup again. Keep the last birth and fractional age apart
// so the shader never has to subtract two times near 10,000 seconds.
export function bindFlowClock(material: ShaderMaterial, p: AmbientParticles) {
  const warm = p.prewarm!, period = p.duration - warm
  const clock = new Vector4(0, 0, p.count, Math.ceil(p.count * (p.life + p.lifeVariation)))
  material.uniforms.uFlowClock = { value: clock }
  function sample(time: number) {
    if (time < p.offset) {
      clock.x = -1
      return
    }
    let cycle = completedCycles(time, p.offset, period)
    if (cycle > 0 && time === p.offset + cycle * period) cycle--
    const start = p.offset + cycle * period
    const births = Math.floor(completedTicks(time, start) / (particleHz / p.count))
    clock.x = warm * p.count + births
    clock.y = time - (start + births / p.count)
  }
  sample(0)
  bindParticleWindow(material, sample)
}

// The CPU supplies a full ring after each warmup. Each slot represents the
// most recent birth of that index. The newest particle starts at age zero.
export const flowAge = /* glsl */ `
  int slots = int(uFlowClock.w);
  int previous = (int(uFlowClock.x) - 1 - gl_InstanceID) % slots;
  float age = float(previous) / uFlowClock.z + uFlowClock.y;
  float warmAge = max(0.0, round(uPrewarm * uFlowClock.z) - uFlowClock.x + float(previous)) / uFlowClock.z;
  float effectTime = uFlowClock.x / uFlowClock.z + uFlowClock.y;
`

// Position advances before each acceleration. The sum of n impulses at dt,
// 2dt, ..., n*dt is n*dt*(age-(n+1)*dt/2). Warmup is 30 Hz. From the
// first displayed frame onwards the preview advances on its 60 Hz grid.
export const flowGravity = /* glsl */ `
  float liveAge = max(age - warmAge, 0.0);
  float liveSteps = floor(liveAge * 60.0) / 60.0;
  float fall = warmAge * (age - 0.5 * (warmAge + 1.0/30.0))
             + liveSteps * (liveAge - 0.5 * (liveSteps + 1.0/60.0));
  worldDisplacement = worldSpeed * age;
  worldDisplacement.y -= uNativeForces[0].x * fall;
`
