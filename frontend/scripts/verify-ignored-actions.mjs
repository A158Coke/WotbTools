import assert from 'node:assert/strict'

const components = new Set(['ActionComponent', 'TransformComponent', 'LodComponent', 'RenderComponent',
  'MotionComponent', 'SkeletonComponent', 'SkeletonJointBindingComponent', 'ParticleEffectComponent'])

function descendants(owner) {
  const result = [...(owner['#hierarchy'] ?? [])]
  for (const item of result) for (const child of item['#hierarchy'] ?? []) result.push(child)
  return result
}

function verifyStart(owner, row, types) {
  const path = row['act.entityName']
  assert(typeof path === 'string' && path.length && [1, 6].includes(row['act.type']))
  assert(row['act.event'] === 1 || (row['act.event'] === 2 && typeof row['act.userEventId'] === 'string' && row['act.userEventId']))
  const repeats = row['act.stopAfterNRepeats']
  assert(Number.isSafeInteger(repeats) && (repeats === -1 || repeats > 0))
  assert(Number.isFinite(row['act.delay']) && row['act.delay'] >= 0 && row['act.delayVariation'] === 0)
  const names = path.split('->')
  let candidates = [owner]
  if (path !== '*** Self ***') {
    if (names.length === 1) candidates = descendants(owner).filter(n => n.name === path)
    else for (const name of names) candidates = candidates.flatMap(n => n['#hierarchy'] ?? []).filter(n => n.name === name)
  }
  assert.equal(candidates.length, 1, 'Other missing or ambiguous action target')
  const [target] = candidates
  if (row['act.type'] === 6) assert(types.get(target).has('MotionComponent'))
  else {
    assert(row['act.stopWhenEmpty'] === false)
    assert([target, ...descendants(target)].some(n => types.get(n).has('ParticleEffectComponent')))
  }
}

function checkDeclarations(types, action) {
  let declaration
  for (const [node, parts] of types) {
    const table = parts.get('ActionComponent')
    if (!table) continue
    const slots = Object.keys(table).filter(k => k !== 'comp.typename' && k !== 'ac.actionCount')
    assert.equal(slots.length, table['ac.actionCount'], 'Unknown or missing action slots')
    for (const slot of slots) {
      assert(/^[0-9]{4}$/.test(slot))
      const row = table[slot]
      if (node.id === action.owner && slot === action.key) declaration = row
      else {
        assert(!(node.id === action.owner && row['act.event'] === 1 && row['act.type'] === 1))
        verifyStart(node, row, types)
      }
    }
  }
  return declaration
}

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
  const types = new Map()
  for (const node of queue) {
    const id = node.id
    assert(node['##name'] === 'Entity' && Number.isSafeInteger(id) && !ids.has(id))
    ids.add(id)
    assert(typeof node.name === 'string' && node.name)
    const name = node.name.toLowerCase()
    assert(!names.has(name) && name !== target.toLowerCase(), 'Duplicate name or existing particle target')
    names.add(name)
    const parts = new Map()
    for (const [slot, part] of Object.entries(node.components)) {
      if (slot === 'count') continue
      const kind = part?.['comp.typename']
      assert(components.has(kind) && !parts.has(kind), 'Unknown or duplicate component')
      parts.set(kind, part)
    }
    assert.equal(parts.size, node.components.count)
    types.set(node, parts)
    const children = node['#hierarchy'] ?? []
    assert(Array.isArray(children))
    for (const child of children) queue.push(child)
  }
  const declaration = checkDeclarations(types, action)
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
