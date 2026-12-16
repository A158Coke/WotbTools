// Live assertions and offline verification use the same rules, replayed from raw observations.
export function sameOwner(left, right) {
  return !!left && !!right && left.selectionId === right.selectionId && left.attempt === right.attempt &&
    left.rendererEpoch === right.rendererEpoch && left.sessionEpoch === right.sessionEpoch &&
    left.inputId === right.inputId && left.sourceId === right.sourceId
}

export function publishedAfterCancel(row, cancel) {
  return row.producer === 'renderer' && sameOwner(row, cancel) && row.producerSeq > cancel.producerSeq &&
    ['frame.firstSubmitted', 'playback.progress', 'selection.committed', 'session.started'].includes(row.event)
}

export class Selection {
  constructor(target, owner, task, caseId) {
    this.readySwitch = caseId === 'select-after-ready' && task.scenario === 'manual' && owner.selectionId === 1
    this.target = target
    this.owner = owner
    this.task = task
    this.submitted = false
    this.progressions = 0
    this.observations = 0
    this.previous = null
    this.last = null
    this.invalid = null
  }

  accept(record) {
    if (!sameOwner(record, this.owner)) return
    const { event, payload: p } = record
    const expected = this.target.expectedReplaySha256
    if (record.replaySha256 && record.replaySha256 !== expected) this.invalid = 'wrong-replay'
    // Clearing the old canonical clock during a ready-to-ready UI switch can
    // restore the stream range just before abort. Never bridge this change
    // with another playback sample, or accept it without both abort receipts.
    if (this.switchRange) {
      if (event === 'load.stage' && p.stage === 'cancelled' && p.stageAtFailure === 'ready') {
        this.switchRange.cancelled = true
      } else if (event === 'selection.cancelled' && this.switchRange.cancelled) {
        this.switchRange = null
      } else if (event !== 'heartbeat' && !(event === 'render.samples' &&
          p.samples.every(sample => sample[1] <= this.switchRange.at))) {
        this.invalid ??= 'interrupted-timeline'
      }
    }
    switch (event) {
      case 'identity.verified':
        this.identified = record.replaySha256 === expected && p.observedReplaySha256 === expected &&
          p.expectedReplaySha256 === expected && !!record.sourceId && record.inputId === this.target.inputId
        if (!this.identified) this.invalid = 'wrong-replay'
        break
      case 'frame.firstSubmitted':
        this.submitted = p.renderSequence > 0 && record.replaySha256 === expected
        break
      case 'frame.observed':
        if (this.submitted && p.valid && p.renderSequence >= 1) {
          this.observations++
        }
        break
      case 'playback.started': {
        // The UI can already be moving on its first frame, or resume at a settings handoff.
        // Only the automatic runner rewinds to START before making its observation.
        const inRange = [p.startRawSec, p.endRawSec, p.rawTimeSec, p.elapsedReplaySec, p.renderSequence].every(Number.isFinite) &&
          p.endRawSec > p.startRawSec && p.rawTimeSec >= p.startRawSec && p.rawTimeSec <= p.endRawSec &&
          Math.abs(p.elapsedReplaySec - (p.rawTimeSec - p.startRawSec)) <= 0.001
        if (this.previous || !inRange || (this.task.scenario !== 'manual' && p.rawTimeSec !== p.startRawSec) ||
            p.speed !== this.task.speed || !this.submitted || !this.identified) this.invalid ??= 'invalid-start'
        this.previous = p
        this.last = p
        break
      }
      case 'playback.progress':
      case 'playback.ended':
        if (!this.previous) break
        if (![p.rawTimeSec, p.elapsedReplaySec, p.renderSequence].every(Number.isFinite) ||
            p.speed !== this.task.speed || p.startRawSec !== this.previous.startRawSec || p.endRawSec !== this.previous.endRawSec ||
            p.rawTimeSec < this.previous.rawTimeSec || p.rawTimeSec > p.endRawSec + 0.001 ||
            Math.abs(p.elapsedReplaySec - (p.rawTimeSec - p.startRawSec)) > 0.001) this.invalid ??= 'clock-discontinuity'
        if (p.rawTimeSec > this.previous.rawTimeSec && p.renderSequence > this.previous.renderSequence) this.progressions++
        this.previous = this.last = p
        if (event === 'playback.ended') {
          this.ended = p.reason === 'natural' && p.tailSubmitted && Math.abs(p.endRawSec - p.rawTimeSec) < 0.001
        }
        break
      case 'timeline.changed':
        if (this.readySwitch && !this.problem()) {
          this.switchRange = { at: record.producerMonoMs }
          break
        }
        if (this.previous) this.invalid ??= 'interrupted-timeline'
        break
      case 'playback.seek':
      case 'context.lost':
        if (this.previous) this.invalid ??= 'interrupted-timeline'
        break
    }
  }

  problem() {
    if (this.invalid) return this.invalid
    if (this.switchRange) return 'interrupted-timeline'
    if (!this.identified) return 'identity-missing'
    if (!this.submitted || !this.observations) return 'visual-unavailable'
    if (this.progressions < 2) return 'progress-unproven'
    if (this.task.scenario === 'manual') return null
    if (this.target.natural) return this.ended ? null : 'natural-end-missing'
    return this.ended || this.last.elapsedReplaySec >= this.task.quickObserveReplaySeconds ? null : 'short-observation'
  }
}

export function playbackBudget(task, progress) {
  return task.timeouts.playbackHardMs ??
    ((progress.endRawSec - progress.startRawSec) / task.speed * 2000 + 60000)
}
