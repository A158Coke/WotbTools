import { Vector4 } from 'three'
import { mapParticleLoopCycle } from './mapParticleLoops.js'

export interface SingleLoop {
  gap: number
  finish: number
}

interface Layer {
  start: number
  end: number
  duration: number
  life: number
  singleLoop?: SingleLoop
}

// One eligible birth per window. The following window cannot begin until
// the last particle has died. Other schedules need a history of live births.
export function validSingleLoop({ start, end, duration, life, singleLoop }: Layer) {
  return !!singleLoop && Number.isFinite(singleLoop.gap) && Number.isFinite(singleLoop.finish)
    && end - start >= 1 / 60 && end - start <= life && life <= singleLoop.gap
    && singleLoop.finish >= end && singleLoop.finish <= duration
}

export function pulseClock({ singleLoop, start, end }: Layer) {
  if (!singleLoop) return null
  return new Vector4(
    mapParticleLoopCycle(start), mapParticleLoopCycle(end) + mapParticleLoopCycle(singleLoop.gap),
    mapParticleLoopCycle(singleLoop.gap + (end - start)), singleLoop.finish,
  )
}

export function pulseBirth(time: number, pulse: Vector4) {
  const cycle = Math.floor((time - pulse.y) / pulse.z)
  return cycle < 0 ? pulse.x : pulse.y + cycle * pulse.z
}

export const singlePulseShader = `
  #if SINGLE_LOOP
    uniform vec4 uPulse;
    vec2 singlePulse(float time) {
      float cycle = floor((time - uPulse.y) / uPulse.z);
      return vec2(cycle < 0.0 ? uPulse.x : uPulse.y + cycle * uPulse.z, max(0.0, cycle + 1.0));
    }
  #endif
`
