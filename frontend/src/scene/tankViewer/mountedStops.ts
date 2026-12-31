type Action = Record<string, unknown>
type Entity = {
  id: number
  name: string
  particle: boolean
  children: Entity[]
  actions?: Action[]
}

type Mount = { source: string; item: string; slot: string }
type Proof = Mount & {
  draw: { owner: number }
  branch: { entity: number }
  idle: { entity: number }
  stops: { owner: number; targets: number[] }[]
}

// Read the original action slots, independently of the projected stop list.
// Names in each path segment refer to direct children of this instance.
function resolveTarget(node: Entity, path: unknown) {
  if (typeof path !== 'string') return
  const parts = path.split('->')
  if (parts.length > 2) return
  for (const name of parts) {
    const matches = node.children.filter(child => child.name === name)
    if (!name || matches.length !== 1) return
    node = matches[0]
  }
  return node.particle ? node.id : undefined
}

function signal(row: Action) {
  if (!row || !Object.keys(row).every(key => key.startsWith('act.'))
      || row['act.delay'] !== 0 || row['act.delayVariation'] !== 0 || row['act.stopWhenEmpty'] !== false
      || row['act.stateActivated'] !== -1 || row['act.eventToTrigger'] !== '') return
  const event = row['act.event'], kind = row['act.type'], id = row['act.userEventId']
  if (event === 1 && kind === 1 && id === '' && row['act.stopAfterNRepeats'] === -1) return 'Added'
  if (event !== 2 || row['act.stopAfterNRepeats'] !== 1) return
  if (kind === 1 && id === 'OnShoot') return id
  if (kind === 4 && (id === 'TankDeadInBattle' || id === 'TankDeadInHangar')) return id
  return undefined
}

function matchesActions(owner: Entity, targets: Set<number>, shoot: boolean) {
  if (!Array.isArray(owner.actions) || !targets.size) return false
  const expected = new Map((shoot ? ['OnShoot'] : ['Added', 'TankDeadInBattle', 'TankDeadInHangar'])
    .map(name => [name, new Set(targets)] as const))
  for (const row of owner.actions) {
    const name = signal(row)
    if (!name) return false
    const target = resolveTarget(owner, row['act.entityName'])
    if (target === undefined || !expected.get(name)?.delete(target)) return false
  }
  return [...expected.values()].every(pending => !pending.size)
}

export function validMountedStops(source: Mount & { schema: number; roots: Entity[] } | undefined, proof: Proof, first: unknown, last: unknown) {
  if (source?.schema !== 1 || !Array.isArray(source.roots) || source.roots.length !== 2
      || !(['source', 'item', 'slot'] as const).every(k =>
        typeof source[k] === 'string' && source[k] && source[k] === proof[k])) return false
  const ids = new Set<number>()
  const stack = [...source.roots]
  while (stack.length) {
    const node = stack.pop()!
    if (!Number.isSafeInteger(node?.id) || node.id <= 0 || ids.has(node.id) || !Array.isArray(node.children)
        || typeof node.name !== 'string' || !node.name || typeof node.particle !== 'boolean') return false
    ids.add(node.id)
    for (const child of node.children) stack.push(child)
  }
  const controller = source.roots.find(n => n.id === proof.draw.owner)
  const other = source.roots.find(n => n.id !== proof.draw.owner)
  if (!controller || controller.particle || controller.actions !== undefined || controller.children.length !== 3
      || !other || !Array.isArray(proof.stops) || proof.stops.length !== 3) return false
  const actors = controller.children
  if (new Set(actors.map(n => n.name)).size !== actors.length) return false
  const shot = actors.filter(n => n.id !== proof.branch.entity && n.id !== proof.idle.entity)
  if (shot.length !== 1 || actors.find(n => n.id === proof.branch.entity)?.name !== first
      || actors.find(n => n.id === proof.idle.entity)?.name !== last) return false
  let index = 0
  for (const owner of [other, ...actors].sort((a, b) => a.id - b.id)) {
    if (owner.particle) return false
    const targets = new Set<number>(), descendants = [...owner.children]
    for (const child of descendants) {
      if (child.actions !== undefined || (child.particle && child.children.length)) return false
      if (child.particle) targets.add(child.id)
      for (const node of child.children) descendants.push(node)
    }
    if (!matchesActions(owner, targets, owner === shot[0])) return false
    if (owner === shot[0]) continue
    const stop = proof.stops[index++]
    if (stop?.owner !== owner.id || !Array.isArray(stop.targets) || stop.targets.length !== targets.size) return false
    if (![...targets].sort((a, b) => a - b).every((id, i) => stop.targets[i] === id)) return false
  }
  return true
}
