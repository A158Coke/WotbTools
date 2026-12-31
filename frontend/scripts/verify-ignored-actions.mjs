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
  checkMissingTarget(sourceScene(proof, read), action)
  return [action]
}

export function sourceScene(proof, read) {
  assert(typeof proof.source === 'string' && proof.source.startsWith('~res:/') && proof.source.endsWith('.sc2'))
  const relative = proof.source.slice(6)
  assert(relative.split('/').every(s => s && s !== '.' && s !== '..' && !s.includes('\\')))
  const index = JSON.parse(read('effects/index.json'))
  const path = index.scenes[relative + '.dvpl']?.sceneData
  assert.equal(path, 'scenes/' + relative + '.json', 'Missing or redirected Scenario evidence')
  return JSON.parse(read('effects/' + path))
}

// A single-target dispatch can only be reinstated if every matching
// direct child is the same inert leaf, including the bound emitter data.
export function emitterRefs(scene) {
  const all = new Map()
  for (const node of scene['#dataNodes']) {
    const raw = node['#id']
    let id = raw
    if (typeof raw === 'object') {
      assert(typeof raw?.$bytes === 'string' && /^[0-9a-f]{16}$/i.test(raw.$bytes))
      assert.deepEqual(Object.keys(raw), ['$bytes'])
      id = Number(Buffer.from(raw.$bytes, 'hex').readBigUInt64LE())
    }
    assert(Number.isSafeInteger(id) && id > 0 && !all.has(id))
    all.set(id, node)
  }
  return id => {
    const seen = new Set()
    while (!seen.has(id)) {
      seen.add(id)
      const node = all.get(id)
      assert(node?.['##name'] === 'ParticleEmitterNode', 'Missing emitter')
      if (!('clone' in node) && !('reference.id' in node)) {
        assert(Array.isArray(node.layers) && node.layers.length)
        return id
      }
      assert.equal(node.clone, true)
      assert.deepEqual(Object.keys(node).sort(), ['##name', '#id', 'clone', 'reference.id'])
      id = node['reference.id']
    }
    assert.fail('Cyclic emitter references')
  }
}

function normalizedLeaf(node, terminal) {
  const copy = structuredClone(node)
  delete copy.id
  assert(!(copy['#hierarchy'] ?? []).length)
  const parts = Object.values(copy.components).filter(p => typeof p === 'object')
  assert(parts.every(p => ['LodComponent', 'TransformComponent', 'ParticleEffectComponent'].includes(p['comp.typename'])))
  assert(parts.some(p => p['comp.typename'] === 'TransformComponent'))
  const emitters = parts.find(p => p['comp.typename'] === 'ParticleEffectComponent')?.['pe.emitters']
  assert(Array.isArray(emitters) && emitters.length === 1)
  const rows = emitters[0]['emitter.data']
  assert(Array.isArray(rows) && rows.length === 1 && rows[0]['emitter.quality'] === 'Default')
  rows[0]['emitter.id'] = terminal(rows[0]['emitter.id'])
  return copy
}

function actionTree(scene) {
  const globals = scene['#sceneComponents']
  if (globals?.count === 1) {
    const parts = Object.entries(globals).filter(([key]) => key !== 'count')
    assert(parts.length === 1 && parts[0][1]['comp.typename'] === 'ScenarioSingletonComponent')
  } else assert.deepEqual(globals, { count: 0 })
  const roots = scene['#hierarchy']
  assert(Array.isArray(roots) && roots.length === 1)
  const [root] = roots, queue = [...roots], byName = new Map(), types = new Map(), parents = new Map(), ids = new Set()
  for (const node of queue) {
    assert(node['##name'] === 'Entity' && Number.isSafeInteger(node.id) && node.id > 0 && !ids.has(node.id))
    ids.add(node.id)
    assert(typeof node.name === 'string' && node.name)
    const name = node.name.toLowerCase()
    if (!byName.has(name)) byName.set(name, [])
    byName.get(name).push(node)
    const children = node['#hierarchy'] === undefined ? [] : node['#hierarchy']
    assert(Array.isArray(children))
    for (const child of children) {
      parents.set(child, node)
      queue.push(child)
    }
    const parts = new Map()
    for (const [slot, p] of Object.entries(node.components)) {
      if (slot === 'count') continue
      const kind = p?.['comp.typename']
      assert(!parts.has(kind) && (components.has(kind) ||
        ['StateSwitcherComponent', 'FadeInComponent', 'FadeOutComponent'].includes(kind)))
      parts.set(kind, p)
    }
    assert.equal(parts.size, node.components.count)
    const sw = parts.get('StateSwitcherComponent')
    if (sw) assert(node === root && sw['ssc.activeState'] === 0 && sw['ssc.statesCount'] === 1
      && children.length === 1 && sw['ssc.state0'] === children[0].name)
    types.set(node, parts)
  }
  return { root, byName, types, parents }
}

