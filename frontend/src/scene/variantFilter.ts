
export function activeVariantOf(variantByMapId: unknown, mapId: number | string): string | null {
  if (!variantByMapId || typeof variantByMapId !== 'object') return null
  const byMapId = variantByMapId as Record<string | number, unknown>
  const v = byMapId[String(mapId)] ?? byMapId[Number(mapId)]
  return typeof v === 'string' ? v : null
}

export function matchesMapVariant(entry: unknown, activeVariant: string | null): boolean {
  if (!entry || typeof entry !== 'object') return false
  const { mdVariant } = entry as { mdVariant?: unknown }
  return mdVariant === undefined || (activeVariant !== null && mdVariant === activeVariant)
}

export interface VariantPruneNode {
  userData?: { variantByMapId?: unknown; mdVariant?: unknown } & Record<string, unknown>
  children?: readonly VariantPruneNode[]
  parent?: { remove: (child: VariantPruneNode) => unknown } | null
}

export interface PruneForeignVariantsResult<T extends VariantPruneNode = VariantPruneNode> {
  removed: number
  failClosed: boolean
  removedNodes: T[]
}

export function pruneForeignVariantsDetailed<T extends VariantPruneNode>(
  root: T | null | undefined,
  mapId: number | string,
): PruneForeignVariantsResult<T> {
  const mapping = root?.userData?.variantByMapId
  const active = activeVariantOf(mapping, mapId)
  const tagged: T[] = []
  const stack: VariantPruneNode[] = [...(root?.children || [])]
  while (stack.length) {
    const o = stack.pop()
    if (!o) break
    for (const c of o.children || []) stack.push(c)
    if (o.userData?.mdVariant) tagged.push(o as T)
  }
  if (!tagged.length) return { removed: 0, failClosed: false, removedNodes: [] }
  if (!active) {
    const hasMapping = !!(mapping && typeof mapping === 'object' && Object.keys(mapping as object).length)
    const reason = hasMapping
      ? `map_id=${String(mapId)} 不在 variantByMapId`
      : '缺少 variantByMapId（旧包或变体映射不完整）'
    console.warn(`变体裁剪 fail-closed：${reason}，隐藏 ${tagged.length} 个变体节点`)
    const removedNodes: T[] = []
    for (const o of tagged) {
      if (typeof o.parent?.remove === 'function') { o.parent.remove(o); removedNodes.push(o) }
    }
    return { removed: removedNodes.length, failClosed: true, removedNodes }
  }
  const removedNodes: T[] = []
  for (const o of tagged) {
    if (o.userData?.mdVariant !== active && typeof o.parent?.remove === 'function') {
      o.parent.remove(o)
      removedNodes.push(o)
    }
  }
  return { removed: removedNodes.length, failClosed: false, removedNodes }
}

export function pruneForeignVariants(root: VariantPruneNode | null | undefined, mapId: number | string): number {
  return pruneForeignVariantsDetailed(root, mapId).removed
}
