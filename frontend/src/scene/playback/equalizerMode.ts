/**
 * 客户端 GAME_MODE_DATA 的模式内部名判定。
 * 只认完整 token（`pure_equalizer` → `equalizer`），不做相似度或统计推断。
 */
export function isEqualizerMode(gameMode: string | null | undefined): boolean {
  if (typeof gameMode !== 'string' || !gameMode) return false
  return gameMode.toLowerCase().split(/[^a-z0-9]+/).includes('equalizer')
}