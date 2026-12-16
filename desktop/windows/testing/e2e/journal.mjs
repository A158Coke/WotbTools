import { openSync, readSync, closeSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { sameOwner } from '../evidence.mjs'

export async function bounded(deadline, read) {
  let timer
  try {
    const ms = deadline - performance.now()
    if (ms <= 0) throw new Error('deadline')
    return await Promise.race([read(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('deadline')), ms)
    })])
  } finally { clearTimeout(timer) }
}

export function failureSignal(rows, owner) {
  const belongs = belongsTo(owner)
  return rows.find(r => ['renderer.gone', 'gpu.gone', 'host.failed', 'diagnostic.gap', 'run.stopping'].includes(r.event) ||
    (r.event === 'driver.failed' && (!r.selectionId || belongs(r))) ||
    (belongs(r) && (r.event === 'selection.cancelled' ||
      (r.event === 'load.stage' && ['failed', 'cancelled'].includes(r.payload.stage)))))
}

// Consume only complete writer records. Capture a cursor before the corresponding UI action.
export function journal(dir, runId, shard = 'events.ndjson', schemaVersion = 1) {
  const rows = []
  const chunk = Buffer.allocUnsafe(65536)
  let offset = 0, tail = Buffer.alloc(0)
  function refresh() {
    const file = openSync(join(dir, shard), 'r')
    try {
      for (;;) {
        const length = readSync(file, chunk, 0, chunk.length, offset)
        if (!length) break
        offset += length
        const data = Buffer.concat([tail, chunk.subarray(0, length)])
        let start = 0, end
        while ((end = data.indexOf(10, start)) !== -1) {
          const row = JSON.parse(data.toString('utf8', start, end))
          if (row.runId !== runId || row.schemaVersion !== schemaVersion) throw new Error('Unexpected observation source')
          rows.push(row)
          start = end + 1
        }
        tail = data.subarray(start)
        if (length !== chunk.length) break
      }
    } finally { closeSync(file) }
  }
  const mark = () => { refresh(); return rows.length }
  let watch
  const since = cursor => {
    refresh()
    if (watch) {
      const signal = failureSignal(rows.slice(watch.cursor), watch.owner)
      watch.cursor = rows.length
      if (signal) {
        watch = null
        throw Object.assign(new Error('interrupted'), { signal })
      }
    }
    return rows.slice(cursor)
  }
  function guard(owner, cursor) { watch = owner ? { owner, cursor } : null }
  async function wait(cursor, name, match = () => true, timeout = 90000) {
    let found
    await expect.poll(() => {
      found = since(cursor).find(row => row.event === name && match(row))
      return !!found
    }, { timeout, message: 'Missing ' + name + ' after the UI action', intervals: [50, 100, 250, 400] }).toBe(true)
    return found
  }
  // Never refresh on failure. A single read may already contain later progress.
  function snapshot(signal) {
    const index = signal ? rows.indexOf(signal) : -1
    return rows.slice(0, index < 0 ? rows.length : index + 1)
  }
  return { mark, since, wait, guard, snapshot }
}

export const belongsTo = owner => row =>
  row.runId === owner.runId && sameOwner(row, owner)

export function ownsElectron(sample, contract) {
  // Convert the sampler's Windows FILETIME to the same Unix milliseconds as Electron.
  return sample.processes.some(p => p.pid === contract.electronPid && p.role === 'browser' &&
    Math.abs(Number(p.creationTime) / 10000 - 11644473600000 - contract.creationMs) < 2) &&
    sample.processes.every(p => p.pid !== contract.workerPid)
}
