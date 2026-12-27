import { Vector2, Vector4, type ShaderMaterial } from 'three'
import { completedCycles, completedTicks, firstTickAfter, particleHz } from './particleTicks.js'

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
    && end - start >= 1 / particleHz && end - start <= life && life <= singleLoop.gap
    && singleLoop.finish >= end && singleLoop.finish <= duration
}

export function pulseClock({ singleLoop, start, end }: Layer) {
  if (!singleLoop) return null
  return new Vector4(
    firstTickAfter(start) / particleHz,
    (firstTickAfter(end) + firstTickAfter(singleLoop.gap)) / particleHz,
    firstTickAfter(singleLoop.gap + (end - start)) / particleHz, singleLoop.finish,
  )
}

export function pulseBirth(time: number, pulse: Vector4, sample?: Vector2, origin = 0) {
  const second = Math.round(pulse.y * particleHz)
  const stride = Math.round(pulse.z * particleHz)
  const cycle = Math.floor((completedTicks(time, origin) - second) / stride)
  if (sample) sample.y = Math.max(0, cycle + 1)
  return cycle < 0 ? pulse.x : (second + cycle * stride) / particleHz
}

// Visibility and the ordinal for sprite randomization must be decided
// before converting to shader floats. Adjacent doubles can map to one float.
export function pulseAge(material: ShaderMaterial, sample?: Vector2) {
  const u = material.uniforms
  const time = u.uTime.value
  const offset = u.uOffset.value
  const start = offset - u.uPrewarm.value
  const duration = u.uDuration.value
  const repeats = u.uRepeatCount.value
  const stop = u.uStopAt.value
  if (time < offset || (stop >= 0 && time >= stop) || (repeats > 0 && time >= start + duration * repeats)) return -1
  // Compare absolute times even after a delayed start or a full repeat.
  // Subtracting the origin first can put the first visible frame one ULP early.
  const origin = material.defines.PLAY_ONCE ? start : start + completedCycles(time, start, duration) * duration
  const pulse: Vector4 = u.uPulse.value
  const birth = pulseBirth(time, pulse, sample, origin)
  if (time < origin + birth || birth > pulse.w) return -1
  const life = u.uLife?.value ?? u.uTiming.value.z
  const ticks = Math.round(life * particleHz)
  const death = ticks / particleHz === life
    ? (Math.round(birth * particleHz) + ticks) / particleHz
    : birth + life
  return time < origin + death ? time - (origin + birth) : -1
}

export function bindSinglePulse(material: ShaderMaterial) {
  const sample = new Vector2(-1, 0)
  material.uniforms.uPulseSample = { value: sample }
  material.onBeforeRender = () => {
    sample.x = pulseAge(material, sample)
    material.uniformsNeedUpdate = true
  }
}

export const singlePulseShader = `
  #if SINGLE_LOOP
    uniform vec2 uPulseSample;
  #endif
`
