// Scene and canonical parsing use different workers, but both use request IDs and the
// same cancellation boundary: terminate only when the withdrawing request is the last one.
export function createReplayWorker<Request extends { id: number }, Reply extends { id: number }>(
  create: () => Worker, label: string,
) {
  let worker: Worker | undefined
  let sequence = 0
  const pending = new Map<number, {
    resolve: (reply: Reply) => void
    reject: (error: unknown) => void
    cleanup: () => void
  }>()

  function stop(error: unknown) {
    const previous = worker
    worker = undefined
    for (const task of pending.values()) {
      task.cleanup()
      task.reject(error)
    }
    pending.clear()
    previous?.terminate()
  }

  function open(): Worker | undefined {
    if (worker) return worker
    let instance
    try { instance = create() } catch { return undefined }
    worker = instance
    instance.onmessage = (event: MessageEvent<Reply | null>) => {
      const id = event.data?.id
      if (worker !== instance || id == null || !event.data) return false
      const task = pending.get(id)
      if (!task) return false
      pending.delete(id)
      task.cleanup()
      task.resolve(event.data)
      return true
    }
    instance.onerror = event => {
      if (worker === instance) stop(new Error(event.message || label + ' Worker crashed'))
    }
    instance.onmessageerror = () => {
      if (worker === instance) stop(new Error(label + ' Worker messageerror'))
    }
    return worker
  }

  // null means dispatch was impossible. A dispatched task always has a terminal result,
  // and runtime failures are never silently repeated on the UI thread.
  async function request(payload: Omit<Request, 'id'>, signal?: AbortSignal): Promise<Reply | null> {
    signal?.throwIfAborted()
    const instance = open()
    if (!instance) return null
    const id = ++sequence
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (!pending.delete(id)) return
        cleanup()
        reject(signal?.reason)
        if (!pending.size) stop(signal?.reason)
      }
      const timer = setTimeout(() => {
        if (worker === instance && pending.has(id)) stop(new Error(label + ' Worker 120s 未回包（可重试）'))
      }, 120_000)
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
      }
      pending.set(id, { resolve, reject, cleanup })
      signal?.addEventListener('abort', abort, { once: true })
      try {
        instance.postMessage({ ...payload, id })
      } catch {
        pending.delete(id)
        cleanup()
        if (!pending.size) stop(new Error(label + ' Worker dispatch failed'))
        resolve(null)
      }
    })
  }
  return { request, pendingCount: () => pending.size, dispose: () => stop(new DOMException('Replay worker disposed', 'AbortError')) }
}
