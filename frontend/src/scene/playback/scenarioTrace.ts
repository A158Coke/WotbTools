import { createReplayActions, type ReplayAction } from './replayActions.js'

type Channel = 'switch' | 'motion' | 'particle' | 'rate' | 'frame' | 'rotation'
type Command = { at: number; target: number; channel: Channel; value: number | number[] }
type Observation = { node: string; n: number; value: number }
interface ScenarioEvent {
  at: number
  owner: number
  entry: string
  ordinal: number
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

function command(at: number, raw: ScenarioEvent['commands'][number]): Command {
  check(Array.isArray(raw) && raw.length === 3)
  const [kind, target, value] = raw
  check(Number.isSafeInteger(target))
  if (kind === 'RotateAroundAxis') {
    check(Array.isArray(value) && value.length === 2 && Array.isArray(value[0]) && value[0].length === 3)
    const vector = [...value[0], value[1]]
    check(vector.every(Number.isFinite))
    return { at, target, channel: 'rotation', value: vector }
  }
  check(typeof value === 'number' && Number.isFinite(value))
  if (kind === 'MotionSetFrame' || kind === 'MotionUpdateSpeed') {
    check(value >= 0)
    return { at, target, channel: kind === 'MotionSetFrame' ? 'frame' : 'rate', value }
  }
  check(Number.isSafeInteger(value) && value >= -1)
  if (kind === 8) return { at, target, channel: 'switch', value }
  check(kind === 7 ? value === 0 : (kind === 6 || kind === 1) && value !== 0)
  return { at, target, channel: kind === 1 ? 'particle' : 'motion', value }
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

export function createScenarioTrace(input: unknown, sceneSha256: string) {
  const trace = checkedTrace(input, sceneSha256)
  const occurrences = new Map<string, number>()
  const actions: ReplayAction<string, Command | number>[] = []
  let last = 0, cursor = 0
  for (const event of trace.events) {
    check(event && Number.isFinite(event.at) && event.at >= last && Number.isSafeInteger(event.owner))
    check(typeof event.entry === 'string' && event.entry && Array.isArray(event.commands))
    const id = event.owner + ':' + event.entry
    check(event.ordinal === (occurrences.get(id) ?? 0))
    occurrences.set(id, event.ordinal + 1)
    last = event.at
    validateDraws(event.draws)
    cursor += event.draws.length
    actions.push({ key: 'draws', at: last, value: cursor })
    for (const raw of event.commands) {
      const row = command(last, raw)
      actions.push({ key: row.channel + ':' + row.target, at: last, value: row })
    }
  }
  check(cursor === trace.used && Number.isFinite(trace.until) && trace.until >= last)
  const sample = createReplayActions(actions)
  return (time: number) => {
    check(Number.isFinite(time) && time >= 0 && time <= trace.until)
    const state = new Map(sample(time))
    return {
      draws: Number(state.get('draws') ?? 0),
      latest(channel: Channel, target: number) {
        const row = state.get(channel + ':' + target)
        if (typeof row !== 'object') return null
        return { ...row, value: Array.isArray(row.value) ? [...row.value] : row.value }
      },
    }
  }
}
