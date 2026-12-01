
export const GRID_DT = 0.1

export const ASSET_CONCURRENCY = 4

export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>, stopped?: () => boolean): Promise<R[]> {
  const out = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (!stopped?.()) {
      const i = next++
      if (i >= items.length) return
      out[i] = await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

// 一个场景宿主跨回放共用物理槽。取消可以结束调用方的等待，但解码实际结束后才能让出槽位。
export function createAssetSlots(limit: number) {
  const waiting = new Set<() => void>()
  let active = 0
  let draining = 0

  function run<T>(signal: AbortSignal, work: () => Promise<T>, discard?: (value: T) => void): Promise<T> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) { reject(signal.reason); return }
      let started = false
      const abort = () => {
        waiting.delete(start)
        if (started) draining++
        reject(signal.reason)
      }
      const start = async () => {
        waiting.delete(start)
        started = true
        active++
        try {
          const value = await work()
          if (signal.aborted) discard?.(value)
          else resolve(value)
        } catch (error) {
          reject(error)
        } finally {
          signal.removeEventListener('abort', abort)
          if (signal.aborted) draining--
          active--
          waiting.values().next().value?.()
        }
      }
      signal.addEventListener('abort', abort, { once: true })
      if (active < limit) void start()
      else waiting.add(start)
    })
  }
  return { run, counts: () => ({ active, waiting: waiting.size, draining }) }
}
