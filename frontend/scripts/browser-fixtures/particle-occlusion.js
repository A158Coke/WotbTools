// All toggles affect only the offline probe. Keep material ownership,
// object visibility and child traversal intact, including on exceptions.
function omit(meshes, read) {
  const saved = meshes.map(node => node.layers.mask)
  try {
    for (const node of meshes) node.layers.mask = 0
    return read()
  } finally {
    meshes.forEach((node, i) => { node.layers.mask = saved[i] })
  }
}

function otherMeshes(scene, target) {
  const others = []
  scene.traverse(node => { if (node.isMesh && node !== target) others.push(node) })
  return others
}

function opaque(node) {
  const m = node.material
  return m && !Array.isArray(m) && m.visible && m.depthWrite && !m.transparent && !m.alphaTest
}

// Find one candidate in logarithmically many renders. The search is
// advisory. Confirm both directions on the individual mesh: without it
// the full scene must change, and with only it the target disappears.
function findOccluder(others, contributes) {
  let candidates = others.filter(opaque)
  while (candidates.length > 1) {
    const mid = Math.ceil(candidates.length / 2)
    const left = candidates.slice(0, mid)
    candidates = omit(left, contributes) ? left : candidates.slice(mid)
  }
  const blocker = candidates[0]
  if (!blocker || !omit([blocker], contributes)) return
  if (omit(others.filter(node => node !== blocker), contributes)) return
  return { name: blocker.name, parent: blocker.parent?.name, material: blocker.material.name }
}

export function probeOcclusion(scene, mesh, read, times, detail) {
  const others = otherMeshes(scene, mesh)
  const isolated = omit(others, () => read(times))
  const occlusion = []
  for (const at of detail.unchanged ?? []) {
    if (isolated.unchanged?.includes(at)) continue
    const sample = new Map([[at, times.get(at)]])
    const blocker = findOccluder(others, () => read(sample).changed === 1)
    if (blocker) occlusion.push({ at, blocker, oppositeVisible: read(sample, true).changed === 1 })
  }
  return { isolated, occlusion }
}
