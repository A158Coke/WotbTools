import type { ShaderMaterial } from 'three'
import { createReplayActions } from './replayActions.js'

export type MapBattlePeriod = { period: number; clock: number; remaining_s?: number }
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
function schedulePeriods(periods: Periods) {
  let start = Infinity
  const timeline = createReplayActions((periods ?? []).flatMap(point => {
    if (point?.period !== 3 || !Number.isFinite(point.clock)) return []
    start = Math.min(start, point.clock)
    return [{ key: 'timer', at: point.clock, value: point }]
  }))
  return (sceneSeconds: number): MapEffectTime => {
    const timer = timeline(sceneSeconds).get('timer')
    return mapTimeAt(sceneSeconds, start, timer)
  }
}

export function mapTimeAt(sceneSeconds: number, start: number, timer?: MapBattlePeriod): MapEffectTime {
  if (!timer) return { sceneSeconds, battleSeconds: -1 }
  return { sceneSeconds, battleSeconds: sceneSeconds - start, remainingSeconds: remainingAt(timer, sceneSeconds) }
}

export function replayMapTime(sceneSeconds: number, periods: Periods): MapEffectTime {
  return schedulePeriods(periods)(sceneSeconds)
}

// Each render loop owns its preview. Only the preview host simulates battle start.
export function createMapEffectClock() {
  let epoch: number | undefined
  let elapsed = 0
  let clock: { periods: Periods; length: number; sample: ReturnType<typeof schedulePeriods> } | undefined
  return {
    preview(session: number, dt: number): MapEffectTime {
      if (epoch !== session) {
        epoch = session
        elapsed = 0
      }
      elapsed += dt
      return { sceneSeconds: elapsed, battleSeconds: elapsed }
    },
    replay(seconds: number, periods: Periods) {
      const length = periods?.length ?? 0
      if (!clock || clock.periods !== periods || clock.length !== length) {
        clock = { periods, length, sample: schedulePeriods(periods) }
      }
      return clock.sample(seconds)
    },
  }
}

const particleWindows = new WeakMap<ShaderMaterial, (time: number) => void>()

export function bindParticleWindow(material: ShaderMaterial, sample: (time: number) => void) {
  particleWindows.set(material, sample)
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
    const seconds = material.userData.startEvent === 'battleStart' ? time.battleSeconds : time.sceneSeconds
    material.uniforms.uTime.value = seconds
    particleWindows.get(material)?.(seconds)
  }
  fog?.update(time)
}