function checkFade(kind, component) {
  const prefix = kind === 13 ? 'fadeIn' : 'fadeOut'
  const delay = component[prefix + '.startDelay'], duration = component[prefix + '.duration']
  const hold = kind === 14 ? component['fadeOut.afterFinishDuration'] : 0
  assert(kind !== 13 || component['fadeIn.initialAlpha'] === 0, 'Unsupported fade-in origin')
  assert(Number.isFinite(delay) && delay >= 0 && Number.isFinite(duration) && duration > 0
    && Number.isFinite(hold) && hold >= 0, 'Invalid fade clock')
}

function checkAdded(node, row, tree) {
  const kind = row['act.type'], target = row['act.entityName'], delay = row['act.delay']
  const repeats = row['act.stopAfterNRepeats']
  assert(row['act.event'] === 1 && row['act.userEventId'] === '' && row['act.eventToTrigger'] === ''
    && row['act.stateActivated'] === -1 && row['act.stopWhenEmpty'] === false && row['act.delayVariation'] === 0
    && Number.isFinite(delay) && delay >= 0 && Number.isSafeInteger(repeats) && (repeats > 0 || repeats === -1))
  if (kind === 1 && target !== '*** Self ***') {
    assert(typeof target === 'string' && /^[A-Za-z_][A-Za-z_0-9]*$/.test(target))
    const name = target.toLowerCase()
    assert(node.name.toLowerCase() !== name && tree.parents.get(node)?.name.toLowerCase() !== name)
    const children = (node['#hierarchy'] ?? []).filter(n => n.name === target)
    assert.deepEqual(children, tree.byName.get(name) ?? [])
    for (const child of children) assert(tree.types.get(child).has('ParticleEffectComponent') && !(child['#hierarchy'] ?? []).length)
    return children
  }
  assert.equal(target, '*** Self ***')
  const component = new Map([[1, 'ParticleEffectComponent'], [6, 'MotionComponent'], [8, 'StateSwitcherComponent'],
    [13, 'FadeInComponent'], [14, 'FadeOutComponent']]).get(kind)
  const parts = tree.types.get(node)
  assert(parts.has(component))
  if (kind === 13 || kind === 14) checkFade(kind, parts.get(component))
  if (kind === 1) assert(!(node['#hierarchy'] ?? []).length, 'Self would also start descendant effects')
  if (kind === 8) assert(node === tree.root && delay > 0 && row['act.switchIndex'] === -1)
}

// Derive every ambiguous dispatch from the original records. Never trust
// the supplied target IDs, their order or the absence of another observer.
export function verifyParticleTargets(proof, read) {
  if (proof?.particleTargetProof === undefined) return
  assert(proof.rawPending === undefined && proof.ignoredActions === undefined)
  const scene = sourceScene(proof, read), tree = actionTree(scene), terminal = emitterRefs(scene)
  let owner
  const starts = [], names = new Set()
  for (const [node, parts] of tree.types) {
    const table = parts.get('ActionComponent')
    if (!table) continue
    const slots = Object.keys(table).filter(k => k !== 'comp.typename' && k !== 'ac.actionCount').sort()
    assert.equal(slots.length, table['ac.actionCount'])
    for (const key of slots) {
      assert(/^[0-9]{4}$/.test(key))
      const row = table[key], children = checkAdded(node, row, tree)
      if (!children || children.length === 1) continue
      const target = row['act.entityName'], delay = row['act.delay']
      owner ??= node.id
      assert(node !== tree.root && node.id === owner && delay > 0 && row['act.stopAfterNRepeats'] === 1)
      assert(!names.has(target.toLowerCase()))
      names.add(target.toLowerCase())
      const leaves = children.map(child => normalizedLeaf(child, terminal))
      for (const leaf of leaves.slice(1)) assert.deepEqual(leaf, leaves[0], 'Non-equivalent particle siblings')
      const candidates = children.map(child => child.id)
      starts.push({ key, target, delay, candidates, selected: candidates[0] ?? null })
    }
  }
  assert(starts.some(s => s.candidates.length >= 2))
  const expected = { schema: 1, owner, starts }
  assert.deepEqual(proof.particleTargetProof, expected, 'Particle target declaration differs from SC2')
  return expected
}
