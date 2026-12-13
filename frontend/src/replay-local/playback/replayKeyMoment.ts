import type { BattlePlaybackDataset } from '../../types/playback-v2.js'
import type { ReplayClock } from '../canonical/facts.js'

export interface ReplayKeyMomentRequest {
  id: number
  file: File
  sourceId: string
  selectionRevision: number
  accountId: number | null
  kind: 'death' | 'start'
}

export type ReplayKeyMomentOutcome =
  | { status: 'located'; timeSec: number; firstDeath: boolean }
  | { status: 'started'; timeSec: number }
  | { status: 'no-event' | 'invalid-clock' | 'missing-identity' | 'unavailable' | 'error' }

export type ReplayKeyMomentReceipt = { request: ReplayKeyMomentRequest } & ReplayKeyMomentOutcome

export function resolveReplayKeyMoment(
  dataset: BattlePlaybackDataset,
  clock: ReplayClock | null,
  streamEndSec: number | null,
  request: Pick<ReplayKeyMomentRequest, 'kind' | 'accountId'>,
): ReplayKeyMomentOutcome {
  if (!Number.isFinite(dataset.durationSec) || dataset.durationSec <= 0) return { status: 'unavailable' }
  if (request.kind === 'start') return { status: 'started', timeSec: 0 }

  const recorder = dataset.recorderAccountId
  if (recorder === null || !Number.isSafeInteger(recorder) || recorder <= 0
    || (request.accountId !== null && request.accountId !== recorder)
    || dataset.limitations.includes('TEAM_ENTITY_MAPPING_CONFLICT')) {
    return { status: 'missing-identity' }
  }
  if (!clock || clock.estimated || !Number.isFinite(clock.startRaw)
    || !Number.isFinite(clock.durationSec) || clock.durationSec <= 0) {
    return { status: 'invalid-clock' }
  }

  // The dataset already uses the player's time origin. Settlement duration may outlast the recorded stream.
  const end = Math.min(dataset.durationSec, clock.durationSec, streamEndSec ?? Infinity)
  const deaths = dataset.events.filter(event => event.type === 'DESTROYED' && event.accountId === recorder)
  if (!deaths.length) return { status: 'no-event' }
  const times = deaths.map(event => event.timeSec).filter(time => Number.isFinite(time) && time >= 0 && time <= end)
  if (!times.length) return { status: 'invalid-clock' }
  const first = times.reduce((earliest, time) => Math.min(earliest, time))
  return { status: 'located', timeSec: first, firstDeath: times.some(time => time > first) }
}
