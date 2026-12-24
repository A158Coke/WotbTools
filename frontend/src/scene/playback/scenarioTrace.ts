import { createReplayActions, type ReplayAction } from './replayActions.js'

import { fadeFactor } from '../motionTimeline.js'
import type { ScenarioHostInput } from './scenarioHost.js'

type Channel = 'switch' | 'motion' | 'particle' | 'rate' | 'frame' | 'rotation' | 'fadeIn' | 'fadeOut'
type Command = { at: number; target: number; channel: Channel; value: number | number[] }
type Observation = { node: string; n: number; value: number }
interface ScenarioEvent {
  at: number
  owner: number
  entry: string
  ordinal: number
  custom?: string
  draws: Observation[]
  commands: [number | string, number, unknown][]
}

interface Trace {
  schema: number
  sceneSha256: string
  status: string
  used: number
  until: number
  events: ScenarioEvent[]
  blocked: unknown[]
  unused: unknown[]
  unusedHost?: unknown[]
  motionClocks?: [number, number, number, boolean][]
  effectsSha256?: string
  host?: ScenarioHostInput['host']
}

function check(value: unknown): asserts value {
  if (!value) throw new Error('Invalid or incomplete Scenario trace')
}

function validateDraws(draws: Observation[]) {
  check(Array.isArray(draws))
  const names = new Set<string>()
  for (const draw of draws) {
    check(draw && typeof draw.node === 'string' && draw.node && !names.has(draw.node))
    check(Number.isSafeInteger(draw.n) && Number.isSafeInteger(draw.value) && draw.value >= 0 && draw.value <= draw.n)
    names.add(draw.node)
  }
}

function fadeCommand(at: number, target: number, kind: 13 | 14, value: unknown): Command {
  check(Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)
    && value[0] >= 0 && value[1] > 0 && (kind === 13 ? value[2] === 0 : value[2] >= 0)
    && Number.isFinite(at + value[0] + value[1] + value[2]))
  return { at, target, channel: kind === 13 ? 'fadeIn' : 'fadeOut', value: [...value] }
}

function rotation(at: number, target: number, value: unknown): Command {
  check(Array.isArray(value) && value.length === 2 && Array.isArray(value[0]) && value[0].length === 3)
  const vector = [...value[0], value[1]]
  check(vector.every(Number.isFinite))
  return { at, target, channel: 'rotation', value: vector }
}

// These ActionComponent codes have different payload domains even when
// they write the same channel. A stop must carry the normalized zero.
const startCodes = new Map<number | string, Channel>([[1, 'particle'], [6, 'motion']])
const stopCodes = new Map<number | string, Channel>([[4, 'particle'], [7, 'motion']])

function command(at: number, raw: ScenarioEvent['commands'][number]): Command {
  check(Array.isArray(raw) && raw.length === 3)
  const [kind, target, value] = raw
  check(Number.isSafeInteger(target))
  if (kind === 13 || kind === 14) return fadeCommand(at, target, kind, value)
  if (kind === 'RotateAroundAxis') return rotation(at, target, value)
  check(typeof value === 'number' && Number.isFinite(value))
  if (kind === 'MotionSetFrame' || kind === 'MotionUpdateSpeed') {
    check(value >= 0)
    return { at, target, channel: kind === 'MotionSetFrame' ? 'frame' : 'rate', value }
  }
  check(Number.isSafeInteger(value) && value >= -1)
  if (kind === 8) return { at, target, channel: 'switch', value }
  const channel = (value === 0 ? stopCodes : startCodes).get(kind)
  check(channel)
  return { at, target, channel, value }
}

// An offline trace is already bound to a specific scene and instance by its
// caller. It is never synthesized from an arena id, wall time or preview RNG.
function checkedTrace(input: unknown, sceneSha256: string) {
  const trace = input as Trace
  check(trace?.schema === 1 && /^[a-f0-9]{64}$/.test(sceneSha256) && trace.sceneSha256 === sceneSha256)
  check(trace.status === 'ok' && Array.isArray(trace.blocked) && !trace.blocked.length
    && Array.isArray(trace.unused) && !trace.unused.length)
  check(trace.unusedHost === undefined || (Array.isArray(trace.unusedHost) && !trace.unusedHost.length))
  check(Array.isArray(trace.events) && trace.events.length <= 8192)
  return trace
}

function checkHost(trace: Trace, expected?: ScenarioHostInput) {
  if (expected === undefined) {
    check(trace.host === undefined)
    return
  }
  const { host } = trace
  check(host && trace.until === expected.until && host.replaySha256 === expected.host.replaySha256
    && host.effectsSha256 === expected.host.effectsSha256 && trace.effectsSha256 === host.effectsSha256
    && host.vehicle === expected.host.vehicle && host.owner === expected.host.owner
    && Array.isArray(host.signals) && host.signals.length === expected.host.signals.length
    && host.signals.every((v, i) => v === expected.host.signals[i]))
  const external = trace.events.filter(event => event?.custom !== undefined)
  check(external.length === expected.events.length && external.every(({ at, owner, custom }, i) =>
    at === expected.events[i].at && owner === expected.events[i].owner && custom === expected.events[i].custom))
}

type Clock = { at: number; duration: number; rate: number; rewind: boolean; offset: number; repeats: number; seek?: number; held?: boolean }

