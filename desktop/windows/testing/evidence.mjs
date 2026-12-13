// Live assertions and offline verification use the same rules, replayed from raw observations.
export function sameOwner(left, right) {
  return !!left && !!right && left.selectionId === right.selectionId && left.attempt === right.attempt &&
    left.rendererEpoch === right.rendererEpoch && left.sessionEpoch === right.sessionEpoch &&
    left.inputId === right.inputId && left.sourceId === right.sourceId
}

export class Selection {
  constructor(target, owner, task) {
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
    switch (event) {
      case 'identity.verified':
        this.identified = record.replaySha256 === expected && p.observedReplaySha256 === expected &&
          p.expectedReplaySha256 === expected && !!record.sourceId && record.inputId === this.target.inputId
        break
      case 'frame.firstSubmitted':
        this.submitted = p.renderSequence > 0 && record.replaySha256 === expected
        break
      case 'frame.observed':
        if (this.submitted && p.valid && p.renderSequence >= 1) {
          this.observations++
        }
        break
      case 'playback.started':
        if (this.previous || p.rawTimeSec !== p.startRawSec || !(p.endRawSec > p.startRawSec) ||
            p.speed !== this.task.speed || !this.submitted || !this.identified) this.invalid = 'invalid-start'
        this.previous = p
        this.last = p
        break
      case 'playback.progress':
      case 'playback.ended':
        if (!this.previous) break
        if (![p.rawTimeSec, p.elapsedReplaySec, p.renderSequence].every(Number.isFinite) ||
            p.speed !== this.task.speed || p.startRawSec !== this.previous.startRawSec || p.endRawSec !== this.previous.endRawSec ||
            p.rawTimeSec < this.previous.rawTimeSec || p.rawTimeSec > p.endRawSec + 0.001 ||
            Math.abs(p.elapsedReplaySec - (p.rawTimeSec - p.startRawSec)) > 0.001) this.invalid = 'clock-discontinuity'
        if (p.rawTimeSec > this.previous.rawTimeSec && p.renderSequence > this.previous.renderSequence) this.progressions++
        this.previous = this.last = p
        if (event === 'playback.ended') {
          this.ended = p.reason === 'natural' && p.tailSubmitted && Math.abs(p.endRawSec - p.rawTimeSec) < 0.001
        }
        break
      case 'playback.seek':
      case 'timeline.changed':
      case 'context.lost':
        if (this.previous) this.invalid = 'interrupted-timeline'
        break
    }
  }

  problem() {
    if (this.invalid) return this.invalid
    if (!this.identified) return 'identity-missing'
    if (!this.submitted || !this.observations) return 'visual-unavailable'
    if (this.progressions < 2) return 'progress-unproven'
    if (this.target.natural) return this.ended ? null : 'natural-end-missing'
    return this.ended || this.last.elapsedReplaySec >= this.task.quickObserveReplaySeconds ? null : 'short-observation'
  }
}

export function playbackBudget(task, progress) {
  return task.timeouts.playbackHardMs ??
    ((progress.endRawSec - progress.startRawSec) / task.speed * 2000 + 60000)
}
