import { toBattleFacts } from './battleFacts.js'
import { finalizeBatch, toPreviewResponse, type ParsedEntry, type PreviewResponse, type ProcessedDataset, type Tankopedia } from './compute/index.js'
import type { ParsedReplayFile } from './parseWorkerProtocol.js'
import type { AgentBattleResult } from '../api/agent-replay-facets.js'
import type { BatchRecorderSummary } from '../types/replay.js'

export function toParsedEntries(files: ParsedReplayFile[]): ParsedEntry[] {
  return files.map((file, sourceIndex) => {
    if (!file.result) {
      return { sourceIndex, sourceName: file.name, battle: null, failureMessage: file.error ?? 'parse failed' }
    }
    try {
      return { sourceIndex, sourceName: file.name, battle: toBattleFacts(file.result), failureMessage: null }
    } catch (error) {
      return { sourceIndex, sourceName: file.name, battle: null, failureMessage: error instanceof Error ? error.message : String(error) }
    }
  })
}

export interface ReplayAnalysisResult {
  dataset: ProcessedDataset
  preview: PreviewResponse
}

function nonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function positiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

// 只对已识别的标准单命模式使用结算寿命筛选早亡。
const SINGLE_LIFE_BONUS_TYPES = new Set([1, 2, 4, 7])

function recorderSummary(result: AgentBattleResult | null, tankopedia: Tankopedia): BatchRecorderSummary | null {
  if (!result || !positiveId(result.author_account_id) || !Array.isArray(result.players)) return null
  const accountId = result.author_account_id
  const matches = result.players.filter(player => player.account_id === accountId)
  const recorder = matches.length === 1 ? matches[0] : null
  const tankId = positiveId(recorder?.tank_id) ? recorder.tank_id : null
  const survived = typeof recorder?.survived === 'boolean' ? recorder.survived : null
  // 对局时长 0 为未提供；单场统计中的真实 0 伤害仍保留。
  const duration = nonNegative(result.result_duration_secs) || nonNegative(result.battle_duration_secs) || null
  const lifeTime = nonNegative(recorder?.life_time_secs)
  const survivalSeconds = survived === true ? duration
    : survived === false && lifeTime !== null && (duration === null || lifeTime <= duration) ? lifeTime : null
  return {
    accountId, tankId, tankName: tankId === null ? null : tankopedia.info(tankId).name,
    damage: nonNegative(recorder?.damage_dealt), survived, survivalSeconds,
    singleLife: SINGLE_LIFE_BONUS_TYPES.has(result.arena_bonus_type ?? 0),
  }
}

export function analyzeReplayBatch(files: ParsedReplayFile[], tankopedia: Tankopedia): ReplayAnalysisResult {
  const dataset = finalizeBatch(toParsedEntries(files), tankopedia)
  const preview = toPreviewResponse(dataset, tankopedia)
  for (const battle of preview.battles) {
    const file = files[Number(battle.sourceId?.slice(1))]
    battle.recorder = recorderSummary(file?.result ?? null, tankopedia)
  }
  return { dataset, preview }
}

export function analyzeReplays(files: ParsedReplayFile[], tankopedia: Tankopedia): PreviewResponse {
  return analyzeReplayBatch(files, tankopedia).preview
}
