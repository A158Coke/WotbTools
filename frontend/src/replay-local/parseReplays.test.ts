import { afterEach, describe, expect, it, vi } from 'vitest'
import { __setParseWorkerFactoryForTest, parseReplayFiles, ReplayEngineUnavailableError } from './parseReplays.js'
import type { ParseMessage, ParseRequest } from './parseWorkerProtocol.js'

function stubWorker(script: (req: ParseRequest) => ParseMessage[]) {
  const worker = {
    onmessage: null as ((e: MessageEvent<ParseMessage>) => void) | null,
    onerror: null as ((e: ErrorEvent) => void) | null,
    terminate: vi.fn(),
    postMessage(req: ParseRequest) {
      queueMicrotask(() => {
        for (const m of script(req)) worker.onmessage?.({ data: m } as MessageEvent<ParseMessage>)
      })
    },
  }
  return worker
}

const file = (name: string) => new File([new Uint8Array([1, 2, 3])], name)

afterEach(() => __setParseWorkerFactoryForTest(null))

describe('parseReplayFiles', () => {
  it('按输入顺序返回结果（Worker 乱序回报也不错位），逐文件回报进度，最后终止 Worker', async () => {
    const w = stubWorker((req) => [
      { type: 'file', index: 1, file: { name: req.files[1].name, result: null, error: 'bad' } },
      { type: 'file', index: 0, file: { name: req.files[0].name, result: { players: [] } as never, error: null } },
      { type: 'done' },
    ])
    __setParseWorkerFactoryForTest(() => w as unknown as Worker)
    const progress: number[] = []
    const completed: Array<[number, string | null]> = []
    const out = await parseReplayFiles([file('a.wotbreplay'), file('b.wotbreplay')], {
      onProgress: (done) => progress.push(done),
      onFile: (index, result) => completed.push([index, result.error]),
    })
    expect(out.map((f) => f.name)).toEqual(['a.wotbreplay', 'b.wotbreplay'])
    expect(out[1].error).toBe('bad')
    expect(progress).toEqual([1, 2])
    expect(completed).toEqual([[1, 'bad'], [0, null]])
    expect(w.terminate).toHaveBeenCalled()
  })

  it('WASM 装载失败 → ReplayEngineUnavailableError（不回退服务端）', async () => {
    const w = stubWorker(() => [{ type: 'fatal', error: 'wasm missing' }])
    __setParseWorkerFactoryForTest(() => w as unknown as Worker)
    await expect(parseReplayFiles([file('a.wotbreplay')])).rejects.toBeInstanceOf(ReplayEngineUnavailableError)
    expect(w.terminate).toHaveBeenCalled()
  })

  it.each(['unknown', 'early', 'duplicate', 'bad-index', 'done-twice'])('rejects malformed worker sequence %s', async mode => {
    const item: ParseMessage = { type: 'file', index: mode === 'bad-index' ? 1 : 0,
      file: { name: 'a.wotbreplay', result: null, error: 'bad' } }
    const done: ParseMessage = { type: 'done' }
    const worker = stubWorker(() => {
      if (mode === 'unknown') return [{ type: 'progress' } as unknown as ParseMessage]
      if (mode === 'early') return [done]
      if (mode === 'duplicate') return [item, item, done]
      return [item, done, done]
    })
    __setParseWorkerFactoryForTest(() => worker as unknown as Worker)
    await expect(parseReplayFiles([file('a.wotbreplay')])).rejects.toThrow('worker-protocol')
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('does not create a worker after cancellation during File.arrayBuffer', async () => {
    const input = file('a.wotbreplay')
    const factory = vi.fn()
    __setParseWorkerFactoryForTest(factory)
    const controller = new AbortController()
    const pending = parseReplayFiles([input], { signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(factory).not.toHaveBeenCalled()
  })

  it('已取消的 signal 不启动 Worker', async () => {
    const factory = vi.fn()
    __setParseWorkerFactoryForTest(factory)
    const ac = new AbortController()
    ac.abort()
    await expect(parseReplayFiles([file('a.wotbreplay')], { signal: ac.signal })).rejects.toBeTruthy()
    expect(factory).not.toHaveBeenCalled()
  })

  it('fatal 与 onerror 分支都会清理 AbortSignal 监听器，不泄漏 listener', async () => {
    for (const mode of ['fatal', 'error'] as const) {
      const worker = {
        onmessage: null as ((e: MessageEvent<ParseMessage>) => void) | null,
        onerror: null as ((e: ErrorEvent) => void) | null,
        terminate: vi.fn(),
        postMessage() {
          queueMicrotask(() => {
            if (mode === 'fatal') worker.onmessage?.({ data: { type: 'fatal', error: 'boom' } } as MessageEvent<ParseMessage>)
            else worker.onerror?.({ message: 'crash' } as ErrorEvent)
          })
        },
      }
      __setParseWorkerFactoryForTest(() => worker as unknown as Worker)
      const ac = new AbortController()
      const addSpy = vi.spyOn(ac.signal, 'addEventListener')
      const removeSpy = vi.spyOn(ac.signal, 'removeEventListener')
      await expect(parseReplayFiles([file('a.wotbreplay')], { signal: ac.signal })).rejects.toBeInstanceOf(ReplayEngineUnavailableError)
      expect(addSpy).toHaveBeenCalledWith('abort', expect.any(Function), { once: true })
      const listener = addSpy.mock.calls[0][1]
      expect(removeSpy).toHaveBeenCalledWith('abort', listener)
      expect(worker.terminate).toHaveBeenCalledOnce()
    }
  })
})
