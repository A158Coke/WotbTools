import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { rawFiles } from './collector.mjs'
import { validEvent, validScenarioEvent } from '../contracts.mjs'

async function* rows(file, gaps, validate) {
  let tail = '', lineNumber = 0
  try {
    for await (const chunk of createReadStream(file, { encoding: 'utf8' })) {
      const lines = (tail + chunk).split('\n')
      tail = lines.pop()
      if (tail.length > 2 ** 20) throw new Error('oversize-record')
      for (const line of lines) {
        lineNumber++
        let record
        try { record = JSON.parse(line) } catch { /* counted below */ }
        if (!validate(record)) {
          gaps.add('invalid-record', { lineNumber })
          continue
        }
        yield record
      }
    }
    if (tail.length) gaps.add('truncated-tail', { lineNumber: lineNumber + 1, bytes: Buffer.byteLength(tail) })
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    gaps.add('file-missing')
  }
}

// Shards share the writer's monotonic receive clock. Producer sequences span all shards.
export async function* observations(dir, manifest, gap) {
  const cursors = new Map()
  const streams = rawFiles.map(name => rows(join(dir, name), {
    add: (reason, detail) => gap({ reason, name, ...detail }),
  }, manifest.schemaVersion === 2 ? validScenarioEvent : validEvent))
  const pending = await Promise.all(streams.map(stream => stream.next()))
  try {
    for (;;) {
      let i = -1
      for (const [index, entry] of pending.entries()) {
        if (!entry.done && (i < 0 || entry.value.observedMonoMs < pending[i].value.observedMonoMs)) i = index
      }
      if (i < 0) break
      const row = pending[i].value
      pending[i] = await streams[i].next()
      if (row.runId !== manifest.runId || row.caseId !== manifest.caseId) {
        gap({ reason: 'foreign-run' })
        continue
      }
      const expected = (cursors.get(row.producer) ?? 0) + 1
      if (row.producerSeq !== expected) gap({ reason: 'sequence', expected, received: row.producerSeq, producer: row.producer })
      cursors.set(row.producer, row.producerSeq)
      yield row
    }
  } finally { await Promise.all(streams.map(stream => stream.return())) }
}
