import { expect } from '@playwright/test'
import { belongsTo, bounded } from './journal.mjs'

export function parseLabel(text) {
  const match = /^(\d{2,}):([0-5]\d) \/ (\d{2,}):([0-5]\d)$/.exec(text)
  return match ? { elapsed: Number(match[1]) * 60 + Number(match[2]), total: Number(match[3]) * 60 + Number(match[4]) } : null
}

export function clockWindow(owner, sha, anchor, idleMs) {
  const belongs = belongsTo(owner)
  const proof = { anchor, idleMs, points: [] }
  let previous, last
  function feed(row, baseline = false) {
    if (row.event === 'selection.requested' && !belongs(row)) throw new Error('selection-changed')
    if (!belongs(row)) return
    if (['playback.seek', 'playback.reset', 'timeline.changed', 'playback.paused', 'selection.cancelled',
      'context.lost', 'playback.ended'].includes(row.event)) throw new Error('interrupted-clock')
    if (row.event !== 'playback.progress') return
    const { producerSeq, producerMonoMs, payload: p } = row
    if (baseline ? producerMonoMs > anchor || anchor - producerMonoMs > idleMs : producerMonoMs <= anchor) return
    const { startRawSec, endRawSec, rawTimeSec, elapsedReplaySec, renderSequence, rangeRevision } = p
    if (row.replaySha256 !== sha || !p.playing || !p.sceneActive || !Number.isInteger(rangeRevision) ||
        ![startRawSec, endRawSec, rawTimeSec, elapsedReplaySec, producerMonoMs].every(Number.isFinite) ||
        !Number.isSafeInteger(renderSequence) || renderSequence < 1 || startRawSec >= endRawSec ||
        rawTimeSec < startRawSec || rawTimeSec > endRawSec || Math.abs(rawTimeSec - startRawSec - elapsedReplaySec) > 0.001 ||
        (previous && (startRawSec !== previous.startRawSec || endRawSec !== previous.endRawSec ||
          rangeRevision !== previous.rangeRevision || rawTimeSec < previous.rawTimeSec ||
          elapsedReplaySec < previous.elapsedReplaySec || renderSequence < previous.renderSequence))) {
      throw new Error('invalid-clock')
    }
    previous = p
    const point = { producerSeq, producerMonoMs, elapsedReplaySec, renderSequence, rawTimeSec }
    proof.observed = point
    if (last && producerMonoMs - last.producerMonoMs > idleMs) throw new Error('clock-idle')
    if (last && (elapsedReplaySec <= last.elapsedReplaySec || rawTimeSec <= last.rawTimeSec || renderSequence <= last.renderSequence)) return
    if (!last) Object.assign(proof, { startRawSec, endRawSec, rangeRevision, baselineAgeMs: Math.max(0, anchor - producerMonoMs) })
    last = point
    proof.lastValidProgress = point
    if (proof.points.length < 3) proof.points.push(point)
  }
  return { feed, proof }
}

// A slow DOM round trip can straddle several journal flushes. Only the
// adjacent producer samples can bound the value actually on screen.
export function labelNeighbors(rows, belongs, at) {
  const current = r => r.event === 'playback.progress' && belongs(r)
  const point = row => row && ({ producerSeq: row.producerSeq, producerMonoMs: row.producerMonoMs,
    elapsedReplaySec: row.payload.elapsedReplaySec, renderSequence: row.payload.renderSequence })
  const before = rows.findLast(r => current(r) && r.producerMonoMs < at)
  const after = rows.find(r => current(r) && r.producerMonoMs >= at)
  return { before: point(before), after: point(after) }
}

export function labelStatus(first, actual, before, after, duration) {
  if (!first || !actual || first.total !== Math.round(duration) || actual.total !== first.total) return 'invalid-label'
  if (after < first.elapsed + 0.5) return 'boundary-not-reached'
  if (actual.elapsed <= first.elapsed) return 'left-unchanged'
  return actual.elapsed >= Math.round(before) && actual.elapsed <= Math.round(after) ? 'aligned' : 'out-of-range'
}

export async function verifyClock({ page, events, receipt, begin }, view) {
  const { owner, target, belongs, cursor } = view
  const raw = begin('clock-progress', 30000, { points: 3, idleMs: receipt.idleMs })
  // One renderer round trip for both source time and the actual visible label.
  // Resolving a locator again after the age check can consume the whole UI budget.
  const read = deadline => bounded(deadline, () => page.evaluate(() => {
    const labels = document.querySelectorAll('[data-testid="replay3d-root"] [data-test="pb-time"]')
    const el = labels.length === 1 ? labels[0] : null
    const text = el?.checkVisibility({ visibilityProperty: true }) ? el.innerText : null
    return { at: performance.now(), text }
  }))
  const initial = await read(raw.deadline)
  const first = parseLabel(initial.text)
  const { feed, proof } = clockWindow(owner, target.sha256, initial.at, receipt.idleMs)
  receipt.clock = proof
  proof.first = first
  proof.window = raw
  const prior = events.since(cursor)
  const base = prior.findLast(r => belongs(r) && r.event === 'playback.progress' && r.producerMonoMs <= initial.at)
  if (base) feed(base, true)
  let offset = cursor + (base ? prior.indexOf(base) + 1 : 0)
  let idle = raw.startedAt + receipt.idleMs
  function consume() {
    const rows = events.since(offset)
    offset += rows.length
    for (const row of rows) {
      const previous = proof.lastValidProgress
      try { feed(row) } catch (error) { throw Object.assign(error, { signal: row }) }
      if (previous !== proof.lastValidProgress) idle = performance.now() + receipt.idleMs
    }
  }
  async function wait(condition, deadline) {
    await expect.poll(async () => {
      if (performance.now() >= idle) throw new Error('clock-idle')
      consume()
      return await condition() && performance.now() < Math.min(deadline, idle)
    }, { timeout: Math.max(1, deadline - performance.now()), intervals: [100, 200, 300] }).toBe(true)
  }
  let sample
  await wait(async () => {
    if (proof.points.length < 3) return false
    const { at, text } = await read(raw.deadline)
    proof.ageMs = at - proof.lastValidProgress.producerMonoMs
    const actual = parseLabel(text)
    if (first && actual && actual.elapsed > first.elapsed) sample = { at, actual }
    consume()
    return proof.ageMs >= 0 && proof.ageMs <= receipt.idleMs
  }, raw.deadline)
  const label = begin('clock-label', 15000, { boundary: first ? first.elapsed + 0.5 : null })
  proof.label = label
  if (sample) Object.assign(label, sample, { status: 'waiting-for-progress' })
  await wait(async () => {
    const last = proof.lastValidProgress
    if (!first) {
      label.status = 'invalid-initial-label'
      throw new Error(label.status)
    }
    if (last.elapsedReplaySec < first.elapsed + 0.5) {
      label.status = 'boundary-not-reached'
      return false
    }
    if (!sample) {
      label.status = 'reading-label'
      const { at, text } = await read(label.deadline)
      sample = { at, actual: parseLabel(text) }
      Object.assign(label, sample, { status: 'waiting-for-progress' })
    }
    if (proof.observed.producerMonoMs < sample.at) return false
    const { before, after } = labelNeighbors(events.snapshot().slice(cursor, offset), belongs, sample.at)
    if (!before || !after) throw new Error('missing-label-bracket')
    Object.assign(label, { before, after })
    label.status = labelStatus(first, sample.actual, before.elapsedReplaySec, after.elapsedReplaySec,
      proof.endRawSec - proof.startRawSec)
    sample = null
    return label.status === 'aligned'
  }, label.deadline)
}
