// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { createCanonicalRuntime } from './canonicalRuntime'
import type { CanonicalMessage, CanonicalRequest } from './canonicalWorkerProtocol'

const fallback = vi.hoisted(() => vi.fn())
vi.mock('./playback/index.js', () => ({ parseLocalPlayback: fallback }))

class FakeWorker {
  onmessage: ((e: MessageEvent<CanonicalMessage>) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  requests: CanonicalRequest[] = []
  mode: 'done' | 'error' | 'silent' | 'crash' = 'done'
  reply: unknown = { marker: 'canonical' }
  postMessage(req: CanonicalRequest) {
    this.requests.push(req)
    if (this.mode === 'silent') return
    queueMicrotask(() => {
      if (this.mode === 'crash') { this.onerror?.(new Error('boom')); return }
      const data = this.mode === 'done'
        ? { type: 'done', id: req.id, playback: this.reply } as CanonicalMessage
        : { type: 'error', id: req.id, error: 'worker parse failed' } as CanonicalMessage
      this.onmessage?.({ data } as MessageEvent<CanonicalMessage>)
    })
  }
  onmessageerror: ((event: unknown) => void) | null = null
  terminate = vi.fn()
}

afterEach(() => {
  fallback.mockReset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('canonicalRuntime：规范投影线程化（Worker 优先）', () => {
  it('Worker 可用：请求带 id + 原始字节，结果按 id 回传（主线程不跑投影）', async () => {
    const fake = new FakeWorker()
    const {parse} = createCanonicalRuntime(() => fake as unknown as Worker)
    const bytes = new Uint8Array([1, 2, 3, 4]).buffer
    const out = await parse(bytes)
    expect(out).toBe(fake.reply)
    expect(fake.requests).toHaveLength(1)
    expect(fake.requests[0].bytes).toBe(bytes)
    expect(typeof fake.requests[0].id).toBe('number')
  })

  it('并发两次：id 不重复、各自拿到自己的结果（不串包）', async () => {
    const fake = new FakeWorker()
    const {parse} = createCanonicalRuntime(() => fake as unknown as Worker)
    const a = parse(new ArrayBuffer(2))
    const b = parse(new ArrayBuffer(2))
    const [ra, rb] = await Promise.all([a, b])
    const ids = fake.requests.map((r) => r.id)
    expect(ids).toHaveLength(2)
    expect(ids[0]).not.toBe(ids[1])
    expect(ra).toBe(fake.reply)
    expect(rb).toBe(fake.reply)
  })

  it('Worker 报错：该次调用拒绝（不静默返回半成品）', async () => {
    const fake = new FakeWorker()
    fake.mode = 'error'
    const {parse} = createCanonicalRuntime(() => fake as unknown as Worker)
    await expect(parse(new ArrayBuffer(2))).rejects.toThrow('worker parse failed')
  })

  it('Worker 构造失败 → 退回主线程解析（fail-open，功能不丢）', async () => {
    const {parse} = createCanonicalRuntime(() => { throw new Error('no worker support') })
    fallback.mockResolvedValueOnce({ marker: 'fallback' })
    await expect(parse(new ArrayBuffer(8))).resolves.toEqual({ marker: 'fallback' })
    expect(fallback).toHaveBeenCalledOnce()
  })

  it('postMessage 同步抛错 → inflight 立即清理 + 回退主线程（不泄漏 stale handler）', async () => {
    const fake = new FakeWorker()
    fake.mode = 'silent'
    let throwOnPost = true
    const throwingWorker = new FakeWorker()
    Object.defineProperty(throwingWorker, 'postMessage', {
      value: () => { if (throwOnPost) throw new Error('clone failed') },
    })
    const {parse} = createCanonicalRuntime(() => (throwOnPost ? throwingWorker : fake) as unknown as Worker)
    fallback.mockResolvedValueOnce({ marker: 'fallback' })
    await expect(parse(new ArrayBuffer(8))).resolves.toEqual({ marker: 'fallback' })
    throwOnPost = false
    fake.mode = 'done'
    const out = await parse(new ArrayBuffer(4))
    expect(out).toBe(fake.reply)
    expect(fake.requests).toHaveLength(1)
  })

  it('playback facet 复用：canonical 请求携带 scene 侧已解析的 playback（不二次 parsePlayback）', async () => {
    const fake = new FakeWorker()
    const {parse} = createCanonicalRuntime(() => fake as unknown as Worker)
    const facet = { meta: { samples: 1 } }
    const out = await parse(new ArrayBuffer(4), facet as never)
    expect(out).toBe(fake.reply)
    expect(fake.requests[0].playback).toBe(facet)
  })

  it('Worker 崩溃（onerror）→ 本次失败，重新请求时新建 Worker', async () => {
    const fake = new FakeWorker()
    fake.mode = 'crash'
    let calls = 0
    const {parse} = createCanonicalRuntime(() => { calls++; return fake as unknown as Worker })
    await expect(parse(new ArrayBuffer(8))).rejects.toThrow()
    await expect(parse(new ArrayBuffer(8))).rejects.toThrow()
    expect(calls).toBe(2)
    expect(fallback).not.toHaveBeenCalled()
  })

  it('aborts a silent worker immediately and ignores its handlers after replacement', async () => {
    vi.useFakeTimers()
    const old = new FakeWorker(), next = new FakeWorker()
    old.mode = next.mode = 'silent'
    const create = vi.fn().mockReturnValueOnce(old).mockReturnValueOnce(next)
    const runtime = createCanonicalRuntime(create)
    const controller = new AbortController()
    const stale = expect(runtime.parse(new ArrayBuffer(2), undefined, controller.signal)).rejects.toMatchObject({name: 'AbortError'})
    controller.abort()
    await stale
    expect(fallback).not.toHaveBeenCalled()
    expect(old.terminate).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    const current = runtime.parse(new ArrayBuffer(2))
    old.onerror?.(new Error('late crash'))
    old.onmessageerror?.({})
    expect(next.terminate).not.toHaveBeenCalled()
    next.onmessage?.({data: {type: 'done', id: next.requests[0].id, playback: next.reply}} as MessageEvent<CanonicalMessage>)
    await expect(current).resolves.toBe(next.reply)
    runtime.dispose()
    runtime.dispose()
    expect(next.terminate).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['silent', 'messageerror'])('settles %s and releases all timers before retry', async mode => {
    vi.useFakeTimers()
    const fake = new FakeWorker()
    fake.mode = 'silent'
    const next = new FakeWorker()
    const runtime = createCanonicalRuntime(vi.fn().mockReturnValueOnce(fake).mockReturnValueOnce(next))
    const failure = expect(runtime.parse(new ArrayBuffer(1))).rejects.toThrow(mode === 'silent' ? /未回包/ : /messageerror/)
    if (mode === 'silent') await vi.advanceTimersByTimeAsync(120000)
    else fake.onmessageerror?.({})
    await failure
    expect(fallback).not.toHaveBeenCalled()
    expect(fake.terminate).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    await expect(runtime.parse(new ArrayBuffer(2))).resolves.toBe(next.reply)
    runtime.dispose()
  })
})
