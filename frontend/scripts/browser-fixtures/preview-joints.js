// The fallback by display name must stay ambiguous for duplicate names.
// For independent delayed roots, use the actual rendered skin's joint order.
export function jointAddress(root, index) {
  return '@skin:' + root + '/' + index
}

export function modelJoints(model) {
  const joints = new Map()
  function bind(key, node) {
    if (!joints.has(key)) joints.set(key, node)
    else if (joints.get(key) !== node) joints.set(key, null)
  }
  model.traverse(node => {
    if (node.isBone) bind(node.userData.name, node)
  })
  if (model.userData.wotbPreviewSupport?.requiresDelayInputs) {
    model.children.forEach((root, index) => root.traverse(node => {
      if (!node.isSkinnedMesh) return
      node.skeleton.bones.forEach((bone, i) => bind(jointAddress(index, i), bone))
    }))
  }
  return joints
}
