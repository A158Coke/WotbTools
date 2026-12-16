import { expect, it, vi } from 'vitest'
import { batch, install } from './batch-parse.js'

it('initial KeepAlive activation does not discard the pending automatic import', async () => {
  const read = vi.fn(async () => ({ bytes: new ArrayBuffer(4), name: 'a.wotbreplay', lastModified: 1 }))
  const clear = vi.fn(), ingest = vi.fn()
  const dispose = install({
    task: { scenario: 'batch-parse', controlMode: 'automatic', holdWorker: false,
      files: [{ inputId: 'first', size: 4, sha256: '0'.repeat(64), name: 'a.wotbreplay', lastModified: 1 }] },
    signal: new AbortController().signal, read, bind: vi.fn(), begin: vi.fn(), finish: vi.fn(), fail: vi.fn(),
  })
  try {
    batch!.mount({ ingest, clear })
    batch!.mount({ ingest, clear })
    await vi.waitFor(() => expect(ingest).toHaveBeenCalledOnce())
    expect(read).toHaveBeenCalledOnce()
    expect(ingest.mock.calls[0][0][0].size).toBe(4)
    batch!.leave()
    expect(clear).toHaveBeenCalledOnce()
  } finally { await dispose() }
})
