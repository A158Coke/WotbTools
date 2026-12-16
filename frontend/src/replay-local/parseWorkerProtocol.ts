import type { AgentBattleResult } from '../api/agent-replay-facets.js'

export interface ParseRequest {
  files: Array<{ name: string; bytes: ArrayBuffer }>
  observe?: boolean
  hold?: boolean
}

export interface ParsedReplayFile {
  name: string
  parseMs?: number
  result: AgentBattleResult | null
  error: string | null
}

export type ParseMessage =
  | { type: 'file'; index: number; file: ParsedReplayFile }
  | { type: 'done' }
  | { type: 'ready'; initMs: number }
  | { type: 'fatal'; error: string }
