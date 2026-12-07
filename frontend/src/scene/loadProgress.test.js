import { describe, expect, it, vi } from 'vitest'
import { createLoadProgress, progressPercent, readAssetBuffer } from './loadProgress.ts'

it('分块读取 GLB 不改变字节，没有长度时仍报告前进且保留未知分母', async () => {
  const response = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(0))
      controller.enqueue(new Uint8Array([1, 2]))
      controller.enqueue(new Uint8Array([3]))
      controller.close()
    },
  }))
  const progress = vi.fn()
  expect(new Uint8Array(await readAssetBuffer(response, progress))).toEqual(new Uint8Array([1, 2, 3]))
  expect(progress.mock.calls).toEqual([[2, 0], [3, 0]])
})

it('readAssetBuffer 透传 AbortSignal：中止时取消响应流并抛出中止错误', async () => {
  let cancelled = false
  let enqueueChunk
  const response = new Response(new ReadableStream({
    start(controller) { enqueueChunk = (chunk) => controller.enqueue(chunk) },
    cancel() { cancelled = true },
  }), { headers: { 'Content-Length': '100' } })
  const ctrl = new AbortController()
  const onBytes = vi.fn()
  const pending = readAssetBuffer(response, onBytes, ctrl.signal)
  enqueueChunk(new Uint8Array(10))
  await new Promise((r) => setTimeout(r, 10))
  ctrl.abort(new DOMException('Cancelled', 'AbortError'))
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(cancelled).toBe(true)
})

it('readAssetBuffer 对高频分块节流回调，但首块与完成 100% 必发', async () => {
  const total = 200
  const response = new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < total; i++) controller.enqueue(new Uint8Array([i & 0xff]))
      controller.close()
    },
  }), { headers: { 'Content-Length': String(total) } })
  const onBytes = vi.fn()
  const buf = await readAssetBuffer(response, onBytes)
  expect(buf.byteLength).toBe(total)
  expect(onBytes.mock.calls.length).toBeLessThan(20)
  expect(onBytes.mock.calls[0]).toEqual([1, total])
  expect(onBytes.mock.calls.at(-1)).toEqual([total, total])
})

describe('createLoadProgress', () => {
  it('没有登记任何项时进度未知', () => {
    expect(createLoadProgress().snapshot()).toEqual({ fraction: null, done: 0, total: 0 })
  })

  it('按字节进度平均各项，完成后计满', () => {
    const onChange = vi.fn()
    const progress = createLoadProgress(onChange)
    progress.expect('armor')
    progress.expect('visual')
    progress.update('armor', 50, 100)
    expect(progress.snapshot()).toEqual({ fraction: 0.25, done: 0, total: 2 })
    progress.complete('armor')
    progress.update('visual', 30, 0)
    expect(progress.snapshot().fraction).toBe(0.5)
    progress.complete('visual')
    expect(progress.snapshot()).toEqual({ fraction: 1, done: 2, total: 2 })
    expect(onChange).toHaveBeenLastCalledWith({ fraction: 1, done: 2, total: 2 })
  })

  it('后登记的项不会让进度倒退；reset 后重新开始', () => {
    const progress = createLoadProgress()
    progress.expect('a')
    progress.complete('a')
    progress.expect('b')
    expect(progress.snapshot().fraction).toBe(1)
    progress.reset()
    expect(progress.snapshot().fraction).toBeNull()
    progress.expect('c')
    expect(progress.snapshot().fraction).toBe(0)
  })

  it('字节进度超出 total 时封顶', () => {
    const progress = createLoadProgress()
    progress.expect('a')
    progress.update('a', 500, 100)
    expect(progress.snapshot().fraction).toBe(1)
  })

  it('忽略未登记项的 update / complete，不虚构总工作量', () => {
    const progress = createLoadProgress()
    progress.expect('scenery')
    progress.update('map', 50, 100)
    progress.complete('terrain')
    expect(progress.snapshot()).toEqual({ fraction: 0, done: 0, total: 1 })
    progress.complete('scenery')
    expect(progress.snapshot()).toEqual({ fraction: 1, done: 1, total: 1 })
  })

  it('支持可选权重，scenery 等重资产占更大权重且完成计满 1', () => {
    const progress = createLoadProgress(undefined, { map: 1, scenery: 3 })
    progress.expect('map')
    progress.expect('scenery')
    progress.complete('map')
    expect(progress.snapshot().fraction).toBeCloseTo(0.25, 5)
    progress.update('scenery', 50, 100)
    expect(progress.snapshot().fraction).toBeCloseTo(0.625, 5)
    progress.complete('scenery')
    expect(progress.snapshot().fraction).toBe(1)
  })
})

describe('progressPercent', () => {
  it('转为 0–100 整数，未知保持 null', () => {
    expect(progressPercent(null)).toBeNull()
    expect(progressPercent(Number.NaN)).toBeNull()
    expect(progressPercent(0.256)).toBe(26)
    expect(progressPercent(2)).toBe(100)
    expect(progressPercent(-1)).toBe(0)
  })
})
