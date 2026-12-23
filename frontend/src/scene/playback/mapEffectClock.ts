import type { ShaderMaterial } from 'three'

type MapBattlePeriod = { period: number; clock: number; remaining_s?: number }
type Periods = readonly MapBattlePeriod[] | null | undefined

export interface MapEffectTime {
  readonly sceneSeconds: number
  readonly battleSeconds: number
  // undefined means a legacy period without a timer. null means invalid evidence.
  readonly remainingSeconds?: number | null
}

function remainingAt(timer: MapBattlePeriod, seconds: number) {
  const value = timer.remaining_s
  if (value === undefined) return undefined
  if (!Number.isFinite(value) || value < 0) return null
  return Math.max(0, value - (seconds - timer.clock))
}

// Repeated PERIOD messages correct the countdown without restarting a clip or
// revealing a future correction when the user seeks back across it.
export function replayMapTime(sceneSeconds: number, periods: Periods): MapEffectTime {
  let start = Infinity
  let timer: MapBattlePeriod | undefined
  for (const point of periods ?? []) {
    if (point?.period !== 3 || !Number.isFinite(point.clock) || point.clock > sceneSeconds) continue
    start = Math.min(start, point.clock)
    if (!timer || point.clock >= timer.clock) timer = point
  }
  if (!timer) return { sceneSeconds, battleSeconds: -1 }
  return { sceneSeconds, battleSeconds: sceneSeconds - start, remainingSeconds: remainingAt(timer, sceneSeconds) }
}

// Each render loop owns its preview. Only the preview host simulates battle start.
export function createMapEffectClock() {
  let epoch: number | undefined
  let elapsed = 0
  return {
    preview(session: number, dt: number): MapEffectTime {
      if (epoch !== session) {
        epoch = session
        elapsed = 0
      }
      elapsed += dt
      return { sceneSeconds: elapsed, battleSeconds: elapsed }
    },
    replay: replayMapTime,
  }
}

// Commit a single frame before reflection, soft depth and main rendering.
// Impact layers belong to their state switch and must not get a second clock.
export function applyMapEffects(
  time: MapEffectTime, materials: readonly ShaderMaterial[],
  motion: ((sceneSeconds: number, battleSeconds: number) => void) | undefined,
  fog: { update(time: MapEffectTime): void } | null,
) {
  motion?.(time.sceneSeconds, time.battleSeconds)
  for (const material of materials) {
    if (material.userData.destructibleId !== undefined) continue
    material.uniforms.uTime.value = material.userData.startEvent === 'battleStart'
      ? time.battleSeconds : time.sceneSeconds
  }
  fog?.update(time)
}
