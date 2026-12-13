interface LoadItem {
  loaded: number
  total: number
  done: boolean
  weight: number
}

export interface LoadProgressSnapshot {
  fraction: number | null
  done: number
  total: number
}

export type LoadProgressOnChange = (snapshot: LoadProgressSnapshot) => void

type ByteProgress = (loaded: number, total: number) => void

const BYTE_THROTTLE_MS = 50
const PROGRESS_THROTTLE_MS = 50
const PROGRESS_MIN_DELTA = 0.005

function cancelBodyQuietly(response: Response | null | undefined): void {
  try {
    void response?.body?.cancel?.().catch(() => {})
  } catch {
    /* ignore locked or non-cancellable body */
  }
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

function responseInitFrom(response: Response): ResponseInit {
  const init: ResponseInit = { headers: response.headers }
  if (typeof response.status === 'number' && response.status >= 200 && response.status <= 599) {
    init.status = response.status
    init.statusText = response.statusText
  }
  return init
}

export function withAssetProgress(response: Response, onBytes?: ByteProgress, signal?: AbortSignal): Response {
  if (!response.body || (!onBytes && !signal)) return response
  const total = Number(response.headers?.get('X-File-Size') || response.headers?.get('Content-Length')) || 0
  let loaded = 0
  let lastEmitAt = -Infinity
  let lastEmitted = -1
  // 单次消费响应体；透传原始 chunk，不 clone 响应或在应用层再拼一份完整 GLB。
  const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, output) {
      if (onBytes && chunk.byteLength > 0) {
        loaded += chunk.byteLength
        const now = nowMs()
        const finished = total > 0 && loaded >= total
        if (lastEmitted < 0 || finished || now - lastEmitAt >= BYTE_THROTTLE_MS) {
          lastEmitAt = now
          lastEmitted = loaded
          onBytes(loaded, total)
        }
      }
      output.enqueue(chunk)
    },
    flush() {
      if (onBytes && loaded > 0 && loaded !== lastEmitted) {
        lastEmitted = loaded
        onBytes(loaded, total)
      }
    },
  }), { signal })
  return new Response(stream, responseInitFrom(response))
}

function readRawArrayBuffer(response: Response): Promise<ArrayBuffer> {
  if (typeof response.arrayBuffer === 'function') return response.arrayBuffer()
  if (typeof response.blob === 'function') return response.blob().then((blob) => blob.arrayBuffer())
  return Promise.reject(new TypeError('Response does not support arrayBuffer or blob'))
}

export async function readAssetBuffer(
  response: Response,
  onBytes?: ByteProgress,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  if (signal?.aborted) {
    cancelBodyQuietly(response)
    signal.throwIfAborted()
  }
  if (!response.body) {
    if (!signal) return readRawArrayBuffer(response)
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
      signal.addEventListener('abort', onAbort, { once: true })
      readRawArrayBuffer(response).then(resolve, reject).finally(() => {
        signal.removeEventListener('abort', onAbort)
      })
    })
  }
  const tracked = withAssetProgress(response, onBytes, signal)
  try {
    const buffer = await tracked.arrayBuffer()
    if (signal?.aborted) signal.throwIfAborted()
    return buffer
  } catch (err) {
    cancelBodyQuietly(tracked)
    cancelBodyQuietly(response)
    throw err
  }
}

function itemFraction(item: LoadItem): number {
  if (item.done) return 1
  if (item.total > 0) return Math.min(1, Math.max(0, item.loaded / item.total))
  return 0
}

function validWeight(weight: number | undefined): number {
  return typeof weight === 'number' && Number.isFinite(weight) && weight > 0 ? weight : 1
}

export interface LoadProgressTracker {
  expect(key: string, weight?: number): void
  update(key: string, loaded: number, total: number): void
  complete(key: string): void
  reset(): void
  snapshot(): LoadProgressSnapshot
}

export function createLoadProgress(
  onChange?: LoadProgressOnChange,
  weights?: Readonly<Record<string, number>>,
): LoadProgressTracker {
  const items = new Map<string, LoadItem>()
  let last = 0
  let lastEmitAt = -Infinity
  let lastEmittedFraction: number | null = null

  function snapshot(): LoadProgressSnapshot {
    if (!items.size) return { fraction: null, done: 0, total: 0 }
    let weightedSum = 0
    let weightTotal = 0
    let done = 0
    for (const item of items.values()) {
      weightedSum += itemFraction(item) * item.weight
      weightTotal += item.weight
      if (item.done) done += 1
    }
    last = Math.max(last, weightTotal > 0 ? weightedSum / weightTotal : 0)
    return { fraction: last, done, total: items.size }
  }

  const emit = (force: boolean) => {
    const snap = snapshot()
    if (!onChange) return
    const now = nowMs()
    const frac = snap.fraction
    const boundary = frac === null || frac <= 0 || frac >= 1
    if (!force && !boundary && lastEmittedFraction !== null
      && Math.abs(frac - lastEmittedFraction) < PROGRESS_MIN_DELTA
      && now - lastEmitAt < PROGRESS_THROTTLE_MS) {
      return
    }
    lastEmitAt = now
    lastEmittedFraction = frac
    onChange(snap)
  }

  return {
    expect(key: string, weight?: number) {
      if (!items.has(key)) {
        items.set(key, { loaded: 0, total: 0, done: false, weight: validWeight(weight ?? weights?.[key]) })
      }
      emit(true)
    },
    update(key: string, loaded: number, total: number) {
      const item = items.get(key)
      if (!item) return
      item.loaded = Number(loaded) || 0
      item.total = Number(total) || 0
      emit(false)
    },
    complete(key: string) {
      const item = items.get(key)
      if (!item) return
      item.done = true
      emit(true)
    },
    reset() {
      items.clear()
      last = 0
      lastEmitAt = -Infinity
      lastEmittedFraction = null
      emit(true)
    },
    snapshot,
  }
}

export function progressPercent(fraction: number | null | undefined): number | null {
  if (fraction == null || !Number.isFinite(fraction)) return null
  return Math.round(Math.min(1, Math.max(0, fraction)) * 100)
}
