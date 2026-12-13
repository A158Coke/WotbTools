import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cancelVersionComparison, computeVersionSummary, readVersionDetail } from './compareClient'

const origin = 'https://assets.test'
const sides = [
  { dataset: '1', release: 'first', manifestSha256: 'one', contentDigest: 'a' },
  { dataset: '2', release: 'second', manifestSha256: 'two', contentDigest: 'b' },
]
const instances = []

class WorkerStub extends EventTarget {
  postMessage = vi.fn()
  terminate = vi.fn()

  constructor() {
    super()
    instances.push(this)
  }

  reply(index, result) {
    const [{ id }] = this.postMessage.mock.calls[index]
    this.dispatchEvent(new MessageEvent('message', { data: { id, ...result } }))
  }
}

beforeEach(() => {
  instances.length = 0
  vi.stubGlobal('Worker', WorkerStub)
})

afterEach(() => {
  cancelVersionComparison()
  vi.unstubAllGlobals()
})

it('reuses successful results and returns detail from the active worker', async () => {
  const summary = computeVersionSummary(origin, sides)
  expect(computeVersionSummary(origin, sides)).toBe(summary)
  const [worker] = instances
  worker.reply(0, { value: { schema: 1 } })
  await expect(summary).resolves.toEqual({ schema: 1 })
  const detail = readVersionDetail(origin, sides, 'tank', 42)
  await Promise.resolve()
  expect(worker.postMessage.mock.calls[1][0].request).toEqual({ kind: 'tank', resourceId: 42 })
  worker.reply(1, { value: { tankId: 42 } })
  await expect(detail).resolves.toEqual({ tankId: 42 })
})

it('cancels the old worker and accepts a result for the new direction', async () => {
  const summary = computeVersionSummary(origin, sides)
  const cancelled = expect(summary).rejects.toMatchObject({ name: 'AbortError' })
  const reversed = [...sides].reverse()
  const newSummary = computeVersionSummary(origin, reversed)
  await cancelled
  expect(instances[0].terminate).toHaveBeenCalledOnce()
  instances[0].reply(0, { value: 'stale' })
  instances[1].reply(0, { value: 'current' })
  await expect(newSummary).resolves.toBe('current')
  await expect(readVersionDetail(origin, sides, 'map', 1)).rejects.toMatchObject({ name: 'AbortError' })
})

it('starts a fresh worker after the previous attempt fails', async () => {
  const summary = computeVersionSummary(origin, sides)
  instances[0].reply(0, { error: 'asset verification failed' })
  await expect(summary).rejects.toThrow('asset verification failed')
  const retry = computeVersionSummary(origin, sides)
  instances[1].reply(0, { value: 'ok' })
  await expect(retry).resolves.toBe('ok')
})
