import type { AgentPlaybackShot } from '../../api/agent-facets/playbackTypes.js'

export type GunRecoil = readonly [distance: number, backwardSecs: number, forwardSecs: number]

export function gunRecoilProfile(value: unknown): GunRecoil | undefined {
  if (Array.isArray(value) && value.length === 3
    && value.every(part => typeof part === 'number' && Number.isFinite(part))
    && value[0] >= 0 && value[1] > 0 && value[2] > 0) {
    return [value[0], value[1], value[2]]
  }
  return undefined
}

export function shotTimesByVehicle(shots: readonly AgentPlaybackShot[]) {
  const byVehicle = new Map<number, number[]>()
  for (const shot of shots) {
    if (!Number.isFinite(shot.t_fire)) continue
    const times = byVehicle.get(shot.shooter_eid) ?? []
    times.push(shot.t_fire)
    byVehicle.set(shot.shooter_eid, times)
  }
  for (const times of byVehicle.values()) times.sort((a, b) => a - b)
  return byVehicle
}

export function gunRecoilAt(profile: GunRecoil | undefined, times: readonly number[] | undefined,
  t: number, since: number = -Infinity): number {
  if (!profile || !times?.length || !Number.isFinite(t)) return 0
  let lo = 0
  let hi = times.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (times[mid] <= t) lo = mid + 1
    else hi = mid
  }
  const lastShot = times[lo - 1]
  if (lastShot === undefined || lastShot < since) return 0
  const [distance, backward, forward] = profile
  const elapsed = t - lastShot
  if (elapsed >= backward + forward) return 0
  // GunRecoilSystem's phase argument goes from 0 to π in two authored durations.
  const phase = elapsed <= backward ? elapsed / backward : 1 + (elapsed - backward) / forward
  return distance * Math.sin(phase * Math.PI / 2)
}
