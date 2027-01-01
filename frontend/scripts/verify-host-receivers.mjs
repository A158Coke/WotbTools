import assert from 'node:assert/strict'
import { indexScene } from './verify-scenario-lookups.mjs'

export function component(entity, type) {
  const matches = Object.values(entity.components ?? {}).filter(c => c?.['comp.typename'] === type)
  assert(matches.length <= 1, 'Ambiguous host component')
  return matches[0]
}

function indexActions(entity, tokens) {
  const raw = component(entity, 'ActionComponent')
  if (!raw) return
  const count = raw['ac.actionCount']
  assert(Number.isSafeInteger(count) && count >= 0 && Object.keys(raw).length === count + 2, 'Invalid action count')
  for (let i = 0; i < count; i++) {
    const row = raw[String(i).padStart(4, '0')]
    assert(Number.isSafeInteger(row?.['act.event']) && Number.isSafeInteger(row['act.type']), 'Invalid action slot')
    const event = row['act.event']
    if (![1, 2, 4, 11].includes(event)) continue
    const arg = event === 2 ? row['act.userEventId'] : event === 11 ? row['act.stateActivated'] : null
    const group = JSON.stringify([entity.id, event, arg])
    if (!tokens.has(group)) {
      tokens.set(group, { token: 'ActionComponent/receive/' + tokens.size, entity, event, arg, actions: [] })
    }
    tokens.get(group).actions.push(row)
  }
}

// For the selected signals, collect listeners independently from the SC2.
// This checks the explicit fixture. It must never add implicit recipients.
function listeners(scene, signals) {
  const { scripts } = indexScene(scene)
  const tokens = new Map()
  const bySignal = new Map(signals.map(s => [s, new Map()]))
  // The action compiler numbers groups in depth-first scene order, once
  // per owner, event kind and key. Count lifecycle groups as well.
  const queue = [...scene['#hierarchy']].reverse()
  while (queue.length) {
    const entity = queue.pop(), id = entity.id
    for (const child of [...(entity['#hierarchy'] ?? [])].reverse()) queue.push(child)
    const binding = component(entity, 'ScenarioComponent')
    const script = binding && scripts.get(binding['scenario.scriptId'])
    if (binding) assert(script?.nodes, 'Missing host script')
    indexActions(entity, tokens)
    for (const [signal, owners] of bySignal) {
      const entries = []
      for (const [key, row] of Object.entries(script?.nodes ?? {})) {
        if (row.type !== 'ScenarioEventNode' || row.node['ScenarioEventNode.eventName'] !== 'Custom') continue
        const name = row.node.defaults?.['Event Name']
        assert(name?.['any.type'] === 'String' && typeof name['any.value'] === 'string', 'Invalid Custom event name')
        if (name['any.value'] === signal) entries.push(key)
      }
      const binding = tokens.get(JSON.stringify([id, 2, signal]))
      if (entries.length || binding) owners.set(id, { entity, entries, actions: binding?.actions ?? [], token: binding?.token })
    }
  }
  const receipts = new Map([...tokens.values()].map(group => [group.token, group]))
  return { bySignal, receipts }
}

export function receiverPlan(scene, spec) {
  const { owner, additionalOwners, isolatedOwners, signals } = spec
  assert(Array.isArray(signals) && signals.length && signals.every(s => typeof s === 'string' && s)
    && new Set(signals).size === signals.length, 'Invalid host signal set')
  assert(additionalOwners === undefined || (Array.isArray(additionalOwners)
    && additionalOwners.length && additionalOwners.length < 32), 'Invalid receiver group')
  const group = [owner, ...(additionalOwners ?? [])]
  assert(group.every(Number.isSafeInteger) && new Set(group).size === group.length, 'Invalid receiver identity')
  const source = listeners(scene, signals)
  for (const [signal, actual] of source.bySignal) {
    assert.deepEqual(new Set(actual.keys()), new Set(group), 'Receiver mismatch for ' + signal)
  }
  const full = { owner, ...(additionalOwners ? { additionalOwners } : {}), signals }
  if (isolatedOwners === undefined) return { source, trials: [full] }
  assert(additionalOwners && Array.isArray(isolatedOwners) && isolatedOwners.length
    && new Set(isolatedOwners).size === isolatedOwners.length && isolatedOwners.every(id => group.includes(id)),
    'Invalid isolated host comparison')
  return { source, trials: [...isolatedOwners.map(id => ({ owner: id, signals })), { ...full, joint: true }] }
}

// Full and isolated trials come from the same selected replay occurrence.
export function planHosts(cases, read) {
  const scenes = new Map(), plans = new Map(), trials = []
  for (const spec of cases) {
    const { file } = spec
    if (!scenes.has(file)) scenes.set(file, read(file))
    const scene = scenes.get(file)
    const { source, trials: group } = receiverPlan(scene, spec)
    if (!plans.has(file)) plans.set(file, new Map())
    const signals = plans.get(file)
    for (const signal of spec.signals) {
      assert(!signals.has(signal), 'Duplicate host fixture signal')
      signals.set(signal, { scene, source })
    }
    for (const trial of group) trials.push({ file, ...trial })
  }
  assert(trials.length, 'Missing host fixtures')
  return { plans, trials }
}

