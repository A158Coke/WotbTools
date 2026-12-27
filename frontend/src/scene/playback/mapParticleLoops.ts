import { completedTicks, firstTickAfter, particleHz as stepsPerSecond } from './particleTicks.js'

export interface MapParticleLoop {
  finish: number
  gap: number
  gapVariation: number
  activeVariation: number
  startJitter?: [number, number]
}

export function isMapParticleLoop(raw: unknown, duration: number): raw is MapParticleLoop {
  if (!raw || typeof raw !== 'object') return false
  const loop = raw as MapParticleLoop
  return loop.finish > 0 && loop.finish <= duration && duration <= 1024
    && [loop.finish, loop.gap, loop.gapVariation, loop.activeVariation]
      .every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)
    && (loop.startJitter === undefined || (Array.isArray(loop.startJitter) && loop.startJitter.length === 2
      && Number.isSafeInteger(loop.startJitter[0]) && loop.startJitter[0] > 0
      && Number.isFinite(loop.startJitter[1]) && loop.startJitter[1] > 0))
}

export function mapParticleLoopCycle(duration: number): number {
  // The effect restarts on the first simulation step strictly after its duration.
  return firstTickAfter(duration) / stepsPerSecond
}

export function mapParticleLoopBirths(
  window: [number, number], loop: MapParticleLoop, count: number, variation: number,
  limit: number, random: (index: number) => number,
): number[] | null {
  const births: number[] = []
  const last = completedTicks(loop.finish)
  let startFrame = 0
  let start = window[0]
  let end = window[1]
  let pending = 0
  for (let frame = 1; frame <= last; frame++) {
    const localTime = (frame - startFrame) / stepsPerSecond
    if (localTime > end) {
      startFrame = frame
      start = loop.gap + loop.gapVariation * random(frame * 3)
      end = start + (window[1] - window[0]) + loop.activeVariation * random(frame * 3 + 1)
      continue
    }
    if (localTime <= start) continue
    pending += (count + variation * random(frame * 3 + 2)) / stepsPerSecond
    const born = Math.floor(pending + 1e-9)
    if (births.length + born > limit) return null
    pending -= born
    for (let index = 0; index < born; index++) births.push(frame / stepsPerSecond)
  }
  return births
}
