import assert from 'node:assert/strict'

// The offline compiler accounts for a missing target before removing an
// Added diagnostic. Independently check the actual declaration in the
// verified source tree, including the root which can have a host parent.
function checkMissingTarget(scene, action) {
  const { owner, key, target } = action
  assert(Number.isSafeInteger(owner) && typeof key === 'string' && /^[0-9]{4}$/.test(key))
  assert(typeof target === 'string' && /^[A-Za-z_][A-Za-z_0-9]*$/.test(target))
  assert.deepEqual(scene['#sceneComponents'], { count: 0 })
  const roots = scene['#hierarchy']
  assert(Array.isArray(roots) && roots.length === 1 && roots[0].id !== owner)
  const queue = [...roots], ids = new Set(), names = new Set()
  let declaration
  for (const node of queue) {
    const id = node.id
    assert(node['##name'] === 'Entity' && Number.isSafeInteger(id) && !ids.has(id))
    ids.add(id)
    assert(typeof node.name === 'string' && node.name)
    const name = node.name.toLowerCase()
    assert(!names.has(name) && name !== target.toLowerCase(), 'Duplicate name or existing particle target')
    names.add(name)
    const parts = Object.values(node.components).filter(p => p && typeof p === 'object')
    assert(parts.length === node.components.count)
    assert(!parts.some(p => p['comp.typename'] === 'ScenarioComponent'))
    if (id === owner) {
      const group = parts.filter(p => p['comp.typename'] === 'ActionComponent')
      assert.equal(group.length, 1)
      declaration = group[0][key]
    }
    const children = node['#hierarchy'] ?? []
    assert(Array.isArray(children))
    for (const child of children) queue.push(child)
  }
  assert(declaration && declaration['act.type'] === 1 && declaration['act.event'] === 1
    && declaration['act.entityName'] === target && declaration['act.delay'] === 0
    && declaration['act.delayVariation'] === 0 && declaration['act.stopAfterNRepeats'] === -1
    && declaration['act.stopWhenEmpty'] === false && declaration['act.userEventId'] === ''
    && declaration['act.eventToTrigger'] === '', 'Unverified particle start')
}

export function verifyIgnoredActions(proof, read) {
  if (proof?.ignoredActions === undefined && proof?.rawPending === undefined) return []
  assert.deepEqual(proof.rawPending, [''])
  assert(Array.isArray(proof.ignoredActions) && proof.ignoredActions.length === 1)
  const [action] = proof.ignoredActions
  assert(action?.reason === 'missingParticleTarget' && action.kind === 1 && action.event === 'Added')
  assert(typeof proof.source === 'string' && proof.source.startsWith('~res:/') && proof.source.endsWith('.sc2'))
  const relative = proof.source.slice(6)
  assert(relative.split('/').every(s => s && s !== '.' && s !== '..' && !s.includes('\\')))
  const index = JSON.parse(read('effects/index.json'))
  const path = index.scenes[relative + '.dvpl']?.sceneData
  assert.equal(path, 'scenes/' + relative + '.json', 'Missing or redirected Scenario evidence')
  checkMissingTarget(JSON.parse(read('effects/' + path)), action)
  return [action]
}