function elapsed(clock: Clock, time: number) {
  return clock.offset + (time - clock.at) * clock.rate
}

function clockAt(clock: Clock | undefined, time: number) {
  if (!clock) return null
  if (!clock.repeats) return clock.held ? clock.offset : null
  const t = elapsed(clock, time)
  if (clock.repeats > 0 && t >= clock.duration * clock.repeats) return clock.rewind ? 0 : clock.duration
  return t % clock.duration
}

// End a finite run before applying a later control. Holding a requested
// pose and scheduling a start are independent operations.
function advanceClock(clock: Clock, at: number): Clock {
  if (!clock.repeats) return { ...clock, at }
  const offset = elapsed(clock, at)
  if (clock.repeats > 0 && offset >= clock.duration * clock.repeats) {
    return { ...clock, at, offset: clock.rewind ? 0 : clock.duration, repeats: 0, held: true, seek: undefined }
  }
  return { ...clock, at, offset }
}

function motionClocks(rows: Trace['motionClocks']) {
  const clocks = new Map<number, Clock>()
  check(rows === undefined || Array.isArray(rows))
  for (const row of rows ?? []) {
    check(Array.isArray(row) && row.length === 4)
    const [id, duration, rate, rewind] = row
    check(Number.isSafeInteger(id) && !clocks.has(id) && Number.isFinite(duration) && duration > 0
      && Number.isFinite(rate) && rate > 0 && typeof rewind === 'boolean')
    clocks.set(id, { at: 0, duration, rate, rewind, offset: 0, repeats: 0 })
  }
  return ({ target, value, channel, at }: Command) => {
    const prior = clocks.get(target)
    if (!prior || typeof value !== 'number') return
    const next = advanceClock(prior, at)
    if (channel === 'frame') {
      next.offset = Math.min(next.duration, value)
      next.held = next.repeats === 0
      next.seek = at
    } else if (channel === 'rate') {
      next.rate = value
    } else if (channel === 'motion') {
      if (next.seek === undefined || (!next.held && next.seek !== at)) next.offset = 0
      next.held = false
      next.repeats = value
      next.seek = undefined
    } else return
    clocks.set(target, next)
    return next
  }
}

function fadeTrack(command?: Command) {
  if (!command || !Array.isArray(command.value)) return
  const [delay, duration, hold] = command.value
  return { start: command.at + delay, duration, hold }
}

export function createScenarioTrace(input: unknown, sceneSha256: string, expected?: ScenarioHostInput) {
  const trace = checkedTrace(input, sceneSha256)
  checkHost(trace, expected)
  const stream: (Observation & Pick<ScenarioEvent, 'at' | 'owner' | 'entry' | 'ordinal'>)[] = []
  const occurrences = new Map<string, number>()
  const actions: ReplayAction<string, Command | Clock | number>[] = []
  const advance = motionClocks(trace.motionClocks)
  let last = 0, signals = 0
  for (const event of trace.events) {
    check(event && Number.isFinite(event.at) && event.at >= last && Number.isSafeInteger(event.owner))
    check(typeof event.entry === 'string' && event.entry && Array.isArray(event.commands))
    const id = event.owner + ':' + event.entry
    check(event.ordinal === (occurrences.get(id) ?? 0))
    occurrences.set(id, event.ordinal + 1)
    last = event.at
    if (event.custom !== undefined) {
      check(typeof event.custom === 'string' && event.custom)
      actions.push({ key: 'signals', at: last, value: ++signals })
    }
    validateDraws(event.draws)
    for (const { node, n, value } of event.draws) {
      stream.push({ node, n, value, at: last, owner: event.owner, entry: event.entry, ordinal: event.ordinal })
    }
    actions.push({ key: 'draws', at: last, value: stream.length })
    for (const raw of event.commands) {
      const row = command(last, raw)
      const clock = advance(row)
      if (clock) actions.push({ key: 'clock:' + row.target, at: last, value: clock })
      actions.push({ key: row.channel + ':' + row.target, at: last, value: row })
    }
  }
  check(stream.length === trace.used && Number.isFinite(trace.until) && trace.until >= last)
  const sample = createReplayActions(actions)
  return (time: number) => {
    check(Number.isFinite(time) && time >= 0 && time <= trace.until)
    const state = new Map(sample(time))
    const draws = Number(state.get('draws') ?? 0)
    return {
      draws, signals: Number(state.get('signals') ?? 0),
      draw(index: number) {
        return Number.isSafeInteger(index) && index >= 0 && index < draws ? { ...stream[index] } : null
      },
      motionTime(target: number) {
        return clockAt(state.get('clock:' + target) as Clock | undefined, time)
      },
      opacity(target: number) {
        const a = fadeTrack(state.get('fadeIn:' + target) as Command | undefined)
        const b = fadeTrack(state.get('fadeOut:' + target) as Command | undefined)
        return fadeFactor(a, time, false) * fadeFactor(b, time, true)
      },
      latest(channel: Channel, target: number) {
        const row = state.get(channel + ':' + target)
        if (typeof row !== 'object' || !('channel' in row)) return null
        return { ...row, value: Array.isArray(row.value) ? [...row.value] : row.value }
      },
    }
  }
}
