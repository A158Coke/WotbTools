/**
 * 反馈数据层的请求作用域。
 *
 * 每个操作 key（`list`、`thread`、`send`、`status:<id>`…）有独立代次：
 * - `begin(key)` 开启一次操作并推进该 key 的代次，旧续体自动失效；
 * - `invalidate()` 作废全部操作，并把当时仍在途的 key 记入恢复集合；
 * - 恢复时 `takePending()` 一次性取出需要补做的 key。
 *
 * 这样“哪次请求被切换账号/断网打断”由作用域统一记录，页面不再为每种操作
 * 维护单独的 generation/epoch/恢复布尔量。
 */
export type RequestScope = ReturnType<typeof createRequestScope>

type KeyState = { version: number; inFlight: Set<number> }

export function createRequestScope() {
  const state = new Map<string, KeyState>()
  const recovery = new Set<string>()

  function entry(key: string): KeyState {
    let current = state.get(key)
    if (!current) {
      current = { version: 0, inFlight: new Set() }
      state.set(key, current)
    }
    return current
  }

  /** 开启一次操作；返回的 token 只在该 key 未被新操作/失效取代时有效。 */
  function begin(key: string): number {
    const current = entry(key)
    current.version += 1
    // 同一 key 只有最新操作参与恢复登记：旧操作即使迟到收尾也不得影响新操作
    current.inFlight.clear()
    current.inFlight.add(current.version)
    // 新的请求已覆盖该 key 的旧恢复需求
    recovery.delete(key)
    return current.version
  }

  /** 只结算自己的 token：旧请求的 finally 不能清掉新请求的在途记录。 */
  function settle(key: string, token: number): void {
    state.get(key)?.inFlight.delete(token)
  }

  function isCurrent(key: string, token: number): boolean {
    return state.get(key)?.version === token
  }

  /** 作废全部在途操作；仍在途的 key 进入恢复集合，等可用性/账号稳定后补做。 */
  function invalidate(): void {
    for (const [key, current] of state) {
      if (current.inFlight.size > 0) recovery.add(key)
      current.version += 1
      // 本次失效已登记恢复；旧 token 作废，不再参与后续失效判定
      current.inFlight.clear()
    }
  }

  /** 只作废一个 key 的在途操作，且不登记恢复（关闭抽屉/新发送取代旧发送）。 */
  function cancel(key: string): void {
    const current = state.get(key)
    if (!current) return
    current.version += 1
    current.inFlight.clear()
    recovery.delete(key)
  }

  /** 登记一次“需要在恢复后补做”的操作（不可用时被 fail-closed 提前拦截的请求）。 */
  function need(key: string): void {
    recovery.add(key)
  }

  /** 取出并清空恢复集合：调用方负责按 key 补拉。 */
  function takePending(): string[] {
    const keys = [...recovery]
    recovery.clear()
    return keys
  }

  /** 账号切换/卸载：作废操作并丢弃恢复需求，旧账号的请求不得落到新账号。 */
  function reset(): void {
    // 保留每个 key 的单调代次：不能把 version 归零，否则旧请求的 token 会与
    // 重置后新请求的 token 相同，迟到的续体重新获得“当前”身份。
    for (const current of state.values()) {
      current.version += 1
      current.inFlight.clear()
    }
    recovery.clear()
  }

  return { begin, settle, isCurrent, cancel, need, invalidate, takePending, reset }
}