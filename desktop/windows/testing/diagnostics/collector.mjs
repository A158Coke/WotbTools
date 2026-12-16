import { openSync, closeSync, writeSync, fsyncSync } from 'node:fs'
import { join } from 'node:path'
import { validEvent, validScenarioEvent } from '../contracts.mjs'

export function identity(value) {
  const { selectionId = null, attempt = null, sourceId = null, inputId = null, replaySha256 = null,
    rendererEpoch = null, sessionEpoch = null } = value ?? {}
  const base = { selectionId, attempt, sourceId, inputId, replaySha256, rendererEpoch, sessionEpoch }
  return value?.subjectId ? { ...base, subjectId: value.subjectId, subjectKind: value.subjectKind, side: value.side ?? null } : base
}

export const rawFiles = ['events.ndjson', 'process-samples.ndjson', 'render-samples.ndjson']

// Synchronous writes keep a single bounded writer and avoid an unbounded stream queue.
// Only boundary records request a durable flush.
export function collector(dir, { runId, caseId, telemetryMiB, schemaVersion = 1 }) {
  const validate = schemaVersion === 2 ? validScenarioEvent : validEvent
  const handles = rawFiles.map(name => openSync(join(dir, name), 'wx'))
  let bytes = 0
  let seq = 0, gap = false
  const cursor = new Map()
  const limit = telemetryMiB * 1048576
  function append(producer, record) {
    const { event, payload, producerSeq, producerMonoMs, utc } = record
    const value = {
      schemaVersion, runId, caseId, ...(schemaVersion === 2 && { subjectKind: null, subjectId: null, side: null }),
      ...identity(record.owner),
      producer, producerSeq, producerMonoMs, utc, observedMonoMs: performance.now(), event, payload,
    }
    if (!validate(value)) throw new Error('event-contract')
    if (event === 'diagnostic.gap') gap = true
    const expected = (cursor.get(producer) ?? 0) + 1
    if (producerSeq !== expected && producer !== 'supervisor') {
      local('diagnostic.gap', { reason: 'sequence', producer, expected, received: producerSeq }, record.owner)
    }
    cursor.set(producer, producerSeq)
    const line = Buffer.from(JSON.stringify(value) + '\n')
    if (bytes + line.length > limit + (producer === 'supervisor' ? 65536 : 0)) throw new Error('evidence-budget')
    bytes += line.length
    const handle = handles[event === 'process.sample' ? 1 : ['render.samples', 'profile.samples'].includes(event) ? 2 : 0]
    for (let offset = 0; offset < line.length;) {
      const written = writeSync(handle, line, offset, line.length - offset)
      if (!written) throw new Error('writer-error')
      offset += written
    }
    if (['selection.finished', 'run.finished', 'run.stopping', 'playback.ended'].includes(event)) fsyncSync(handle)
    return value
  }
  function local(event, payload = {}, owner) {
    return append('supervisor', { event, payload, owner, producerSeq: ++seq,
      producerMonoMs: performance.now(), utc: new Date().toISOString() })
  }
  return { append, local, hasGap: () => gap, close() { for (const handle of handles) closeSync(handle) } }
}