// Joint action fixtures use immediate, one-shot particle starts. Preserve two
// requests to the same target: they have different source owners and slots.
function particleStart({ entity }, row) {
  const name = row['act.entityName']
  assert(row['act.type'] === 1 && row['act.delay'] === 0 && row['act.delayVariation'] === 0
    && row['act.stopAfterNRepeats'] === 1 && typeof name === 'string' && name, 'Unsupported joint action')
  const targets = name === '*** Self ***' ? [entity] : (entity['#hierarchy'] ?? []).filter(n => n.name === name)
  assert(targets.length === 1 && component(targets[0], 'ParticleEffectComponent'), 'Ambiguous joint particle target')
  return [1, targets[0].id, 1]
}

// Only a source-proved internal fade can be excluded from the external
// particle counts. A real token on its own does not justify its commands.
function fadeCommand(entity, row) {
  const kind = row['act.type']
  assert((kind === 13 || kind === 14) && row['act.entityName'] === '*** Self ***'
    && row['act.delay'] === 0 && row['act.delayVariation'] === 0, 'Unsupported lifecycle action')
  const name = kind === 13 ? 'fadeIn' : 'fadeOut'
  const source = component(entity, kind === 13 ? 'FadeInComponent' : 'FadeOutComponent')
  const delay = source?.[name + '.startDelay'], duration = source?.[name + '.duration']
  const hold = kind === 14 ? source?.['fadeOut.afterFinishDuration'] : 0
  assert([delay, duration, hold].every(v => Number.isFinite(v) && v >= 0) && duration > 0
    && (kind !== 13 || source['fadeIn.initialAlpha'] === 0), 'Invalid lifecycle fade')
  return [kind, entity.id, [delay, duration, hold]]
}

function externalEvents({ bySignal, receipts }, events) {
  const external = []
  // The supported internal fades follow an animation start or a switch
  // activation at the same instant. Each callback consumes one such edge.
  const causes = new Map()
  const key = (time, id, state) => JSON.stringify([time, id, state])
  for (const row of events) {
    if (!row.entry.startsWith('ActionComponent/receive')) {
      for (const [kind, id, value] of row.commands) {
        if (kind !== 6 && kind !== 8) continue
        const cause = key(row.at, id, kind === 8 ? value : null)
        causes.set(cause, (causes.get(cause) ?? 0) + 1)
      }
      if (row.custom !== undefined) external.push(row)
      continue
    }
    const binding = receipts.get(row.entry)
    assert(binding && binding.entity.id === row.owner, 'Unknown or foreign action receipt')
    const { entity, event, arg, actions } = binding
    if (event === 2 && bySignal.has(arg)) {
      external.push(row)
      continue
    }
    // A named internal fade (e.g. after starting a clip) has no host
    // custom marker. Added cannot be injected into this Custom-only stream.
    assert(row.custom === undefined && [2, 4, 11].includes(event), 'Unexpected lifecycle receipt')
    const cause = key(row.at, row.owner, event === 11 ? arg : null)
    const remaining = causes.get(cause)
    assert(remaining > 0, 'Missing or consumed lifecycle cause')
    causes.set(cause, remaining - 1)
    assert.deepEqual(row.commands, actions.map(action => fadeCommand(entity, action)), 'Wrong lifecycle commands')
  }
  return external
}

export function verifyReceiverActions(source, input, output) {
  const external = externalEvents(source, output.events)
  let cursor = 0, starts = 0
  const ordinals = new Map()
  for (const { owner, custom, at } of input.events) {
    const listener = source.bySignal.get(custom)?.get(owner)
    assert(listener, 'Unregistered host delivery')
    const { entries, actions } = listener
    assert(entries.length <= 1, 'Ambiguous joint Scenario entry')
    let first = true
    function consume() {
      const row = external[cursor++]
      assert(row?.owner === owner && row.at === at && row.custom === (first ? custom : undefined),
        'Missing or misplaced host delivery')
      const key = JSON.stringify([owner, row.entry])
      const ordinal = ordinals.get(key) ?? 0
      assert.equal(row.ordinal, ordinal, 'Mismatched receiver ordinal')
      ordinals.set(key, ordinal + 1)
      first = false
      return row
    }
    if (entries.length) assert.equal(consume().entry, entries[0], 'Wrong Scenario entry')
    if (actions.length) {
      const row = consume()
      assert.equal(row.entry, listener.token, 'Wrong component delivery')
      assert.deepEqual(row.commands, actions.map(action => particleStart(listener, action)), 'Wrong joint particle start')
      starts += actions.length
    }
  }
  assert.equal(cursor, external.length, 'Unexpected host delivery')
  return starts
}
