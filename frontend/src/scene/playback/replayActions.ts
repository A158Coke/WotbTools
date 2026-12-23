// Values are immutable activation records. Mutable render objects, sounds and
// wall-clock feedback never enter a checkpoint. Null releases a binding.
export type ReplayAction<Key, Value> = { at: number; key: Key; value: Value | null }

export function createReplayActions<K, V>(input: readonly ReplayAction<K, V>[]) {
  const queue = input.filter(row => Number.isFinite(row.at)).sort((a, b) => a.at - b.at)
  // Snapshot the cursor and live bindings, never the whole event prefix.
  // Equal clocks retain source order and a sample drains the whole group.
  const stride = Math.max(32, Math.ceil(queue.length / 32))
  const snapshots: Map<K, V>[] = []
  const active = new Map<K, V>()
  let cursor = 0

  function advance(end: number) {
    while (cursor < end) {
      const { key, value } = queue[cursor++]
      if (value === null) active.delete(key)
      else active.set(key, value)
    }
  }
  for (let end = stride; end <= queue.length; end += stride) {
    advance(end)
    snapshots.push(new Map(active))
  }
  active.clear()
  cursor = 0

  // The returned view belongs to this instance and is valid until the next sample.
  return (seconds: number): ReadonlyMap<K, V> => {
    if ((cursor === 0 || queue[cursor - 1].at <= seconds)
      && (cursor === queue.length || seconds < queue[cursor].at)) return active
    let low = 0, high = queue.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (queue[mid].at <= seconds) low = mid + 1
      else high = mid
    }
    const checkpoint = Math.floor(low / stride)
    if (low < cursor || checkpoint * stride > cursor) {
      active.clear()
      if (checkpoint) for (const [key, value] of snapshots[checkpoint - 1]) active.set(key, value)
      cursor = checkpoint * stride
    }
    advance(low)
    return active
  }
}
