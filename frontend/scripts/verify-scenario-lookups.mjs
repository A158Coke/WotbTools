import assert from 'node:assert/strict'

// Rebuild the search from SC2. Neither the root nor the number of matches
// supplied by the offline compiler may decide which entities are searched.
export function indexScene(scene) {
  const entities = new Map(), parents = new Map()
  const queue = [scene]
  for (const parent of queue) {
    for (const child of parent['#hierarchy'] ?? []) {
      assert(Number.isSafeInteger(child.id) && !entities.has(child.id), 'Invalid Scenario entity identity')
      entities.set(child.id, child)
      parents.set(child, parent)
      queue.push(child)
    }
  }
  const scripts = new Map()
  for (const component of Object.values(scene['#sceneComponents'])) {
    for (const [id, script] of Object.entries(component?.['ssc.scripts'] ?? {})) {
      assert(!scripts.has(id), 'Duplicate Scenario script')
      scripts.set(id, script)
    }
  }
  return { scene, entities, parents, scripts }
}

function verify(index, { owner, entry, lookup, reason }) {
  const { scene, entities, parents, scripts } = index
  const actor = entities.get(owner)
  assert(actor, 'Missing lookup owner')
  const bindings = Object.values(actor.components).filter(c => c?.['comp.typename'] === 'ScenarioComponent')
  assert.equal(bindings.length, 1)
  const nodes = scripts.get(bindings[0]['scenario.scriptId'])?.nodes
  assert(nodes && Object.hasOwn(nodes, entry) && nodes[entry].type === 'ScenarioEventNode')
  const seen = new Set()
  function input(node, pin) {
    const links = Object.values(node.connections ?? {}).filter(link => link.pinIn === pin)
    assert.equal(links.length, 1, 'Expected a single entity input')
    return resolve(links[0].target)
  }
  function resolve(key) {
    assert(Object.hasOwn(nodes, key) && !seen.has(key), 'Missing or cyclic lookup source')
    seen.add(key)
    const node = nodes[key], data = node.node
    if (node.type === 'ScenarioSceneInfoNode' && data['scenarioSceneInfoNode.infoKind'] === 'GetCurrentEntity') {
      return actor
    }
    if (node.type === 'ScenarioGetMemberNode' && data['scenarioGetMemberNode.className'] === 'Entity'
        && data['scenarioGetMemberNode.fieldName'] === 'parent') {
      const parent = parents.get(input(node, 'object'))
      assert(parent, 'Parent outside the observed scene')
      return parent
    }
    assert(node.type === 'ScenarioFunctionNode' && data['scenarioFunctionNode.className'] === 'Entity')
    const method = data['scenarioFunctionNode.functionName']
    assert(method === 'FindChildByName' || method === 'FindChildByPath')
    const recursive = method === 'FindChildByName'
    const pin = recursive ? 'name' : 'path'
    assert(!Object.values(node.connections ?? {}).some(link => link.pinIn === pin), 'Dynamic child selector')
    const literal = data.defaults[pin], name = literal['any.value']
    assert(literal['any.type'] === 'String' && typeof name === 'string')
    const root = input(node, 'entity')
    const scope = [...(root['#hierarchy'] ?? [])]
    if (recursive) for (const child of scope) scope.push(...(child['#hierarchy'] ?? []))
    const matches = scope.filter(child => child.name === name)
    if (key !== lookup.node) {
      assert.equal(matches.length, 1, 'Unresolved intermediate lookup')
      return matches[0]
    }
    assert.notEqual(matches.length, 1, 'Blocked lookup has a unique match')
    assert.deepEqual(lookup, { node: key, method, name, root: root === scene ? null : root.id, matches: matches.length })
    assert.equal(reason, (matches.length ? 'ambiguous' : 'missing') + ' child ' + name)
    const siblings = (parents.get(root)?.['#hierarchy'] ?? []).filter(child => child !== root && child.name === name)
    return { ...lookup, self: root !== scene && root.name === name, siblings: siblings.map(child => child.id) }
  }
  assert(typeof lookup.node === 'string' && nodes[lookup.node]?.type === 'ScenarioFunctionNode', 'Expected a child lookup')
  return resolve(lookup.node)
}

// Keep joint probes separate even when a callback fails at the same source node.
// A failure on a lifecycle callback can have a different owner from its trigger.
export function auditLookups(output, hosts, read) {
  const scenes = new Map(), rows = new Map()
  function collect(file, trigger, trace, pass) {
    for (const item of trace.blocked) {
      if (!item.lookup) {
        assert(!/^(missing|ambiguous|missing or ambiguous) child /.test(item.reason), 'Missing child lookup evidence')
        continue
      }
      assert(trace.status === 'review' && !item.required)
      if (!scenes.has(file)) scenes.set(file, indexScene(read(file)))
      const checked = verify(scenes.get(file), item)
      const { owner, entry } = item
      const key = JSON.stringify([file, trigger, owner, entry, checked.node])
      if (!rows.has(key)) rows.set(key, { file, trigger, owner, entry, ...checked, isolated: 0, bound: 0, replays: 0 })
      const row = rows.get(key)
      row[pass] = (row[pass] ?? 0) + 1
    }
  }
  for (const { file, owner, entry, result } of output.cases) collect(file, { owner, entry }, result, 'isolated')
  for (const { file, owner, entry, result } of output.bound) collect(file, { owner, entry }, result, 'bound')
  for (const [i, trace] of output.hosts.entries()) {
    const { file, fixture, joint, trace: source } = hosts[i]
    const trigger = { owner: source.host.owner, fixture }
    if (joint) {
      trigger.joint = true
      trigger.additionalOwners = source.host.additionalOwners
    }
    collect(file, trigger, trace, joint ? 'jointReplays' : 'replays')
  }
  return [...rows.values()]
}
