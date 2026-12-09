/**
 * 并驾齐驱（Tier Equalizer）参与资格。
 *
 * 客户端 `tier_equializer.csv.dvpl` 只给有加成的车行列；11.22/11.21 实测 85 辆
 * 十级车全部没有行。十级车仍参与该模式，只是系数为 1（无加成），不能因此把
 * 开关禁用。其它等级缺行（如个别一级/七级特殊车）仍按数据缺失处理，保持禁用。
 */
export const EQUALIZER_NO_BONUS_TIER = 10

export interface EqualizerCapableTank {
  tier?: number | null
  equalizer?: unknown
}

export function equalizerEligible(tank: EqualizerCapableTank | null | undefined): boolean {
  if (!tank) return false
  if (tank.equalizer) return true
  return Number(tank.tier) === EQUALIZER_NO_BONUS_TIER
}
