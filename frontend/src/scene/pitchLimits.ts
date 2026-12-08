import { fetchTankJsonCached } from './agentData.js'
import { mapLimit } from './playback/util.js'

const PITCH_LIMITS_CONCURRENCY = 6

export interface PitchRange {
  dep: number
  ele: number
  front?: number[]
  back?: number[]
  transition?: number
}

export interface TankPitchConfig {
  pitch_limits?: { max?: number; min?: number; front?: number[]; back?: number[]; transition?: number } | null
}

export interface PitchLimitVehicle {
  nickname: string
  tank_id: number
}

function abortReasonOf(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Aborted', 'AbortError')
}

export async function buildPitchLimits(
  vehicles: readonly PitchLimitVehicle[] | null | undefined,
  signal?: AbortSignal,
): Promise<Record<string, PitchRange>> {
  if (signal?.aborted) throw abortReasonOf(signal)
  const limits: Record<string, PitchRange> = {}
  const byTank = new Map<number, string[]>()
  for (const v of vehicles || []) {
    if (v.nickname && v.tank_id) {
      let names = byTank.get(v.tank_id)
      if (!names) { names = []; byTank.set(v.tank_id, names) }
      names.push(v.nickname)
    }
  }
  if (!byTank.size) return limits
  const tankRange = new Map<number, PitchRange>()
  const stopped = () => Boolean(signal?.aborted)
  await mapLimit([...byTank.keys()], PITCH_LIMITS_CONCURRENCY, async (tid) => {
    if (stopped()) return
    try {
      const data = await fetchTankJsonCached<{ configs?: TankPitchConfig[] | null }>(tid, signal)
      if (stopped()) return
      const cfgs = data?.configs || []
      const pl = cfgs.length ? cfgs[cfgs.length - 1].pitch_limits : null
      if (pl && pl.max != null && pl.min != null) {
        tankRange.set(tid, {
          dep: pl.max,
          ele: -pl.min,
          ...(pl.front ? { front: pl.front } : {}),
          ...(pl.back ? { back: pl.back } : {}),
          ...(pl.transition != null ? { transition: pl.transition } : {}),
        })
      }
    } catch { /* 数据缺失保留空锚定；取消由下方统一抛出 */ }
  }, stopped)
  if (signal?.aborted) throw abortReasonOf(signal)
  for (const [tid, names] of byTank) {
    const range = tankRange.get(tid)
    if (!range) continue
    for (const nick of names) limits[nick] = range
  }
  return limits
}
