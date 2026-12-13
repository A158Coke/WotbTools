export type ImpactKind = 'pen' | 'nonpen' | 'ricochet'

export interface ImpactKindShot {
  target_eid?: number | null
  hit_flags?: number
  is_author?: boolean
  game_hit_result?: number
}

export function impactKind(shot: ImpactKindShot): ImpactKind | null {
  if (shot.target_eid == null) return null
  const f = shot.hit_flags || 0
  if (shot.is_author && f) {
    if (f & 0x0008) return 'ricochet'
    if (f & (0x0010 | 0x0040 | 0x0100 | 0x1000)) return 'pen'
    return 'nonpen'
  }
  const r = shot.game_hit_result
  // 4 = moduleDamageHit（模块损伤/瘫痪）：11.22.0 客户端把 0 / 1–2 / ≥3 分派为
  // 跳弹 / 未穿 / 有伤害，4 是 ≥3 的模块暴击分支 → 穿透族。此前 4 返回 null，
  // 他人（或缺少 hit_flags 的作者）模块暴击不会显示命中特效。
  // 0 暂不映射：客户端虽命名为 armorRicochet，但语料有 7/1714 例 result=0 带结算伤害。
  if (r === 3 || r === 4) return 'pen'
  if (r === 1 || r === 2) return 'nonpen'
  return null
}
