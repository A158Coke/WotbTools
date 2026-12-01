/**
 * 按实体单调递增的修订守卫：请求发起时认领 token，返回时只有仍持有最新 token 才能落地。
 * 用于「同一反馈的详情/行回读/整表刷新」共享同一套失效机制，避免多套代次互相打架。
 */
export interface RevisionGuard {
  /** 认领该实体的最新修订（并推进全局序号），返回本请求的 token。 */
  claim(id: string): number
  /** 当前全局序号快照；配合 advancedSince 判断「某请求期间是否有实体级写入落地」。 */
  sequence(): number
  /** 该实体当前修订是否仍是 token（即结果未被更新请求/写入取代）。 */
  holds(id: string, token: number): boolean
  /** 该实体自给定全局序号之后是否被认领过。 */
  advancedSince(id: string, since: number): boolean
}

export function createRevisionGuard(): RevisionGuard {
  let sequence = 0
  const versions = new Map<string, number>()
  return {
    claim(id) {
      const token = ++sequence
      versions.set(id, token)
      return token
    },
    sequence() {
      return sequence
    },
    holds(id, token) {
      return (versions.get(id) ?? 0) === token
    },
    advancedSince(id, since) {
      return (versions.get(id) ?? 0) > since
    },
  }
}