function requireMatch(value, detail) {
  if (!value) throw new Error('Idle preview mismatch ' + JSON.stringify(detail))
}

function visible(node, scene) {
  for (let parent = node; parent; parent = parent.parent) {
    if (!parent.visible) return false
    if (parent === scene) return true
  }
  return false
}

// Check the mounted hierarchy, not just the visibility declared by the two
// switches. A child can be invisible even when its actor and joints are live.
export function checkAlarmSkins(model, scene, at, label) {
  const plan = model.userData.wotbIdleAlarm
  if (!plan) return 0
  const role = at >= plan.draw.at && at < plan.returnAt ? 'branch' : 'idle'
  const expected = model.children[0].children.find(n => n.userData.wotbIdleAlarmRole === role)
  requireMatch(expected && visible(expected, scene), { label, at, role, error: 'hidden role' })
  const wanted = new Set(), skins = new Set()
  expected.traverse(node => {
    if (!node.isSkinnedMesh) return
    wanted.add(node)
    skins.add(node.skeleton)
  })
  requireMatch(skins.size === plan[role].members.length, { label, at, role, error: 'missing skins' })
  model.traverseVisible(node => {
    if (!node.isSkinnedMesh) return
    const materials = Array.isArray(node.material) ? node.material : [node.material]
    requireMatch(wanted.delete(node) && materials.some(m => m.visible && m.opacity > 0),
      { label, at, role, error: 'unexpected or transparent mesh' })
  })
  requireMatch(!wanted.size, { label, at, role, error: 'hidden mesh' })
  return skins.size
}

// Resolve bones through each rendered skin. The same joint UID can occur
// under all three actors, and a global search by display name is ambiguous.
function mountedRoles(view, sample, label) {
  const layer = view.scene.children[2]
  const model = layer?.children[0]?.children[0]
  requireMatch(view.scene.children.length === 3 && layer?.children.length === 1 && model
    && JSON.stringify(model.userData.wotbPreviewAnimations) === JSON.stringify(sample.clips), { label, model: 'ownership' })
  const found = new Map()
  const owned = new Set()
  model.traverse(node => {
    const role = node.userData.wotbIdleRole
    if (role === undefined) return
    const source = sample.idlePreview.roles[role]
    requireMatch(source && !found.has(role) && source.name === node.userData.name, { label, role, node: node.name })
    const meshes = []
    node.traverse(child => {
      if (child.isSkinnedMesh) meshes.push(child)
    })
    requireMatch(meshes.length === source.meshCount && meshes.length, { label, role, meshes: meshes.length })
    const bones = meshes[0].skeleton.bones
    requireMatch(bones.length === source.joints.length && bones.every((bone, i) =>
      bone.isBone && node.getObjectById(bone.id) === bone && bone.userData.name === source.joints[i]
      && meshes.every(mesh => mesh.skeleton.bones[i] === bone)), { label, role, error: 'wrong joint order' })
    for (const mesh of meshes) {
      requireMatch(!owned.has(mesh), { label, role, error: 'shared skin' })
      owned.add(mesh)
    }
    found.set(role, { node, meshes, bones })
  })
  model.traverse(node => {
    if (node.isSkinnedMesh) requireMatch(owned.has(node), { label, error: 'unowned skin' })
  })
  requireMatch(found.size === 3, { label, roles: [...found.keys()] })
  return found
}

function checkPose(roles, scene, row, expected, label) {
  const { at, role } = row
  for (const [key, { node, meshes }] of roles) {
    const active = key === role
    requireMatch(visible(node, scene) === active, { label, at, role, key, error: 'visibility' })
    for (const mesh of meshes) {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      const drawn = visible(mesh, scene) && materials.some(m => m.visible && m.opacity > 0)
      requireMatch(drawn === active, { label, at, role, key, error: 'skin visibility' })
    }
  }
  const { bones, meshes } = roles.get(role)
  for (const [joint, property, values] of expected) {
    const actual = bones[joint]?.[property]?.toArray()
    const close = sign => actual?.length === values.length && actual.every((v, i) =>
      Number.isFinite(v) && Math.abs(v * sign - values[i]) <= 2e-5 * Math.max(1, Math.abs(values[i])))
    requireMatch(close(1) || (property === 'quaternion' && close(-1)), { label, at, role, joint, property, actual, values })
  }
  return meshes.length
}

export async function verifyIdlePreview(sample, view, label) {
  const preview = sample.idlePreview
  if (preview === undefined) return
  let checks = 0, samples = 0, visibleSkins = 0
  const selections = ['default', 'repeat', 'alternate', 'default', 'alternate', 'default']
  for (const choice of selections) {
    const result = await view.select(undefined, choice === 'default' ? undefined : choice)
    requireMatch(result.attachment === 'unsupported', { label, choice, status: result.attachment })
    view.host.show(0)
    const roles = mountedRoles(view, sample, label)
    const sequence = preview.cases[choice]
    for (const row of [...sequence, ...sequence.toReversed()]) {
      view.host.show(row.at)
      const expected = preview.poses[row.pose]
      visibleSkins += checkPose(roles, view.scene, row, expected, label)
      checks += expected.length
      samples++
    }
  }
  view.host.show(0)
  return { label, checks, samples, selections: selections.length, visibleSkins }
}
