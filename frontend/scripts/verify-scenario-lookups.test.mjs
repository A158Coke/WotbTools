import { describe, expect, it } from 'vitest'
import { auditLookups } from './verify-scenario-lookups.mjs'

function inputs(method = 'FindChildByName') {
  const pin = method === 'FindChildByName' ? 'name' : 'path'
  const nodes = {
    self: { type: 'ScenarioSceneInfoNode', node: { 'scenarioSceneInfoNode.infoKind': 'GetCurrentEntity' } },
    enter: { type: 'ScenarioEventNode' },
    wake: { type: 'ScenarioEventNode' },
    find: {
      type: 'ScenarioFunctionNode', connections: { 0: { pinIn: 'entity', target: 'self' } },
      node: { 'scenarioFunctionNode.className': 'Entity', 'scenarioFunctionNode.functionName': method,
        defaults: { [pin]: { 'any.type': 'String', 'any.value': 'target' } } },
    },
  }
  const components = { 0: { 'comp.typename': 'ScenarioComponent', 'scenario.scriptId': 'a' } }
  const actor = { id: 0, name: 'target', components }
  const sibling = { id: 9, name: 'target', components }
  const scene = { '#sceneComponents': { 0: { 'ssc.scripts': { a: { nodes } } } }, '#hierarchy': [actor, sibling] }
  const lookup = { node: 'find', method, root: 0, name: 'target', matches: 0 }
  const item = { owner: 0, entry: 'wake', lookup, reason: 'missing child target' }
  const trace = { status: 'review', blocked: [item] }
  const row = { file: 'scene', owner: 0, entry: 'enter', result: trace }
  const output = { cases: [row], bound: [], hosts: [] }
  function run() {
    return auditLookups(output, [{ file: 'scene', fixture: 'test', trace: { host: { owner: 0 } } }], () => scene)
  }
  return { run, actor, scene, nodes, item, lookup, output, row, trace }
}

describe('Scenario child lookup evidence', () => {
  it('distinguishes the trigger from callbacks and counts repeats in each pass', () => {
    const { run, output, row, trace } = inputs()
    output.cases.push({ ...row, entry: 'wake' })
    output.bound.push({ ...row, result: { ...trace, blocked: [...trace.blocked, ...trace.blocked] } })
    output.hosts.push(trace)
    const rows = run()
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({ trigger: { owner: 0, entry: 'enter' }, entry: 'wake',
      root: 0, self: true, siblings: [9], matches: 0, isolated: 1, bound: 2, replays: 0 })
    expect(rows[1].trigger.entry).toBe('wake')
    expect(rows[2]).toMatchObject({ trigger: { owner: 0, fixture: 'test' }, replays: 1 })
  })

  it('keeps a joint failure out of the original replay count for the same source and trigger', () => {
    const { output, scene, trace } = inputs()
    output.cases = []
    const ordinary = { file: 'scene', fixture: 'test', trace: { host: { owner: 0 } } }
    const joint = { ...ordinary, joint: true, trace: { host: { owner: 0, additionalOwners: [9] } } }
    output.hosts = [trace]
    const old = auditLookups(output, [ordinary], () => scene)
    output.hosts = [trace, trace, trace]
    const rows = auditLookups(output, [ordinary, joint, joint], () => scene)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual(old[0])
    expect(rows[1]).toMatchObject({ trigger: { owner: 0, fixture: 'test', additionalOwners: [9] },
      isolated: 0, bound: 0, replays: 0, jointReplays: 2 })
  })

  it('counts both top-level siblings only after an explicit parent step', () => {
    const { nodes, item, lookup, run } = inputs()
    nodes.parent = { type: 'ScenarioGetMemberNode', connections: [{ pinIn: 'object', target: 'self' }],
      node: { 'scenarioGetMemberNode.className': 'Entity', 'scenarioGetMemberNode.fieldName': 'parent' } }
    nodes.find.connections[0].target = 'parent'
    lookup.root = null
    lookup.matches = 2
    item.reason = 'ambiguous child target'
    expect(run()[0]).toMatchObject({ root: null, self: false, siblings: [], matches: 2 })
  })

  it('does not conflate direct child paths with recursive name searches', () => {
    for (const method of ['FindChildByName', 'FindChildByPath']) {
      const { actor, run } = inputs(method)
      actor['#hierarchy'] = [{ id: 1, name: 'other', '#hierarchy': [{ id: 2, name: 'target' }] }]
      if (method === 'FindChildByName') expect(run).toThrow('unique match')
      else expect(run()[0].matches).toBe(0)
    }
  })

  it('rejects missing, ambiguous or inconsistent evidence even on a repeated failure', () => {
    for (const edit of [
      x => { delete x.item.lookup },
      x => { x.lookup.node = 'self' },
      x => { x.lookup.root = 9 },
      x => { x.lookup.method = 'FindChildByPath' },
      x => { x.lookup.name = 'other' },
      x => { x.lookup.matches = 2 },
      x => { x.item.reason = 'ambiguous child target' },
      x => { x.item.required = {} },
      x => { x.item.owner = 10 },
      x => { x.actor.id = 9 },
      x => { x.nodes.find.connections[0].target = 'find' },
      x => { x.nodes.find.connections[1] = { pinIn: 'name', target: 'var' } },
      x => { x.trace.blocked.push({ ...x.item, lookup: { ...x.lookup, root: null } }) },
    ]) {
      const x = inputs()
      edit(x)
      expect(x.run).toThrow()
    }
  })
})
