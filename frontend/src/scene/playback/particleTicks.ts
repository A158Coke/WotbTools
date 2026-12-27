// CPU particle schedules use the client's 60 Hz update grid. A product
// such as 2.05 * 60 is only an estimate. Test the boundary in seconds,
// keeping the authored window origin and both adjacent doubles distinct.
export const particleHz = 60

export function completedTicks(seconds: number, origin = 0) {
  const tick = Math.round((seconds - origin) * particleHz)
  return origin + tick / particleHz > seconds ? tick - 1 : tick
}

// Use the same absolute-time comparison for repeating emitter windows.
export function completedCycles(seconds: number, origin: number, duration: number) {
  const cycle = Math.round((seconds - origin) / duration)
  return origin + cycle * duration > seconds ? cycle - 1 : cycle
}

export function firstTickAfter(seconds: number) {
  return completedTicks(seconds) + 1
}

export function ticksUntil(seconds: number, origin = 0) {
  const tick = Math.round((seconds - origin) * particleHz)
  return origin + tick / particleHz >= seconds ? tick : tick + 1
}

// A lifetime just above an integral step can round back to that step
// when added to the birth. Compare the bounding ticks before using the
// continuous age in the last fractional interval.
export function stillAlive(seconds: number, born: number, life: number, origin = 0) {
  const steps = ticksUntil(life)
  const retired = born + steps
  if (seconds >= origin + retired / particleHz) return false
  if (seconds <= origin + (retired - 1) / particleHz || steps / particleHz === life) return true
  return seconds - (origin + born / particleHz) < life
}
