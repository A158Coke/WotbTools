type MapBattlePeriod = { period: number; clock: number }

export function mapBattleStart(periods: readonly MapBattlePeriod[] | null | undefined): number | undefined {
  return periods?.find(point => point.period === 3 && Number.isFinite(point.clock))?.clock
}

/** Effects tied to a battle event need an authoritative raw replay anchor. */
export function battleEffectTime(replaySeconds: number, startRaw: number | null | undefined): number {
  return typeof startRaw === 'number' && Number.isFinite(startRaw) ? replaySeconds - startRaw : -1
}
